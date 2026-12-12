use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    error::AppError,
    translation::{plan::sentence_text, store::sentence_with_source},
};

use super::{Storage, analysis::VERSION};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
    page: u32,
    id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    mode: String,
    navigation: bool,
    width: u32,
    synchronized: bool,
    font_size: u32,
    anchor: Option<Anchor>,
    sentence_panel: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            mode: "original".to_owned(),
            navigation: true,
            width: 420,
            synchronized: true,
            font_size: 17,
            anchor: None,
            sentence_panel: false,
        }
    }
}

pub fn preferences(db: &Connection, id: i64) -> Result<Preferences, AppError> {
    let value = db
        .query_row(
            "SELECT settings FROM reader_preferences WHERE document_id=?1",
            [id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(value
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default())
}

fn pages(db: &Connection, id: i64) -> Result<u32, AppError> {
    db.query_row(
        "SELECT page_count FROM documents WHERE id=?1",
        [id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or(AppError::MissingDocument)
}

pub fn save(storage: &Storage, id: i64, value: Preferences) -> Result<(), AppError> {
    storage.with_connection(|db| {
        let count = pages(db, id)?;
        if !matches!(value.mode.as_str(), "original" | "bilingual")
            || !(270..=1000).contains(&value.width)
            || !(13..=28).contains(&value.font_size)
            || value.anchor.as_ref().is_some_and(|anchor| {
                anchor.page == 0 || anchor.page > count || anchor.id.len() > 200
            })
        {
            return Err(AppError::InvalidDocument);
        }
        let data = serde_json::to_string(&value).map_err(|_| AppError::InvalidDocument)?;
        db.execute(
            "INSERT INTO reader_preferences(document_id,settings) VALUES(?1,?2)
            ON CONFLICT(document_id) DO UPDATE SET settings=excluded.settings",
            params![id, data],
        )?;
        Ok(())
    })
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Request {
    Page { document: i64, page: u32 },
    Sentence { document: i64, id: String },
}

fn packet(db: &Connection, document: i64, page: u32) -> Result<Value, AppError> {
    if page == 0 || page > pages(db, document)? {
        return Err(AppError::InvalidDocument);
    }
    let raw = db
        .query_row(
            "SELECT raw FROM analysis_pages WHERE document_id=?1 AND parser_version=?2 AND page=?3",
            params![document, VERSION, page],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .ok_or(AppError::Ai("ai_index"))?;
    let source: Value = serde_json::from_str(&raw).map_err(|_| AppError::Ai("ai_index"))?;
    let scanned = source["items"].as_array().is_none_or(|items| {
        items
            .iter()
            .all(|item| item["text"].as_str().is_none_or(|s| s.trim().is_empty()))
    });
    let mut query = db.prepare_cached("SELECT p.id,p.data FROM analysis_page_index i JOIN analysis_paragraphs p ON p.id=i.paragraph_id
        WHERE i.document_id=?1 AND i.parser_version=?2 AND i.page=?3 ORDER BY p.ordinal")?;
    let mut sentences = db.prepare_cached(
        "SELECT id,offset_from,offset_to,page_from,page_to FROM analysis_sentences
        WHERE paragraph_id=?1 AND page_from=?2 ORDER BY ordinal",
    )?;
    let mut paragraphs = Vec::new();
    for row in query.query_map(params![document, VERSION, page], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, raw) = row?;
        let data: Value = serde_json::from_str(&raw).map_err(|_| AppError::Ai("ai_index"))?;
        let original: Vec<u16> = data["text"]
            .as_str()
            .ok_or(AppError::Ai("ai_index"))?
            .encode_utf16()
            .collect();
        let mappings = data["source"].as_array().ok_or(AppError::Ai("ai_index"))?;
        let lines = data["lines"].as_array().ok_or(AppError::Ai("ai_index"))?;
        let first_box = lines
            .iter()
            .find(|line| line["page"] == page)
            .map_or(Value::Null, |line| line["box"].clone());
        let mut entries = Vec::new();
        for row in sentences.query_map(params![id, page], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, u32>(1)?,
                r.get::<_, u32>(2)?,
                r.get::<_, u32>(3)?,
                r.get::<_, u32>(4)?,
            ))
        })? {
            let (key, from, to, start, end) = row?;
            let text = original
                .get(from as usize..to as usize)
                .and_then(|s| String::from_utf16(s).ok())
                .ok_or(AppError::Ai("ai_index"))?;
            let translation = sentence_with_source(db, document, &key, &text)?;
            let anchor = mappings
                .iter()
                .find(|map| {
                    map[2] == page
                        && map[0].as_u64().is_some_and(|n| n < u64::from(to))
                        && map[1].as_u64().is_some_and(|n| n > u64::from(from))
                })
                .and_then(|map| map[3].as_u64())
                .map_or_else(
                    || first_box.clone(),
                    |item| source["items"][item as usize]["box"].clone(),
                );
            entries.push(json!({"id":key,"translation":translation,"text":if translation.is_none() {Some(text)} else {None},
                "pageFrom":start,"pageTo":end,"box":anchor}));
        }
        let special = entries.is_empty() && data["kind"] == "formula" && data["pageFrom"] == page;
        if !entries.is_empty() || special {
            let preserved = if special {
                let original = lines
                    .iter()
                    .filter(|line| line["page"] == page)
                    .filter_map(|line| line["items"].as_array())
                    .flatten()
                    .filter_map(|item| {
                        let index = item.as_u64()? as usize;
                        source["items"][index]["text"].as_str()
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
                if original.trim().is_empty() {
                    data["text"].clone()
                } else {
                    json!(original)
                }
            } else {
                Value::Null
            };
            paragraphs.push(
                json!({"id":id,"kind":data["kind"],"box":first_box,"sentences":entries,
                "preserved":preserved}),
            );
        }
    }
    Ok(json!({"page":page,"scanned":scanned,"paragraphs":paragraphs}))
}

fn chapter(db: &Connection, document: i64, key: &str) -> Result<Option<String>, AppError> {
    Ok(db.query_row("SELECT json_extract(h.data,'$.text') FROM analysis_sentences s
        JOIN analysis_paragraphs p ON p.id=s.paragraph_id
        JOIN analysis_paragraphs h ON h.document_id=p.document_id AND h.parser_version=p.parser_version AND h.ordinal<=p.ordinal
        WHERE s.id=?1 AND p.document_id=?2 AND p.parser_version=?3 AND json_extract(h.data,'$.kind') IN ('title','heading')
        ORDER BY h.ordinal DESC LIMIT 1",params![key,document,VERSION], |r|r.get(0)).optional()?)
}

fn adjacent(
    db: &Connection,
    document: i64,
    key: &str,
    next: bool,
) -> Result<Option<String>, AppError> {
    let sql = if next {
        "SELECT s.id FROM analysis_sentences current JOIN analysis_paragraphs p ON p.id=current.paragraph_id
         JOIN analysis_paragraphs q ON q.document_id=p.document_id AND q.parser_version=p.parser_version AND q.ordinal>=p.ordinal
         JOIN analysis_sentences s ON s.paragraph_id=q.id
         WHERE current.id=?1 AND p.document_id=?2 AND p.parser_version=?3 AND (q.ordinal>p.ordinal OR s.ordinal>current.ordinal)
         ORDER BY q.ordinal,s.ordinal LIMIT 1"
    } else {
        "SELECT s.id FROM analysis_sentences current JOIN analysis_paragraphs p ON p.id=current.paragraph_id
         JOIN analysis_paragraphs q ON q.document_id=p.document_id AND q.parser_version=p.parser_version AND q.ordinal<=p.ordinal
         JOIN analysis_sentences s ON s.paragraph_id=q.id
         WHERE current.id=?1 AND p.document_id=?2 AND p.parser_version=?3 AND (q.ordinal<p.ordinal OR s.ordinal<current.ordinal)
         ORDER BY q.ordinal DESC,s.ordinal DESC LIMIT 1"
    };
    Ok(db
        .prepare_cached(sql)?
        .query_row(params![key, document, VERSION], |r| r.get(0))
        .optional()?)
}

pub fn read(storage: &Storage, request: Request) -> Result<Value, AppError> {
    storage.with_connection(|db| match request {
        Request::Page { document, page } => packet(db, document, page),
        Request::Sentence { document, id } => {
            let value = sentence_text(db, document, &id)?
                .map(|source| sentence_with_source(db, document, &id, &source))
                .transpose()?.flatten();
            Ok(json!({"translation":value,"chapter":chapter(db,document,&id)?,
                "previous":adjacent(db,document,&id,false)?,"next":adjacent(db,document,&id,true)?}))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    fn page_packets_keep_exact_ids_and_one_owner_for_a_cross_page_sentence() {
        let workspace = tempfile::tempdir().unwrap();
        let db = super::super::database::open(&workspace.path().join("reader.sqlite3")).unwrap();
        let hash = "a".repeat(64);
        db.execute(
            "INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size)
                    VALUES(1,?1,?1||'.pdf','demo.pdf','Demo',2,100)",
            [&hash],
        )
        .unwrap();
        db.execute(
            "INSERT INTO analysis_jobs(document_id,parser_version) VALUES(1,?1)",
            [VERSION],
        )
        .unwrap();
        let raw = json!({"items":[{"text":"Same 😀.","box":[1,2,3,4]},{"text":"E = mc²","box":[4,5,9,8]}]}).to_string();
        for page in [1, 2] {
            db.execute(
                "INSERT INTO analysis_pages VALUES(1,?1,?2,?3,'{}')",
                params![VERSION, page, raw],
            )
            .unwrap();
        }
        for (id, ordinal, from, to, answer) in [
            ("a", 0, 1, 2, "第一条缓存。"),
            ("b", 1, 2, 2, "第二条缓存。"),
        ] {
            let key = format!("paragraph-{id}");
            let data = json!({"text":"Same 😀.","kind":"body","pageFrom":from,
                "lines":[{"page":from,"box":[0,0,10,10]}],"source":[[0,8,from,0,0,8]]});
            db.execute(
                "INSERT INTO analysis_paragraphs VALUES(?1,1,?2,?3,?4,?5,?6)",
                params![key, VERSION, ordinal, from, to, data.to_string()],
            )
            .unwrap();
            for page in from..=to {
                db.execute(
                    "INSERT INTO analysis_page_index VALUES(1,?1,?2,?3)",
                    params![VERSION, page, key],
                )
                .unwrap();
            }
            db.execute(
                "INSERT INTO analysis_sentences VALUES(?1,?2,0,0,8,?3,?4)",
                params![id, key, from, to],
            )
            .unwrap();
            if ordinal == 0 {
                db.execute("INSERT INTO ai_profiles(id,saved) VALUES('mock','{}')", [])
                    .unwrap();
                db.execute("INSERT INTO translation_jobs(id,document_id,document_hash,parser_version,
                    prompt_version,profile_id,state,scope,estimate) VALUES(1,1,?1,?2,1,'mock','complete','{}','{}')",
                    params![hash,VERSION]).unwrap();
            }
            let source_hash = Sha256::digest("Same 😀.".as_bytes())
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>();
            db.execute(
                "INSERT INTO translation_sources VALUES(1,?1,'sentence',?2,?3,1)",
                params![id, source_hash, hash],
            )
            .unwrap();
            db.execute(
                "INSERT INTO translation_units(job_id,target,part,source,state,answer)
                VALUES(1,?1,0,'{}','done',?2)",
                params![id, answer],
            )
            .unwrap();
        }
        let formula = json!({"text":"E = mc2", "kind":"formula","pageFrom":1,"source":[],
            "lines":[{"page":1,"box":[4,5,9,8],"items":[1]}]});
        db.execute(
            "INSERT INTO analysis_paragraphs VALUES('formula',1,?1,2,1,1,?2)",
            params![VERSION, formula.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO analysis_page_index VALUES(1,?1,1,'formula')",
            [VERSION],
        )
        .unwrap();
        let first = packet(&db, 1, 1).unwrap();
        let second = packet(&db, 1, 2).unwrap();
        assert_eq!(
            first["paragraphs"][0]["sentences"][0]["translation"],
            "第一条缓存。"
        );
        assert_eq!(
            first["paragraphs"][0]["sentences"][0]["box"],
            json!([1, 2, 3, 4])
        );
        assert_eq!(second["paragraphs"].as_array().unwrap().len(), 1);
        assert_eq!(first["paragraphs"][1]["preserved"], "E = mc²");
        assert_eq!(
            second["paragraphs"][0]["sentences"][0]["translation"],
            "第二条缓存。"
        );
        assert_eq!(adjacent(&db, 1, "a", true).unwrap().as_deref(), Some("b"));
        assert_eq!(adjacent(&db, 1, "b", false).unwrap().as_deref(), Some("a"));
        db.execute(
            "UPDATE translation_sources SET source_hash='invalid' WHERE id='a'",
            [],
        )
        .unwrap();
        let broken = packet(&db, 1, 1).unwrap();
        assert!(broken["paragraphs"][0]["sentences"][0]["translation"].is_null());
        assert_eq!(broken["paragraphs"][0]["sentences"][0]["text"], "Same 😀.");
    }
}
