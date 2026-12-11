use std::collections::{BTreeMap, BTreeSet};
use std::{
    io::{BufWriter, Write},
    path::Path,
};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::error::AppError;

use super::Storage;

pub const VERSION: u32 = 2;
const JOBS: &str = "SELECT d.id,d.page_count,j.extracted,j.indexed,j.error,j.characters,
    j.paragraphs,j.sentences,j.words,j.elapsed_ms,d.sha256,d.byte_size,j.carry,j.references_started,
    CASE WHEN j.error IS NOT NULL THEN 'failed'
        WHEN j.indexed=d.page_count AND j.characters=0 THEN 'scan'
        WHEN j.indexed=d.page_count THEN 'ready'
        WHEN j.extracted=d.page_count THEN 'indexing'
        WHEN j.extracted>0 THEN 'extracting' ELSE 'queued' END
    FROM analysis_jobs j JOIN documents d ON j.document_id=d.id";

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AnalysisRequest {
    Statuses,
    Next,
    Extract {
        id: i64,
        pages: Vec<ExtractedPage>,
        elapsed_ms: u32,
    },
    Evidence {
        id: i64,
    },
    Raw {
        id: i64,
        start: u32,
        end: u32,
    },
    Index {
        id: i64,
        start: u32,
        end: u32,
        paragraphs: Vec<Value>,
        carry: Value,
        references: bool,
        elapsed_ms: u32,
    },
    Fail {
        id: i64,
        error: String,
    },
    Retry {
        id: i64,
    },
    Page {
        id: i64,
        page: u32,
    },
    Target {
        id: i64,
        target: String,
    },
    Export {
        id: i64,
        start: u32,
        end: u32,
    },
}

#[derive(Deserialize)]
pub struct ExtractedPage {
    page: u32,
    characters: u32,
    raw: Value,
    evidence: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    from: u32,
    to: u32,
    page_from: u32,
    page_to: u32,
    #[serde(default)]
    index: u32,
    sentence_id: Option<String>,
}

fn parse_row(row: &Row<'_>, index: usize) -> rusqlite::Result<Value> {
    let text: String = row.get(index)?;
    serde_json::from_str(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn job(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id":row.get::<_, i64>(0)?, "pages":row.get::<_, u32>(1)?, "extracted":row.get::<_, u32>(2)?,
        "indexed":row.get::<_, u32>(3)?, "error":row.get::<_, Option<String>>(4)?,
        "characters":row.get::<_, i64>(5)?, "paragraphs":row.get::<_, i64>(6)?, "sentences":row.get::<_, i64>(7)?,
        "words":row.get::<_, i64>(8)?, "elapsedMs":row.get::<_, i64>(9)?, "hash":row.get::<_, String>(10)?,
        "bytes":row.get::<_, i64>(11)?, "carry":row.get::<_, Option<String>>(12)?,
        "references":row.get::<_, bool>(13)?, "status":row.get::<_, String>(14)?,
    }))
}

fn seed(db: &Connection) -> Result<(), AppError> {
    db.execute("INSERT OR IGNORE INTO analysis_jobs(document_id,parser_version) SELECT id,?1 FROM documents", [VERSION])?;
    Ok(())
}

