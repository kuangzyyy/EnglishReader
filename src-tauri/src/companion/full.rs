use rusqlite::{Connection, OptionalExtension, params};

use crate::{error::AppError, storage::analysis::VERSION};

use super::{
    context::{Citation, MAX_REQUEST_BYTES},
    store,
};

pub fn reference(db: &Connection, document: i64) -> Result<Citation, AppError> {
    let (title, pages) = store::document(db, document)?;
    let indexed = db.query_row(
        "SELECT indexed FROM analysis_jobs WHERE document_id=?1 AND parser_version=?2 AND error IS NULL",
        params![document, VERSION], |r| r.get::<_,u32>(0),
    ).optional()?;
    if indexed != Some(pages) {
        return Err(AppError::Ai("chat_full_index"));
    }
    let bytes: i64 = db.query_row(
        "SELECT coalesce(sum(length(CAST(json_extract(data,'$.text') AS BLOB))+2),0)
         FROM analysis_paragraphs WHERE document_id=?1 AND parser_version=?2",
        params![document, VERSION],
        |r| r.get(0),
    )?;
    if bytes > MAX_REQUEST_BYTES as i64 {
        return Err(AppError::Ai("chat_full_large"));
    }
    let mut parts = db.prepare_cached(
        "SELECT json_extract(data,'$.text') FROM analysis_paragraphs
         WHERE document_id=?1 AND parser_version=?2 ORDER BY ordinal",
    )?;
    let mut text = String::with_capacity(bytes as usize);
    for part in parts.query_map(params![document, VERSION], |r| r.get::<_, String>(0))? {
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(&part?);
    }
    if text.trim().is_empty() {
        return Err(AppError::Ai("chat_full_index"));
    }
    Ok(Citation {
        text,
        page_from: 1,
        page_to: pages,
        pdf_x: None,
        pdf_y: None,
        document_title: title,
        context: None,
        translation: None,
    })
}
