use std::{
    collections::{HashMap, VecDeque},
    fmt::Write as _,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
};

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::error::{AppError, CommandError};

use super::{Storage, library};

const CHUNK_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Default)]
pub struct Imports {
    queue: Mutex<VecDeque<PathBuf>>,
    staged: Mutex<HashMap<u32, StagedPdf>>,
    next_ticket: AtomicU32,
}

struct StagedPdf {
    file: NamedTempFile,
    file_name: String,
    size: u64,
    hash: String,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ImportCandidate {
    Staged {
        ticket: u32,
        file_name: String,
        byte_size: u64,
    },
    Duplicate {
        file_name: String,
    },
    Failed {
        file_name: String,
        error: CommandError,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfMetadata {
    title: Option<String>,
    author: Option<String>,
    page_count: u32,
}

#[derive(Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "camelCase")]
pub enum PdfSource {
    Document(i64),
    Staged(u32),
}

impl Imports {
    pub fn enqueue(&self, paths: Vec<PathBuf>) -> Result<usize, AppError> {
        let added = paths.len();
        self.queue
            .lock()
            .map_err(|_| AppError::Internal)?
            .extend(paths);
        Ok(added)
    }

    pub fn stage_next(&self, storage: &Storage) -> Result<Option<ImportCandidate>, AppError> {
        let Some(path) = self
            .queue
            .lock()
            .map_err(|_| AppError::Internal)?
            .pop_front()
        else {
            return Ok(None);
        };
        let file_name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Ok(Some(
            self.stage(storage, &path, file_name.clone())
                .unwrap_or_else(|error| ImportCandidate::Failed {
                    file_name,
                    error: error.into(),
                }),
        ))
    }

    fn stage(
        &self,
        storage: &Storage,
        source: &Path,
        file_name: String,
    ) -> Result<ImportCandidate, AppError> {
        if !source
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        {
            return Err(AppError::InvalidPdf);
        }
        storage.status()?;
        let mut source = File::open(source)?;
        if !source.metadata()?.is_file() {
            return Err(AppError::InvalidPdf);
        }
        let mut start = Vec::with_capacity(1024);
        (&mut source).take(1024).read_to_end(&mut start)?;
        if !start.windows(5).any(|sample| sample == b"%PDF-") {
            return Err(AppError::InvalidPdf);
        }
        source.seek(SeekFrom::Start(0))?;
        let mut staged = tempfile::Builder::new()
            .prefix("import-")
            .tempfile_in(&storage.paths.staging)?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 256 * 1024];
        let mut size = 0u64;
        loop {
            let count = source.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            staged.write_all(&buffer[..count])?;
            hash.update(&buffer[..count]);
            size += count as u64;
        }
        let mut hex = String::with_capacity(64);
        for byte in hash.finalize() {
            write!(&mut hex, "{byte:02x}").map_err(|_| AppError::Internal)?;
        }
        let hash = hex;
        let exists = storage.with_connection(|db| {
            Ok(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM documents WHERE sha256=?1)",
                [&hash],
                |row| row.get::<_, bool>(0),
            )?)
        })?;
        if exists {
            return Ok(ImportCandidate::Duplicate { file_name });
        }
        let ticket = self.next_ticket.fetch_add(1, Ordering::Relaxed);
        self.staged.lock().map_err(|_| AppError::Internal)?.insert(
            ticket,
            StagedPdf {
                file: staged,
                file_name: file_name.clone(),
                size,
                hash,
            },
        );
        Ok(ImportCandidate::Staged {
            ticket,
            file_name,
            byte_size: size,
        })
    }

    pub fn discard(&self, ticket: u32) -> Result<(), AppError> {
        self.staged
            .lock()
            .map_err(|_| AppError::Internal)?
            .remove(&ticket);
        Ok(())
    }

