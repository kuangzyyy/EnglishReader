use std::{fs, path::PathBuf};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::error::AppError;

use super::{AppPaths, Storage};

const SELECT_DOCUMENT: &str =
    "SELECT d.id,d.file_name,d.title,d.original_title,d.author,d.page_count,
    d.byte_size,d.imported_at,d.last_read_at,d.translation_status,p.page
    FROM documents d LEFT JOIN reading_progress p ON p.document_id=d.id";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    id: i64,
    file_name: String,
    title: String,
    original_title: Option<String>,
    author: Option<String>,
    page_count: u32,
    byte_size: i64,
    imported_at: i64,
    last_read_at: Option<i64>,
    translation_status: String,
    last_page: Option<u32>,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub page: u32,
    pub pdf_x: Option<f64>,
    pub pdf_y: Option<f64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    #[serde(flatten)]
    pub position: Position,
    pub scale: f64,
    pub zoom_mode: String,
    pub reading_mode: String,
    pub rotation: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    id: i64,
    label: String,
    #[serde(flatten)]
    position: Position,
}

#[derive(Serialize)]
pub struct ReadingDocument {
    document: Document,
    progress: Option<Progress>,
    bookmarks: Vec<Bookmark>,
    preferences: super::bilingual::Preferences,
}

fn document_row(row: &Row<'_>) -> rusqlite::Result<Document> {
    Ok(Document {
        id: row.get(0)?,
        file_name: row.get(1)?,
        title: row.get(2)?,
        original_title: row.get(3)?,
        author: row.get(4)?,
        page_count: row.get(5)?,
        byte_size: row.get(6)?,
        imported_at: row.get(7)?,
        last_read_at: row.get(8)?,
        translation_status: row.get(9)?,
        last_page: row.get(10)?,
    })
}

fn position_row(row: &Row<'_>, start: usize) -> rusqlite::Result<Position> {
    Ok(Position {
        page: row.get(start)?,
        pdf_x: row.get(start + 1)?,
        pdf_y: row.get(start + 2)?,
    })
}

fn document_path(paths: &AppPaths, db: &Connection, id: i64) -> Result<PathBuf, AppError> {
    let name: String = db
        .query_row(
            "SELECT local_path FROM documents WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(AppError::MissingDocument)?;
    if !managed_pdf_name(&name) {
        return Err(AppError::InvalidDocument);
    }
    Ok(paths.documents.join(name))
}

fn managed_pdf_name(name: &str) -> bool {
    name.strip_suffix(".pdf").is_some_and(|hash| {
        hash.len() == 64
            && hash
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

pub(super) fn reconcile_files(paths: &AppPaths, db: &Connection) {
    if let Ok(staging) = fs::read_dir(&paths.staging) {
        for entry in staging.flatten() {
            if entry.file_name().to_string_lossy().starts_with("import-") {
                remove_managed(&entry.path());
            }
        }
    }
    if let Ok(documents) = fs::read_dir(&paths.documents) {
        for entry in documents.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if managed_pdf_name(&name)
                && matches!(
                    db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM documents WHERE local_path=?1)",
                        [name.as_ref()],
                        |row| row.get::<_, bool>(0),
                    ),
                    Ok(false)
                )
            {
                remove_managed(&entry.path());
            }
        }
    }
}

pub fn remove_managed(path: &std::path::Path) {
    if let Err(error) = fs::remove_file(path)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(%error, "managed file cleanup deferred");
    }
}

pub fn list(storage: &Storage) -> Result<Vec<Document>, AppError> {
    storage.with_connection(|db| {
        let mut query = db.prepare(&format!(
            "{SELECT_DOCUMENT} ORDER BY d.imported_at DESC,d.id DESC"
        ))?;
        Ok(query
            .query_map([], document_row)?
            .collect::<rusqlite::Result<_>>()?)
    })
}

pub fn open(storage: &Storage, id: i64) -> Result<ReadingDocument, AppError> {
    storage.with_connection(|db| {
        let path = document_path(&storage.paths, db, id)?;
        if !fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file()) {
            return Err(AppError::MissingDocument);
        }
        db.execute("UPDATE documents SET last_read_at=unixepoch() WHERE id=?1", [id])?;
        let document = db.query_row(&format!("{SELECT_DOCUMENT} WHERE d.id=?1"), [id], document_row)?;
        let progress = db.query_row(
            "SELECT page,pdf_x,pdf_y,scale,zoom_mode,reading_mode,rotation FROM reading_progress WHERE document_id=?1",
            [id],
            |row| Ok(Progress {
                position: position_row(row, 0)?, scale: row.get(3)?, zoom_mode: row.get(4)?,
                reading_mode: row.get(5)?, rotation: row.get(6)?,
            }),
        ).optional()?;
        Ok(ReadingDocument { document, progress, bookmarks: read_bookmarks(db, id)?, preferences: super::bilingual::preferences(db, id)? })
    })
}

