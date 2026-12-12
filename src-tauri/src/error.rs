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
    #[error("application data is in use")]
    StorageInUse,
    #[error("document I/O failed: {0}")]
    File(#[from] std::io::Error),
    #[error("PDF header missing or path is not a PDF file")]
    InvalidPdf,
    #[error("document or pending import does not exist")]
    MissingDocument,
    #[error("invalid document data")]
    InvalidDocument,
    #[error("invalid dictionary input")]
    InvalidWord,
    #[error("dictionary resource failed: {0}")]
    Dictionary(String),
    #[error("pronunciation resource failed: {0}")]
    Pronunciation(String),
    #[error("vocabulary operation: {0}")]
    Vocabulary(&'static str),
    #[error("AI operation: {0}")]
    Ai(&'static str),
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
            AppError::StorageInUse => "storage_in_use",
            AppError::File(file) if file.kind() == std::io::ErrorKind::StorageFull => "disk_full",
            AppError::File(_) => "file_unavailable",
            AppError::InvalidPdf => "invalid_pdf",
            AppError::MissingDocument => "missing_document",
            AppError::InvalidDocument => "invalid_document",
            AppError::InvalidWord => "invalid_word",
            AppError::Dictionary(_) => "dictionary_unavailable",
            AppError::Pronunciation(_) => "pronunciation_unavailable",
            AppError::Vocabulary(code) => code,
            AppError::Ai(code) => code,
            AppError::Internal => "internal",
        };
        Self { code }
    }
}