fn checked_job(db: &Connection, id: i64) -> Result<(u32, u32, u32), AppError> {
    db.query_row(
        "SELECT d.page_count,j.extracted,j.indexed
        FROM analysis_jobs j JOIN documents d ON d.id=j.document_id
        WHERE j.document_id=?1 AND j.parser_version=?2 AND j.error IS NULL",
        params![id, VERSION],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()?
    .ok_or(AppError::MissingDocument)
}

fn store_extract(
    db: &mut Connection,
    id: i64,
    pages: Vec<ExtractedPage>,
    elapsed_ms: u32,
) -> Result<Value, AppError> {
    let tx = db.transaction()?;
    let (total, mut previous, _) = checked_job(&tx, id)?;
    let mut characters = 0u32;
    if pages.is_empty() || pages.len() > 12 {
        return Err(AppError::InvalidDocument);
    }
    for page in pages {
        if page.page != previous + 1
            || page.page > total
            || page.raw.get("page").and_then(Value::as_u64) != Some(u64::from(page.page))
        {
            return Err(AppError::InvalidDocument);
        }
        tx.execute("INSERT INTO analysis_pages (document_id,parser_version,page,raw,evidence) VALUES (?1,?2,?3,?4,?5)",
            params![id,VERSION,page.page,page.raw.to_string(),page.evidence.to_string()])?;
        characters = characters.saturating_add(page.characters);
        previous = page.page;
    }
    tx.execute(
        "UPDATE analysis_jobs SET extracted=?3,characters=characters+?4,elapsed_ms=elapsed_ms+?5
        WHERE document_id=?1 AND parser_version=?2",
        params![id, VERSION, previous, characters, elapsed_ms],
    )?;
    tx.commit()?;
    Ok(Value::Null)
}

fn evidence(db: &Connection, id: i64) -> Result<Value, AppError> {
    let mut query = db.prepare("SELECT evidence FROM analysis_pages WHERE document_id=?1 AND parser_version=?2 ORDER BY page")?;
    let rows = query.query_map(params![id, VERSION], |row| parse_row(row, 0))?;
    let mut edges = BTreeMap::new();
    let mut complete = BTreeSet::new();
    for row in rows {
        let value = row?;
        for edge in value["edges"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            *edges.entry(edge.to_owned()).or_insert(0) += 1;
        }
        for word in value["complete"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            complete.insert(word.to_owned());
        }
    }
    let repeated: Vec<_> = edges
        .into_iter()
        .filter_map(|(edge, count)| (count >= 2).then_some(edge))
        .collect();
    Ok(json!({ "repeated": repeated, "complete": complete }))
}

fn raw(db: &Connection, id: i64, start: u32, end: u32) -> Result<Vec<Value>, AppError> {
    if start == 0 || end < start || end - start > 32 {
        return Err(AppError::InvalidDocument);
    }
    let mut query = db.prepare("SELECT raw FROM analysis_pages WHERE document_id=?1 AND parser_version=?2 AND page BETWEEN ?3 AND ?4 ORDER BY page")?;
    Ok(query
        .query_map(params![id, VERSION, start, end], |row| parse_row(row, 0))?
        .collect::<rusqlite::Result<_>>()?)
}

fn take_entries(value: &mut Value, key: &str) -> Result<Vec<Entry>, AppError> {
    serde_json::from_value(
        value
            .get_mut(key)
            .map(Value::take)
            .ok_or(AppError::InvalidDocument)?,
    )
    .map_err(|_| AppError::InvalidDocument)
}

fn store_paragraph(
    db: &Connection,
    id: i64,
    ordinal: i64,
    end: u32,
    mut value: Value,
) -> Result<(usize, usize), AppError> {
    let sentences = take_entries(&mut value, "sentences")?;
    let words = take_entries(&mut value, "words")?;
    let paragraph = value["id"].as_str().ok_or(AppError::InvalidDocument)?;
    let from = value["pageFrom"]
        .as_u64()
        .ok_or(AppError::InvalidDocument)?;
    let to = value["pageTo"].as_u64().ok_or(AppError::InvalidDocument)?;
    if from == 0 || to < from || to > u64::from(end) || to - from > 6 {
        return Err(AppError::InvalidDocument);
    }
    db.execute(
        "INSERT INTO analysis_paragraphs VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![
            paragraph,
            id,
            VERSION,
            ordinal,
            from as i64,
            to as i64,
            value.to_string()
        ],
    )?;
    let mut page_index =
        db.prepare_cached("INSERT INTO analysis_page_index VALUES (?1,?2,?3,?4)")?;
    for page in from..=to {
        page_index.execute(params![id, VERSION, page as i64, paragraph])?;
    }
    let mut sentence_insert =
        db.prepare_cached("INSERT INTO analysis_sentences VALUES (?1,?2,?3,?4,?5,?6,?7)")?;
    for entry in &sentences {
        sentence_insert.execute(params![
            entry.id,
            paragraph,
            entry.index,
            entry.from,
            entry.to,
            entry.page_from,
            entry.page_to
        ])?;
    }
    let mut word_insert =
        db.prepare_cached("INSERT INTO analysis_words VALUES (?1,?2,?3,?4,?5,?6)")?;
    for entry in &words {
        word_insert.execute(params![
            entry.id,
            entry.sentence_id,
            entry.from,
            entry.to,
            entry.page_from,
            entry.page_to
        ])?;
    }
    Ok((sentences.len(), words.len()))
}

struct IndexBatch {
    id: i64,
    start: u32,
    end: u32,
    paragraphs: Vec<Value>,
    carry: Value,
    references: bool,
    elapsed_ms: u32,
}

