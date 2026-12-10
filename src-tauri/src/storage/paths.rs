use std::{fs, path::PathBuf};

use crate::error::AppError;

pub struct AppPaths {
    pub root: PathBuf,
    pub logs: PathBuf,
    pub documents: PathBuf,
    pub staging: PathBuf,
    database: PathBuf,
}

impl AppPaths {
    pub fn new(root: PathBuf) -> Self {
        Self {
            logs: root.join("logs"),
            database: root.join("database"),
            documents: root.join("documents"),
            staging: root.join("documents").join("staging"),
            root,
        }
    }

    pub fn ensure(&self) -> Result<(), AppError> {
        for (directory, path) in [
            ("documents", self.documents.clone()),
            ("staging", self.staging.clone()),
            ("database", self.database.clone()),
            ("cache", self.root.join("cache")),
            ("dictionaries", self.root.join("dictionaries")),
            ("audio", self.root.join("audio")),
            ("logs", self.logs.clone()),
        ] {
            fs::create_dir_all(path).map_err(|source| AppError::Storage { directory, source })?;
        }
        Ok(())
    }

    pub fn database_file(&self) -> PathBuf {
        self.database.join("englishreader.sqlite3")
    }

    pub fn lock_file(&self) -> PathBuf {
        self.database.join("library.lock")
    }
}
