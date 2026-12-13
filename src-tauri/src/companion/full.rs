use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use crate::{
    error::AppError,
    storage::analysis::VERSION,
    translation::{config::Profile, plan::input_tokens},
};

use super::{
    context::{self, Citation},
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
    // The largest supported context has two million tokens. Bound allocation
    // before loading arbitrary documents; return an estimate without sending.
    if bytes > 12_000_000 {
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

pub fn estimate(
    db: &Connection,
    document: i64,
    question: &str,
    profile: &Profile,
) -> Result<Value, AppError> {
    if question.len() > 64_000 {
        return Err(AppError::Ai("chat_input"));
    }
    let quote = match reference(db, document) {
        Ok(quote) => quote,
        Err(AppError::Ai("chat_full_large")) => {
            let bytes: i64 = db.query_row(
                "SELECT coalesce(sum(length(CAST(json_extract(data,'$.text') AS BLOB))+2),0)
                 FROM analysis_paragraphs WHERE document_id=?1 AND parser_version=?2",
                params![document, VERSION],
                |r| r.get(0),
            )?;
            return Ok(
                json!({"tokens":(bytes as u64).div_ceil(4),"capacity":profile.context_tokens.saturating_sub(profile.output_tokens),"fits":false}),
            );
        }
        Err(error) => return Err(error),
    };
    let current = context::user_message(question, &[quote]);
    let tokens = context::estimated_input(&[current]) + input_tokens(context::PROMPT);
    let capacity = profile.context_tokens.saturating_sub(profile.output_tokens);
    Ok(json!({"tokens":tokens,"capacity":capacity,"fits":tokens <= u64::from(capacity)}))
}
