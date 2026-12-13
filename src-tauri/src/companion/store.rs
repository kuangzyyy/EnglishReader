use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, from_str, json};

use crate::error::AppError;

use super::context::{self, Citation};
use super::network::Usage;

pub const PAGE_SIZE: usize = 24;

pub fn document(db: &Connection, id: i64) -> Result<(String, u32), AppError> {
    db.query_row(
        "SELECT title,page_count FROM documents WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?
    .ok_or(AppError::MissingDocument)
}

pub fn verify(db: &Connection, doc: i64, thread: i64) -> Result<(), AppError> {
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_threads WHERE id=?1 AND document_id=?2)",
        [thread, doc],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(AppError::Ai("chat_missing"));
    }
    Ok(())
}

pub fn new(db: &Connection, doc: i64) -> Result<i64, AppError> {
    document(db, doc)?;
    db.execute(
        "INSERT INTO chat_threads(document_id,title) VALUES(?1,'新对话')",
        [doc],
    )?;
    Ok(db.last_insert_rowid())
}

pub fn list(db: &Connection, doc: i64) -> Result<Value, AppError> {
    document(db, doc)?;
    let mut query = db.prepare_cached(
        "SELECT id,title,created_at,updated_at FROM chat_threads
        WHERE document_id=?1 ORDER BY updated_at DESC,id DESC",
    )?;
    let threads = query
        .query_map([doc], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?,"title":r.get::<_,String>(1)?,
                "createdAt":r.get::<_,i64>(2)?,"updatedAt":r.get::<_,i64>(3)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"threads":threads,"model":crate::translation::config::active(db)?.map(|p| p.model)}))
}

pub fn rename(db: &Connection, doc: i64, thread: i64, title: &str) -> Result<(), AppError> {
    verify(db, doc, thread)?;
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 100 || title.chars().any(char::is_control) {
        return Err(AppError::Ai("chat_input"));
    }
    db.execute(
        "UPDATE chat_threads SET title=?2,updated_at=unixepoch() WHERE id=?1",
        params![thread, title],
    )?;
    Ok(())
}

pub fn delete(db: &Connection, doc: i64, thread: i64) -> Result<(), AppError> {
    verify(db, doc, thread)?;
    db.execute("DELETE FROM chat_threads WHERE id=?1", [thread])?;
    Ok(())
}

