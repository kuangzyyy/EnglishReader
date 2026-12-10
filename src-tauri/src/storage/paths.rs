use std::{fs, path::PathBuf};

use crate::error::AppError;

pub struct AppPaths {
    pub root: PathBuf,
    pub logs: PathBuf,
    database: PathBuf,
}

impl AppPaths {
    pub fn new(root: PathBuf) -> Self {
        Self {
            logs: root.join("logs"),
            database: root.join("database"),
            root,
        }
    }

    pub fn ensure(&self) -> Result<(), AppError> {
        for (directory, path) in [
            ("documents", self.root.join("documents")),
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
}