fn store_index(db: &mut Connection, batch: IndexBatch) -> Result<Value, AppError> {
    let IndexBatch {
        id,
        start,
        end,
        paragraphs,
        carry,
        references,
        elapsed_ms,
    } = batch;
    let tx = db.transaction()?;
    let (total, extracted, indexed) = checked_job(&tx, id)?;
    if start != indexed + 1
        || end < start
        || end > extracted
        || end - start > 6
        || (end == total && carry.as_array().is_none_or(|value| !value.is_empty()))
    {
        return Err(AppError::InvalidDocument);
    }
    let mut ordinal: i64 = tx.query_row(
        "SELECT paragraphs FROM analysis_jobs WHERE document_id=?1 AND parser_version=?2",
        params![id, VERSION],
        |row| row.get(0),
    )?;
    let mut sentences = 0;
    let mut words = 0;
    for value in paragraphs {
        let (s, w) = store_paragraph(&tx, id, ordinal, end, value)?;
        ordinal += 1;
        sentences += s as i64;
        words += w as i64;
    }
    tx.execute("UPDATE analysis_jobs SET indexed=?3,paragraphs=?4,sentences=sentences+?5,words=words+?6,
        carry=?7,references_started=?8,elapsed_ms=elapsed_ms+?9 WHERE document_id=?1 AND parser_version=?2",
        params![id,VERSION,end,ordinal,sentences,words,carry.to_string(),references,elapsed_ms])?;
    tx.commit()?;
    Ok(Value::Null)
}

