use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("could not create application directory {directory}: {source}")]
    Storage {
        directory: &'static str,
        #[source]
        source: std::io::Error,
    },
    #[error("SQLite operation failed: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("database version {found} is newer than supported version {supported}")]
    DatabaseTooNew { found: u32, supported: u32 },
    #[error("storage worker failed")]
    Internal,
}

#[derive(Serialize)]
pub struct CommandError {
    code: &'static str,
}

impl From<AppError> for CommandError {
    fn from(error: AppError) -> Self {
        tracing::warn!(%error, "desktop command failed");
        let code = match error {
            AppError::Storage { .. } => "storage_unavailable",
            AppError::Database(_) => "database_unavailable",
            AppError::DatabaseTooNew { .. } => "database_too_new",
            AppError::Internal => "internal",
        };
        Self { code }
    }
}