    pub fn commit(
        &self,
        storage: &Storage,
        ticket: u32,
        metadata: PdfMetadata,
    ) -> Result<bool, AppError> {
        let staged = self
            .staged
            .lock()
            .map_err(|_| AppError::Internal)?
            .remove(&ticket)
            .ok_or(AppError::MissingDocument)?;
        if metadata.page_count == 0 {
            return Err(AppError::InvalidDocument);
        }
        let original_title = clean_metadata(metadata.title, 250);
        let title = original_title.clone().unwrap_or_else(|| {
            Path::new(&staged.file_name)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .chars()
                .take(250)
                .collect()
        });
        let author = clean_metadata(metadata.author, 250);
        let name = format!("{}.pdf", staged.hash);
        let path = storage.paths.documents.join(&name);
        let byte_size = i64::try_from(staged.size).map_err(|_| AppError::InvalidDocument)?;
        storage.with_connection(move |db| {
            let transaction = db.transaction()?;
            let previous: Option<i64> = transaction.query_row(
                "SELECT id FROM documents WHERE sha256=?1", [&staged.hash], |row| row.get(0),
            ).optional()?;
            if previous.is_some() { return Ok(false); }
            transaction.execute("INSERT INTO documents(sha256,local_path,file_name,title,original_title,author,page_count,byte_size)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![staged.hash,name,staged.file_name,title,original_title,author,metadata.page_count,byte_size])?;
            staged.file.as_file().sync_all()?;
            let file = staged.file.persist(&path).map_err(|failure| failure.error)?;
            drop(file);
            if let Err(error) = transaction.commit() {
                // SQLite may report an I/O error when the transaction outcome is uncertain.
                // Keep the blob and let reconciliation check the committed row on restart.
                return Err(error.into());
            }
            Ok(true)
        })
    }

    pub fn read(
        &self,
        storage: &Storage,
        source: PdfSource,
        offset: u64,
        length: usize,
    ) -> Result<Vec<u8>, AppError> {
        if length == 0 || length > CHUNK_LIMIT {
            return Err(AppError::InvalidDocument);
        }
        let mut file = match source {
            PdfSource::Document(id) => library::file(storage, id)?,
            PdfSource::Staged(ticket) => self
                .staged
                .lock()
                .map_err(|_| AppError::Internal)?
                .get(&ticket)
                .ok_or(AppError::MissingDocument)?
                .file
                .reopen()?,
        };
        let end = offset
            .checked_add(length as u64)
            .ok_or(AppError::InvalidDocument)?;
        if end > file.metadata()?.len() {
            return Err(AppError::InvalidDocument);
        }
        let mut bytes = vec![0; length];
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut bytes)?;
        Ok(bytes)
    }
}

fn clean_metadata(value: Option<String>, max_length: usize) -> Option<String> {
    value
        .map(|text| {
            text.trim()
                .chars()
                .filter(|c| !c.is_control())
                .take(max_length)
                .collect::<String>()
        })
        .filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::storage::{AppPaths, library};

    #[test]
    fn publishes_a_managed_copy_and_deduplicates_by_content() {
        let directory = tempfile::tempdir().unwrap();
        let mut external_folder = directory.path().join("external");
        for layer in 0..5 {
            external_folder.push(format!("level-{layer}-{}", "long".repeat(13)));
        }
        fs::create_dir_all(&external_folder).unwrap();
        let external = external_folder.join("中文 & Notes #1.pdf");
        assert!(external.to_string_lossy().len() > 260);
        let copy = directory.path().join("copy.pdf");
        let root = directory.path().join("app");
        let bytes = b"%PDF-1.7\nunit transport sample";
        fs::write(&external, bytes).unwrap();
        fs::write(&copy, bytes).unwrap();
        let storage = Storage::new(AppPaths::new(root.clone()));
        let imports = Imports::default();
        imports
            .enqueue(vec![external.clone(), copy.clone()])
            .unwrap();
        let Some(ImportCandidate::Staged { ticket, .. }) = imports.stage_next(&storage).unwrap()
        else {
            panic!("PDF was not staged");
        };
        assert_eq!(
            imports
                .read(&storage, PdfSource::Staged(ticket), 0, 8)
                .unwrap(),
            &bytes[..8]
        );
        assert!(
            imports
                .commit(
                    &storage,
                    ticket,
                    PdfMetadata {
                        title: Some("Original".into()),
                        author: None,
                        page_count: 3
                    }
                )
                .unwrap()
        );
        assert!(matches!(
            imports.stage_next(&storage).unwrap(),
            Some(ImportCandidate::Duplicate { .. })
        ));
        let id = storage
            .with_connection(|db| {
                Ok(db.query_row("SELECT id FROM documents", [], |row| row.get::<_, i64>(0))?)
            })
            .unwrap();
        fs::remove_file(external).unwrap();
        drop(storage);
        let storage = Storage::new(AppPaths::new(root));
        assert_eq!(
            imports
                .read(&storage, PdfSource::Document(id), 0, bytes.len())
                .unwrap(),
            bytes
        );
        assert!(
            imports
                .read(&storage, PdfSource::Document(id), 0, CHUNK_LIMIT + 1)
                .is_err()
        );
        library::delete(&storage, id).unwrap();
        assert_eq!(fs::read(copy).unwrap(), bytes);
        assert!(library::list(&storage).unwrap().is_empty());
    }

    #[test]
    fn recovers_staging_and_unreferenced_blobs_after_interruption() {
        let directory = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(directory.path().to_owned());
        paths.ensure().unwrap();
        let staged = paths.staging.join("import-interrupted");
        let orphan = paths.documents.join(format!("{}.pdf", "a".repeat(64)));
        let unrelated = paths.documents.join("personal.pdf");
        for path in [&staged, &orphan, &unrelated] {
            fs::write(path, b"probe").unwrap();
        }
        Storage::new(paths).status().unwrap();
        assert!(!staged.exists());
        assert!(!orphan.exists());
        assert!(unrelated.exists());
    }
}