fn prepare_paragraph(db: &Connection, mut paragraph: Value) -> Result<Value, AppError> {
    let id = paragraph["id"].as_str().ok_or(AppError::InvalidDocument)?;
    let mut query = db.prepare_cached(
        "SELECT id,offset_from,offset_to,page_from,page_to,ordinal
        FROM analysis_sentences WHERE paragraph_id=?1 ORDER BY ordinal",
    )?;
    let sentences: Vec<Value> = query.query_map([id], |row| Ok(json!({
        "id":row.get::<_,String>(0)?,"from":row.get::<_,u32>(1)?,"to":row.get::<_,u32>(2)?,
        "pageFrom":row.get::<_,u32>(3)?,"pageTo":row.get::<_,u32>(4)?,"index":row.get::<_,u32>(5)?,
    })))?.collect::<rusqlite::Result<_>>()?;
    let mut query = db.prepare_cached("SELECT w.id,w.offset_from,w.offset_to,w.page_from,w.page_to,w.sentence_id
        FROM analysis_words w JOIN analysis_sentences s ON s.id=w.sentence_id WHERE s.paragraph_id=?1 ORDER BY w.offset_from")?;
    let words: Vec<Value> = query.query_map([id], |row| Ok(json!({
        "id":row.get::<_,String>(0)?,"from":row.get::<_,u32>(1)?,"to":row.get::<_,u32>(2)?,
        "pageFrom":row.get::<_,u32>(3)?,"pageTo":row.get::<_,u32>(4)?,"sentenceId":row.get::<_,String>(5)?,
    })))?.collect::<rusqlite::Result<_>>()?;
    paragraph["sentences"] = json!(sentences);
    paragraph["words"] = json!(words);
    Ok(paragraph)
}

fn page_bundle(db: &Connection, id: i64, start: u32, end: u32) -> Result<Value, AppError> {
    let mut query = db.prepare("SELECT p.data FROM analysis_paragraphs p WHERE p.id IN
        (SELECT paragraph_id FROM analysis_page_index WHERE document_id=?1 AND parser_version=?2 AND page BETWEEN ?3 AND ?4)
        ORDER BY p.ordinal")?;
    let mut paragraphs = Vec::new();
    let mut first = start;
    let mut last = end;
    for result in query.query_map(params![id, VERSION, start, end], |row| parse_row(row, 0))? {
        let paragraph = prepare_paragraph(db, result?)?;
        first = first.min(paragraph["pageFrom"].as_u64().unwrap_or(u64::from(start)) as u32);
        last = last.max(paragraph["pageTo"].as_u64().unwrap_or(u64::from(end)) as u32);
        paragraphs.push(paragraph);
    }
    let pages = raw(db, id, first, last)?;
    let status = db
        .query_row(
            &format!("{JOBS} WHERE d.id=?1 AND j.parser_version=?2"),
            params![id, VERSION],
            |row| row.get::<_, String>(14),
        )
        .optional()?
        .unwrap_or_else(|| "queued".to_owned());
    Ok(json!({ "page":start,"status":status,"raw":pages,"paragraphs":paragraphs }))
}

fn target(db: &Connection, id: i64, key: &str) -> Result<Value, AppError> {
    let (page, ordinal): (u32,i64) = db.query_row(
        "SELECT p.page_from,p.ordinal FROM analysis_paragraphs p WHERE p.document_id=?1 AND p.parser_version=?3 AND p.id IN
            (SELECT ?2 UNION SELECT s.paragraph_id FROM analysis_sentences s WHERE s.id=?2
             UNION SELECT s.paragraph_id FROM analysis_sentences s JOIN analysis_words w ON w.sentence_id=s.id WHERE w.id=?2)",
        params![id,key,VERSION], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional()?.ok_or(AppError::MissingDocument)?;
    let mut query = db.prepare(
        "SELECT page_from,page_to,data FROM analysis_paragraphs
        WHERE document_id=?1 AND parser_version=?2 AND ordinal BETWEEN ?3 AND ?4 ORDER BY ordinal",
    )?;
    let mut paragraphs = Vec::new();
    let mut source_pages = std::collections::BTreeSet::new();
    for result in query.query_map(params![id, VERSION, ordinal - 1, ordinal + 1], |row| {
        Ok((
            row.get::<_, u32>(0)?,
            row.get::<_, u32>(1)?,
            parse_row(row, 2)?,
        ))
    })? {
        let (from, to, data) = result?;
        source_pages.extend(from..=to);
        paragraphs.push(prepare_paragraph(db, data)?);
    }
    let mut pages = Vec::new();
    for source in source_pages {
        pages.extend(raw(db, id, source, source)?);
    }
    let status: String = db.query_row(
        &format!("{JOBS} WHERE d.id=?1 AND j.parser_version=?2"),
        params![id, VERSION],
        |row| row.get(14),
    )?;
    Ok(json!({ "page":page,"status":status,"raw":pages,"paragraphs":paragraphs }))
}

pub fn run(storage: &Storage, request: AnalysisRequest) -> Result<Value, AppError> {
    storage.with_connection(|db| match request {
        AnalysisRequest::Statuses => {
            seed(db)?;
            let mut query = db.prepare(&format!("{JOBS} WHERE j.parser_version=?1 ORDER BY d.id"))?;
            Ok(json!(query.query_map([VERSION],job)?.collect::<rusqlite::Result<Vec<_>>>()?))
        }
        AnalysisRequest::Next => {
            seed(db)?;
            Ok(db.query_row(&format!("{JOBS} WHERE j.parser_version=?1 AND j.error IS NULL AND j.indexed<d.page_count ORDER BY d.id LIMIT 1"),
                [VERSION],job).optional()?.unwrap_or(Value::Null))
        }
        AnalysisRequest::Extract { id,pages,elapsed_ms } => store_extract(db,id,pages,elapsed_ms),
        AnalysisRequest::Evidence { id } => evidence(db,id),
        AnalysisRequest::Raw { id,start,end } => Ok(json!(raw(db,id,start,end)?)),
        AnalysisRequest::Index { id,start,end,paragraphs,carry,references,elapsed_ms } =>
            store_index(db,IndexBatch { id,start,end,paragraphs,carry,references,elapsed_ms }),
        AnalysisRequest::Fail { id,error } => {
            db.execute("UPDATE analysis_jobs SET error=?3 WHERE document_id=?1 AND parser_version=?2",
                params![id,VERSION,error.chars().take(300).collect::<String>()])?;
            Ok(Value::Null)
        }
        AnalysisRequest::Retry { id } => {
            db.execute("UPDATE analysis_jobs SET error=NULL WHERE document_id=?1 AND parser_version=?2",params![id,VERSION])?;
            Ok(Value::Null)
        }
        AnalysisRequest::Page { id,page } => page_bundle(db,id,page,page),
        AnalysisRequest::Target { id,target: key } => target(db,id,&key),
        AnalysisRequest::Export { id,start,end } => page_bundle(db,id,start,end),
    })
}

pub fn export_document(storage: &Storage, id: i64, path: &Path) -> Result<(), AppError> {
    let total: u32 = storage.with_connection(|db| {
        let (total, _, indexed) = checked_job(db, id)?;
        if total != indexed {
            return Err(AppError::InvalidDocument);
        }
        Ok(total)
    })?;
    let parent = path.parent().ok_or(AppError::InvalidDocument)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    {
        let mut out = BufWriter::new(file.as_file_mut());
        write!(
            out,
            "{{\"parserVersion\":{VERSION},\"documentId\":{id},\"chunks\":["
        )?;
        for start in (1..=total).step_by(8) {
            if start > 1 {
                write!(out, ",")?;
            }
            let end = (start + 7).min(total);
            let mut batch = storage.with_connection(|db| page_bundle(db, id, start, end))?;
            if let Some(raw) = batch["raw"].as_array_mut() {
                raw.retain(|page| {
                    page["page"]
                        .as_u64()
                        .is_some_and(|p| p >= u64::from(start) && p <= u64::from(end))
                });
            }
            if let Some(paragraphs) = batch["paragraphs"].as_array_mut() {
                paragraphs.retain(|p| {
                    p["pageFrom"]
                        .as_u64()
                        .is_some_and(|p| p >= u64::from(start))
                });
            }
            serde_json::to_writer(&mut out, &batch).map_err(std::io::Error::other)?;
        }
        write!(out, "]}}")?;
        out.flush()?;
    }
    file.as_file().sync_all()?;
    file.persist(path).map_err(|failure| failure.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{AppPaths, library};

    fn extraction(page: u32) -> ExtractedPage {
        ExtractedPage {
            page,
            characters: 6,
            raw: json!({"page":page,"items":[]}),
            evidence: json!({"edges":[],"complete":["sample"]}),
        }
    }

    #[test]
    fn resumes_checkpoints_without_duplicates_and_cascades_when_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let storage = Storage::new(AppPaths::new(dir.path().to_owned()));
        storage.with_connection(|db| {
            let hash = "a".repeat(64);
            db.execute("INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size) VALUES(1,?1,?2,'fixture.pdf','Fixture',2,12)",
                params![hash,format!("{hash}.pdf")])?;
            Ok(())
        }).unwrap();
        assert_eq!(
            run(&storage, AnalysisRequest::Next).unwrap()["status"],
            "queued"
        );
        run(
            &storage,
            AnalysisRequest::Extract {
                id: 1,
                pages: vec![extraction(1)],
                elapsed_ms: 2,
            },
        )
        .unwrap();
        drop(storage);

        let storage = Storage::new(AppPaths::new(dir.path().to_owned()));
        let before = run(&storage, AnalysisRequest::Next).unwrap();
        assert_eq!(before["extracted"], 1);
        assert_eq!(before["status"], "extracting");
        assert!(
            run(
                &storage,
                AnalysisRequest::Extract {
                    id: 1,
                    pages: vec![extraction(1)],
                    elapsed_ms: 1
                }
            )
            .is_err()
        );
        run(
            &storage,
            AnalysisRequest::Extract {
                id: 1,
                pages: vec![extraction(2)],
                elapsed_ms: 2,
            },
        )
        .unwrap();
        run(
            &storage,
            AnalysisRequest::Index {
                id: 1,
                start: 1,
                end: 1,
                paragraphs: vec![],
                carry: json!([]),
                references: false,
                elapsed_ms: 1,
            },
        )
        .unwrap();
        drop(storage);

        let storage = Storage::new(AppPaths::new(dir.path().to_owned()));
        assert_eq!(run(&storage, AnalysisRequest::Next).unwrap()["indexed"], 1);
        let paragraph = json!({
            "id":"fixture:p","pageFrom":1,"pageTo":2,"text":"Sample sentence.",
            "sentences":[{"id":"fixture:s","from":0,"to":16,"pageFrom":1,"pageTo":2,"index":0}],
            "words":[{"id":"fixture:w","from":0,"to":6,"pageFrom":1,"pageTo":1,"sentenceId":"fixture:s"}],
        });
        run(
            &storage,
            AnalysisRequest::Index {
                id: 1,
                start: 2,
                end: 2,
                paragraphs: vec![paragraph],
                carry: json!([]),
                references: false,
                elapsed_ms: 2,
            },
        )
        .unwrap();
        assert!(run(&storage, AnalysisRequest::Next).unwrap().is_null());
        assert_eq!(
            run(
                &storage,
                AnalysisRequest::Target {
                    id: 1,
                    target: "fixture:w".to_owned()
                }
            )
            .unwrap()["paragraphs"][0]["words"][0]["id"],
            "fixture:w"
        );
        let output = dir.path().join("analysis.json");
        export_document(&storage, 1, &output).unwrap();
        let exported: Value = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
        assert_eq!(exported["parserVersion"], VERSION);
        library::delete(&storage, 1).unwrap();
        storage
            .with_connection(|db| {
                for name in [
                    "analysis_jobs",
                    "analysis_pages",
                    "analysis_page_index",
                    "analysis_paragraphs",
                    "analysis_sentences",
                    "analysis_words",
                ] {
                    let count: i64 =
                        db.query_row(&format!("SELECT COUNT(*) FROM {name}"), [], |row| {
                            row.get(0)
                        })?;
                    assert_eq!(count, 0, "{name}");
                }
                Ok(())
            })
            .unwrap();
    }
}