pub fn file(storage: &Storage, id: i64) -> Result<fs::File, AppError> {
    storage.with_connection(|db| {
        let path = document_path(&storage.paths, db, id)?;
        if !fs::symlink_metadata(&path)?.is_file() {
            return Err(AppError::MissingDocument);
        }
        Ok(fs::File::open(path)?)
    })
}

pub fn rename(storage: &Storage, id: i64, title: &str) -> Result<(), AppError> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 250 {
        return Err(AppError::InvalidDocument);
    }
    storage.with_connection(|db| {
        changed(db.execute(
            "UPDATE documents SET title=?1 WHERE id=?2",
            params![title, id],
        )?)
    })
}

pub fn delete(storage: &Storage, id: i64) -> Result<(), AppError> {
    storage.with_connection(|db| {
        let path = document_path(&storage.paths, db, id)?;
        changed(db.execute("DELETE FROM documents WHERE id=?1", [id])?)?;
        remove_managed(&path);
        Ok(())
    })
}

fn changed(rows: usize) -> Result<(), AppError> {
    if rows == 0 {
        Err(AppError::MissingDocument)
    } else {
        Ok(())
    }
}

fn validate_position(db: &Connection, id: i64, position: Position) -> Result<(), AppError> {
    let page_count: u32 = db
        .query_row(
            "SELECT page_count FROM documents WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(AppError::MissingDocument)?;
    if position.page == 0
        || position.page > page_count
        || !position
            .pdf_x
            .into_iter()
            .chain(position.pdf_y)
            .all(f64::is_finite)
    {
        return Err(AppError::InvalidDocument);
    }
    Ok(())
}

pub fn save_progress(storage: &Storage, id: i64, progress: Progress) -> Result<(), AppError> {
    let position = progress.position;
    if !(0.01..=8.0).contains(&progress.scale)
        || !matches!(
            progress.zoom_mode.as_str(),
            "custom" | "page-width" | "page-fit"
        )
        || !matches!(progress.reading_mode.as_str(), "continuous" | "single")
        || !matches!(progress.rotation, 0 | 90 | 180 | 270)
    {
        return Err(AppError::InvalidDocument);
    }
    storage.with_connection(|db| {
        validate_position(db, id, position)?;
        db.execute("INSERT INTO reading_progress(document_id,page,pdf_x,pdf_y,scale,zoom_mode,reading_mode,rotation)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(document_id) DO UPDATE SET
            page=excluded.page,pdf_x=excluded.pdf_x,pdf_y=excluded.pdf_y,scale=excluded.scale,
            zoom_mode=excluded.zoom_mode,reading_mode=excluded.reading_mode,rotation=excluded.rotation",
            params![id, position.page, position.pdf_x, position.pdf_y, progress.scale, progress.zoom_mode, progress.reading_mode, progress.rotation])?;
        Ok(())
    })
}

fn read_bookmarks(db: &Connection, id: i64) -> Result<Vec<Bookmark>, AppError> {
    let mut query = db.prepare(
        "SELECT id,label,page,pdf_x,pdf_y FROM bookmarks WHERE document_id=?1 ORDER BY page,id",
    )?;
    Ok(query
        .query_map([id], |row| {
            Ok(Bookmark {
                id: row.get(0)?,
                label: row.get(1)?,
                position: position_row(row, 2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

pub fn add_bookmark(
    storage: &Storage,
    id: i64,
    position: Position,
    label: &str,
) -> Result<Vec<Bookmark>, AppError> {
    let label = label.trim();
    if label.is_empty() || label.chars().count() > 100 {
        return Err(AppError::InvalidDocument);
    }
    storage.with_connection(|db| {
        validate_position(db, id, position)?;
        db.execute(
            "INSERT INTO bookmarks(document_id,page,pdf_x,pdf_y,label) VALUES (?1,?2,?3,?4,?5)",
            params![id, position.page, position.pdf_x, position.pdf_y, label],
        )?;
        read_bookmarks(db, id)
    })
}

pub fn delete_bookmark(
    storage: &Storage,
    id: i64,
    bookmark: i64,
) -> Result<Vec<Bookmark>, AppError> {
    storage.with_connection(|db| {
        changed(db.execute(
            "DELETE FROM bookmarks WHERE id=?1 AND document_id=?2",
            params![bookmark, id],
        )?)?;
        read_bookmarks(db, id)
    })
}

pub fn thumbnail(storage: &Storage, id: i64, page: u32) -> Result<Vec<u8>, AppError> {
    storage.with_connection(|db| {
        Ok(db
            .query_row(
                "SELECT png FROM thumbnails WHERE document_id=?1 AND page=?2",
                params![id, page],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or_default())
    })
}

pub fn save_thumbnail(storage: &Storage, id: i64, page: u32, png: &[u8]) -> Result<(), AppError> {
    if png.len() > 256 * 1024 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(AppError::InvalidDocument);
    }
    storage.with_connection(|db| {
        validate_position(
            db,
            id,
            Position {
                page,
                ..Position::default()
            },
        )?;
        db.execute(
            "INSERT OR IGNORE INTO thumbnails(document_id,page,png) VALUES (?1,?2,?3)",
            params![id, page, png],
        )?;
        Ok(())
    })
}