pub fn history(
    db: &Connection,
    doc: i64,
    thread: i64,
    before: Option<i64>,
) -> Result<Value, AppError> {
    verify(db, doc, thread)?;
    let mut query = db.prepare_cached(
        "SELECT id,question,citations,created_at FROM chat_turns
        WHERE thread_id=?1 AND id<?2 ORDER BY id DESC LIMIT ?3",
    )?;
    let mut records = query
        .query_map(
            params![thread, before.unwrap_or(i64::MAX), PAGE_SIZE as i64 + 1],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = records.len() > PAGE_SIZE;
    records.truncate(PAGE_SIZE);
    let mut turns = Vec::new();
    let mut answers = db.prepare_cached(
        "SELECT id,model,content,state,error,input_tokens,output_tokens,cost,
        elapsed_ms,context_ms,created_at FROM chat_answers WHERE turn_id=?1 ORDER BY id",
    )?;
    for (id, question, citations, created) in records.into_iter().rev() {
        let items = answers.query_map([id], |r| Ok(json!({
            "id":r.get::<_,i64>(0)?,"model":r.get::<_,String>(1)?,"content":r.get::<_,String>(2)?,
            "state":r.get::<_,String>(3)?,"error":r.get::<_,Option<String>>(4)?,
            "inputTokens":r.get::<_,Option<i64>>(5)?,"outputTokens":r.get::<_,Option<i64>>(6)?,
            "cost":r.get::<_,Option<f64>>(7)?,"elapsedMs":r.get::<_,Option<i64>>(8)?,
            "contextMs":r.get::<_,i64>(9)?,"createdAt":r.get::<_,i64>(10)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
        turns.push(json!({"id":id,"question":question,"citations":from_str::<Value>(&citations).map_err(|_| AppError::Internal)?,
            "createdAt":created,"answers":items}));
    }
    Ok(json!({"turns":turns,"more":more}))
}

pub fn last_question(
    db: &Connection,
    thread: i64,
    turn: i64,
) -> Result<(String, Vec<Citation>, context::ReferenceMode), AppError> {
    let (question, citations, mode) = db
        .query_row(
            "SELECT question,citations,reference_mode FROM chat_turns WHERE thread_id=?1 AND id=?2
        AND id=(SELECT max(id) FROM chat_turns WHERE thread_id=?1)",
            [thread, turn],
            |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        )
        .optional()?
        .ok_or(AppError::Ai("chat_missing"))?;
    Ok((
        question,
        from_str(&citations).map_err(|_| AppError::Internal)?,
        context::ReferenceMode::parse(&mode),
    ))
}

pub fn recent(
    db: &Connection,
    thread: i64,
    before: i64,
    include_selected: bool,
) -> Result<Vec<[Value; 2]>, AppError> {
    let mut query = db.prepare_cached("SELECT t.question,CASE WHEN ?3 AND t.reference_mode='selected' THEN t.citations ELSE '[]' END,a.content FROM chat_turns t
        JOIN chat_answers a ON a.id=(SELECT max(id) FROM chat_answers WHERE turn_id=t.id AND state='complete')
        WHERE t.thread_id=?1 AND t.id<?2 ORDER BY t.id DESC LIMIT 48")?;
    let mut history = Vec::new();
    for row in query.query_map(params![thread, before, include_selected], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })? {
        let (question, refs, answer) = row?;
        let refs: Vec<Citation> = from_str(&refs).map_err(|_| AppError::Internal)?;
        history.push([
            context::user_message(&question, &refs),
            json!({"role":"assistant","content":answer}),
        ]);
    }
    Ok(history)
}

pub fn insert_turn(
    db: &Connection,
    thread: i64,
    question: &str,
    citations: &[Citation],
    mode: context::ReferenceMode,
) -> Result<i64, AppError> {
    let refs = serde_json::to_string(citations).map_err(|_| AppError::Internal)?;
    let title: String = question
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(38)
        .collect();
    db.execute(
        "UPDATE chat_threads SET title=?2 WHERE id=?1 AND title='新对话' AND
        NOT EXISTS(SELECT 1 FROM chat_turns WHERE thread_id=?1)",
        params![thread, title],
    )?;
    db.execute(
        "INSERT INTO chat_turns(thread_id,question,citations,reference_mode) VALUES(?1,?2,?3,?4)",
        params![thread, question, refs, mode.name()],
    )?;
    Ok(db.last_insert_rowid())
}

pub fn insert_answer(
    db: &Connection,
    thread: i64,
    turn: i64,
    model: &str,
    context_ms: u64,
    estimated_input: u64,
    reserved_output: u32,
) -> Result<i64, AppError> {
    db.execute(
        "UPDATE chat_threads SET updated_at=unixepoch() WHERE id=?1",
        [thread],
    )?;
    db.execute(
        "INSERT INTO chat_answers(turn_id,model,context_ms,state,estimated_input,reserved_output)
         VALUES(?1,?2,?3,'running',?4,?5)",
        params![
            turn,
            model,
            context_ms as i64,
            estimated_input as i64,
            reserved_output
        ],
    )?;
    Ok(db.last_insert_rowid())
}

pub fn spent(db: &Connection, thread: i64) -> Result<(u64, u64), AppError> {
    Ok(db
        .prepare_cached(
            "SELECT coalesce(sum(coalesce(a.input_tokens,a.estimated_input)),0),
                coalesce(sum(coalesce(a.output_tokens,a.reserved_output)),0)
         FROM chat_answers a JOIN chat_turns t ON t.id=a.turn_id WHERE t.thread_id=?1",
        )?
        .query_row([thread], |row| {
            Ok((
                row.get::<_, i64>(0)?.max(0) as u64,
                row.get::<_, i64>(1)?.max(0) as u64,
            ))
        })?)
}

pub fn checkpoint(db: &Connection, id: i64, content: &str) -> Result<(), AppError> {
    db.execute(
        "UPDATE chat_answers SET content=?2 WHERE id=?1 AND state='running'",
        params![id, content],
    )?;
    Ok(())
}

pub struct Finished<'a> {
    pub content: &'a str,
    pub state: &'static str,
    pub error: Option<&'static str>,
    pub usage: Usage,
    pub cost: Option<f64>,
    pub elapsed_ms: u64,
}

pub fn finish(db: &Connection, id: i64, answer: Finished<'_>) -> Result<(), AppError> {
    db.execute(
        "UPDATE chat_answers SET content=?2,state=?3,error=?4,input_tokens=?5,
        output_tokens=?6,cost=?7,elapsed_ms=?8 WHERE id=?1 AND state='running'",
        params![
            id,
            answer.content,
            answer.state,
            answer.error,
            answer.usage.input.map(|n| n as i64),
            answer.usage.output.map(|n| n as i64),
            answer.cost,
            answer.elapsed_ms as i64
        ],
    )?;
    Ok(())
}
