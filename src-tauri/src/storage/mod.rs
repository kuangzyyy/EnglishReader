pub mod analysis;
pub mod backup;
pub mod bilingual;
mod database;
pub mod imports;
pub mod library;
mod paths;

use std::{
    fs::{File, OpenOptions, TryLockError},
    sync::{Mutex, MutexGuard},
};

use rusqlite::Connection;
use serde::Serialize;

use crate::error::AppError;

pub use paths::AppPaths;

pub struct Storage {
    pub paths: AppPaths,
    database: Mutex<Option<OpenDatabase>>,
}

struct OpenDatabase {
    connection: Connection,
    _lock: File,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStatus {
    pub data_directory: String,
    pub schema_version: u32,
}

impl Storage {
    pub fn new(paths: AppPaths) -> Self {
        Self {
            paths,
            database: Mutex::new(None),
        }
    }

    pub fn status(&self) -> Result<StorageStatus, AppError> {
        let schema_version =
            self.with_connection(|connection| Ok(database::version(connection)?))?;

        Ok(StorageStatus {
            data_directory: self.paths.root.to_string_lossy().into_owned(),
            schema_version,
        })
    }

    fn open_database(&self) -> Result<MutexGuard<'_, Option<OpenDatabase>>, AppError> {
        let mut database = self.database.lock().map_err(|_| AppError::Internal)?;
        if database.is_none() {
            self.paths.ensure()?;
            let lock = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(false)
                .open(self.paths.lock_file())?;
            lock.try_lock().map_err(|error| match error {
                TryLockError::WouldBlock => AppError::StorageInUse,
                TryLockError::Error(error) => AppError::File(error),
            })?;
            let connection = database::open(&self.paths.database_file())?;
            library::reconcile_files(&self.paths, &connection);
            *database = Some(OpenDatabase {
                connection,
                _lock: lock,
            });
        }
        Ok(database)
    }

    pub fn with_connection<T>(
        &self,
        operation: impl FnOnce(&mut Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut database = self.open_database()?;
        operation(&mut database.as_mut().ok_or(AppError::Internal)?.connection)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_creates_storage_and_reopens_it() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("应用数据");
        let paths = AppPaths::new(root.clone());
        assert_eq!(
            Storage::new(paths).status().unwrap().schema_version,
            database::MIGRATIONS.len() as u32
        );
        for name in [
            "documents",
            "database",
            "cache",
            "dictionaries",
            "audio",
            "logs",
        ] {
            assert!(root.join(name).is_dir(), "missing directory: {name}");
        }
        assert!(
            root.join("database")
                .join("englishreader.sqlite3")
                .is_file()
        );
        assert_eq!(
            Storage::new(AppPaths::new(root))
                .status()
                .unwrap()
                .schema_version,
            database::MIGRATIONS.len() as u32
        );
    }

    #[test]
    fn recovering_from_directory_conflict_does_not_require_restarting() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("data");
        std::fs::write(&root, "blocks directory creation").unwrap();
        let storage = Storage::new(AppPaths::new(root.clone()));
        assert!(matches!(storage.status(), Err(AppError::Storage { .. })));
        std::fs::remove_file(root).unwrap();
        assert_eq!(
            storage.status().unwrap().schema_version,
            database::MIGRATIONS.len() as u32
        );
    }
}
