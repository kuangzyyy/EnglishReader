use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::{dictionary::normalize, error::AppError};

pub const PAGE: u32 = 24;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Order {
    WordAsc,
    WordDesc,
    Oldest,
    #[default]
    Newest,
}

impl Order {
    fn sql(self) -> &'static str {
        match self {
            Self::WordAsc => "v.query_key ASC",
            Self::WordDesc => "v.query_key DESC",
            Self::Oldest => "v.saved_at ASC,v.id ASC",
            Self::Newest => "v.saved_at DESC,v.id DESC",
        }
    }
}

#[derive(Default, Deserialize)]
pub struct Filter {
    pub search: String,
    pub order: Order,
    pub ids: Option<Vec<i64>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Meaning {
    pub pos: String,
    pub gloss: String,
    pub source: String,
    pub reference: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    pub id: i64,
    pub key: String,
    pub display: String,
    pub saved_at: i64,
    pub saved_label: String,
    pub meanings: Vec<Meaning>,
    pub positions: Vec<String>,
    pub gb: Vec<String>,
    pub us: Vec<String>,
    pub forms: Vec<String>,
}

#[derive(Serialize)]
pub struct Page {
    pub total: u32,
    pub matched: u32,
    pub words: Vec<Word>,
}

pub fn attach(db: &Connection, path: &Path) -> Result<(), AppError> {
    if db
        .query_row(
            "SELECT 1 FROM pragma_database_list WHERE name='vocabulary_dictionary'",
            [],
            |_| Ok(()),
        )
        .optional()?
        .is_none()
    {
        let mut location = Url::from_file_path(path)
            .map_err(|_| AppError::Dictionary("invalid resource path".into()))?;
        location.set_query(Some("mode=ro"));
        db.execute(
            "ATTACH DATABASE ?1 AS vocabulary_dictionary",
            [location.as_str()],
        )
        .map_err(|err| AppError::Dictionary(err.to_string()))?;
        let version: u32 =
            db.query_row("PRAGMA vocabulary_dictionary.user_version", [], |row| {
                row.get(0)
            })?;
        if version != 2 {
            db.execute_batch("DETACH DATABASE vocabulary_dictionary")?;
            return Err(AppError::Dictionary(format!(
                "unsupported resource version {version}"
            )));
        }
    }
    Ok(())
}

pub fn status(db: &Connection, keys: Vec<String>) -> Result<Vec<String>, AppError> {
    if keys.len() > 128 || keys.iter().any(|key| normalize(key).as_ref() != Some(key)) {
        return Err(AppError::InvalidWord);
    }
    let json = serde_json::to_string(&keys).map_err(|_| AppError::Internal)?;
    let mut query = db.prepare_cached(
        "SELECT query_key FROM word_favorites WHERE query_key IN (SELECT value FROM json_each(?1))",
    )?;
    Ok(query
        .query_map([json], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

pub fn set(db: &Connection, key: &str, display: &str, saved: bool) -> Result<(), AppError> {
    if normalize(key).as_deref() != Some(key) || normalize(display).as_deref() != Some(key) {
        return Err(AppError::InvalidWord);
    }
    if saved {
        db.execute("INSERT INTO word_favorites(query_key,display) VALUES(?1,?2) ON CONFLICT(query_key) DO NOTHING",
            params![key,display.trim()])?;
    } else {
        db.execute("DELETE FROM word_favorites WHERE query_key=?1", [key])?;
    }
    Ok(())
}

pub fn delete(db: &Connection, ids: Vec<i64>) -> Result<(), AppError> {
    let ids = serde_json::to_string(&ids).map_err(|_| AppError::Internal)?;
    db.execute(
        "DELETE FROM word_favorites WHERE id IN (SELECT value FROM json_each(?1))",
        [ids],
    )?;
    Ok(())
}

const ENTRY: &str = "SELECT e.id FROM vocabulary_dictionary.entries e
  WHERE e.key=v.query_key ORDER BY (e.headword<>v.display), (e.headword<>e.key), e.headword LIMIT 1";

fn scope(filter: &Filter) -> Result<(String, String, Option<String>), AppError> {
    if filter.search.len() > 640 {
        return Err(AppError::InvalidWord);
    }
    let sql = format!("FROM word_favorites v
      WHERE (?2 IS NULL OR v.id IN (SELECT value FROM json_each(?2)))
      AND (?1='' OR instr(v.query_key, ?1)>0 OR instr(lower(v.display), ?1)>0 OR EXISTS(
        SELECT 1 FROM vocabulary_dictionary.senses s WHERE s.entry_id=({ENTRY}) AND s.language='zh' AND instr(s.gloss, ?1)>0
      ))");
    let ids = filter
        .ids
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| AppError::Internal)?;
    Ok((sql, filter.search.trim().to_lowercase(), ids))
}

pub fn ids(db: &Connection, filter: &Filter) -> Result<Vec<i64>, AppError> {
    let (scope, search, ids) = scope(filter)?;
    let mut query = db.prepare(&format!("SELECT v.id {scope}"))?;
    Ok(query
        .query_map(params![search, ids], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

pub fn page(db: &Connection, filter: &Filter, page: u32) -> Result<Page, AppError> {
    let total = db.query_row("SELECT count(*) FROM word_favorites", [], |row| row.get(0))?;
    let (scope, search, ids) = scope(filter)?;
    let matched: u32 = db.query_row(
        &format!("SELECT count(*) {scope}"),
        params![search, ids],
        |row| row.get(0),
    )?;
    let offset = page.min(matched.saturating_sub(1) / PAGE) * PAGE;
    let words = words(db, filter, i64::from(PAGE), i64::from(offset))?;
    Ok(Page {
        total,
        matched,
        words,
    })
}

pub fn words(
    db: &Connection,
    filter: &Filter,
    limit: i64,
    offset: i64,
) -> Result<Vec<Word>, AppError> {
    let (scope, search, ids) = scope(filter)?;
    let mut query = db.prepare(&format!("SELECT v.id,v.query_key,v.display,v.saved_at,({ENTRY}),datetime(v.saved_at,'unixepoch','localtime')
      {scope} ORDER BY {} LIMIT ?3 OFFSET ?4", filter.order.sql()))?;
    let mut definitions = db.prepare_cached(
        "SELECT pos,gloss,source,reference FROM vocabulary_dictionary.senses
      WHERE entry_id=?1 AND language='zh' ORDER BY ordinal",
    )?;
    let mut positions = db.prepare_cached(
        "SELECT DISTINCT pos FROM vocabulary_dictionary.senses WHERE entry_id=?1 ORDER BY pos",
    )?;
    let mut sounds = db.prepare_cached(
        "SELECT accent,ipa,source FROM vocabulary_dictionary.pronunciations
      WHERE entry_id=?1 AND accent IN ('gb','us') ORDER BY accent,ordinal",
    )?;
    let mut forms = db.prepare_cached(
        "SELECT DISTINCT spelling FROM vocabulary_dictionary.forms
      WHERE lemma=?1 AND form<>?1 ORDER BY spelling",
    )?;
    let mut rows = query.query(params![search, ids, limit, offset])?;
    let mut words = Vec::new();
    while let Some(row) = rows.next()? {
        let mut word = Word {
            id: row.get(0)?,
            key: row.get(1)?,
            display: row.get(2)?,
            saved_at: row.get(3)?,
            saved_label: row.get(5)?,
            meanings: Vec::new(),
            positions: Vec::new(),
            gb: Vec::new(),
            us: Vec::new(),
            forms: Vec::new(),
        };
        if let Some(lemma) = row.get::<_, Option<i64>>(4)? {
            word.meanings = definitions
                .query_map([lemma], |row| {
                    Ok(Meaning {
                        pos: row.get(0)?,
                        gloss: row.get(1)?,
                        source: row.get(2)?,
                        reference: row.get(3)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            word.positions = positions
                .query_map([lemma], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let mut pronunciations = sounds.query([lemma])?;
            while let Some(sound) = pronunciations.next()? {
                let accent: String = sound.get(0)?;
                let ipa: String = sound.get(1)?;
                let source: String = sound.get(2)?;
                let label = match source.as_str() {
                    "cmudict" => "（CMUdict 转写）",
                    "espeak" => "（算法生成）",
                    _ => "",
                };
                let ipa = ipa + label;
                if accent == "gb" {
                    word.gb.push(ipa);
                } else {
                    word.us.push(ipa);
                }
            }
            word.forms = forms
                .query_map([&word.key], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
        }
        words.push(word);
    }
    Ok(words)
}
