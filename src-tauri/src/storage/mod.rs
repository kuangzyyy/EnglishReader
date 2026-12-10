mod database;
mod paths;

use std::sync::Mutex;

use rusqlite::Connection;
use serde::Serialize;

use crate::error::AppError;

pub use paths::AppPaths;

pub struct Storage {
    paths: AppPaths,
    connection: Mutex<Option<Connection>>,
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
            connection: Mutex::new(None),
        }
    }

    pub fn status(&self) -> Result<StorageStatus, AppError> {
        let mut connection = self.connection.lock().map_err(|_| AppError::Internal)?;
        if connection.is_none() {
            self.paths.ensure()?;
            *connection = Some(database::open(&self.paths.database_file())?);
        }
        let schema_version = database::version(connection.as_ref().ok_or(AppError::Internal)?)?;

        Ok(StorageStatus {
            data_directory: self.paths.root.to_string_lossy().into_owned(),
            schema_version,
        })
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
        assert_eq!(Storage::new(paths).status().unwrap().schema_version, 1);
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
            1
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
        assert_eq!(storage.status().unwrap().schema_version, 1);
    }
}
