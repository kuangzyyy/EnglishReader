mod morphology;
mod speech;

use crate::error::{AppError, CommandError};
pub(crate) use morphology::normalize;
use rusqlite::{Connection, OpenFlags, params};
use serde::Serialize;
use std::{collections::HashSet, path::PathBuf, sync::Mutex, time::Instant};
use tauri::{AppHandle, Manager, ipc::Response};

pub struct Dictionary {
    root: PathBuf,
    connection: Mutex<Option<Connection>>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Match {
    Exact,
    Attested,
    Irregular,
    Rule,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    normalized: String,
    entries: Vec<Entry>,
    suggestions: Vec<String>,
    open_ms: Option<f64>,
    query_ms: f64,
    favorite_choices: Vec<FavoriteChoice>,
}

#[derive(Serialize)]
pub(crate) struct FavoriteChoice {
    key: String,
    display: String,
}

#[derive(Serialize)]
struct Entry {
    headword: String,
    matched: Match,
    senses: Vec<Sense>,
    pronunciations: Vec<Pronunciation>,
    forms: Vec<Form>,
    collocations: Vec<String>,
}

#[derive(Serialize)]
struct Sense {
    pos: String,
    gloss: String,
    language: String,
    labels: String,
    source: String,
    english: String,
}

#[derive(Serialize)]
struct Pronunciation {
    accent: String,
    ipa: String,
    source: String,
}

#[derive(Serialize)]
struct Form {
    spelling: String,
    tags: String,
}

impl Dictionary {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            connection: Mutex::new(None),
        }
    }

    pub(crate) fn path(&self) -> PathBuf {
        self.root.join("dictionary.sqlite3")
    }

    pub fn find(&self, text: &str) -> Result<Lookup, AppError> {
        let normalized = morphology::normalize(text).ok_or(AppError::InvalidWord)?;
        let mut slot = self.connection.lock().map_err(|_| AppError::Internal)?;
        let mut open_ms = None;
        if slot.is_none() {
            let began = Instant::now();
            let db = Connection::open_with_flags(
                self.root.join("dictionary.sqlite3"),
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(dictionary_error)?;
            let version: u32 = db
                .pragma_query_value(None, "user_version", |row| row.get(0))
                .map_err(dictionary_error)?;
            if version != 2 {
                return Err(AppError::Dictionary(format!(
                    "unsupported resource version {version}"
                )));
            }
            *slot = Some(db);
            open_ms = Some(millis(began));
        }
        let db = slot.as_ref().ok_or(AppError::Internal)?;
        let began = Instant::now();
        let (entries, suggestions) =
            search(db, &normalized, text.trim()).map_err(dictionary_error)?;
        let favorite_choices = favorite_choices(&normalized, text.trim(), &entries);
        Ok(Lookup {
            normalized,
            entries,
            suggestions,
            open_ms,
            query_ms: millis(began),
            favorite_choices,
        })
    }
}

fn favorite_choices(key: &str, original: &str, entries: &[Entry]) -> Vec<FavoriteChoice> {
    let irregular = morphology::irregular(key);
    let mut candidates: Vec<_> = entries
        .iter()
        .filter(|entry| {
            normalize(&entry.headword).is_some_and(|lemma| irregular.contains(&lemma.as_str()))
        })
        .collect();
    if candidates.is_empty() {
        let derived: Vec<_> = entries
            .iter()
            .filter(|entry| !matches!(entry.matched, Match::Exact))
            .collect();
        // WordNet and its bilingual pairs distinguish current lemmas from historical forms.
        candidates = derived
            .iter()
            .copied()
            .filter(|entry| {
                entry
                    .senses
                    .iter()
                    .any(|sense| matches!(sense.source.as_str(), "cow" | "wordnet"))
            })
            .collect();
        if candidates.is_empty() {
            candidates.extend(
                derived
                    .into_iter()
                    .filter(|entry| matches!(entry.matched, Match::Attested | Match::Irregular)),
            );
        }
    }
    if candidates.is_empty() {
        candidates.extend(
            entries
                .iter()
                .filter(|entry| matches!(entry.matched, Match::Exact)),
        );
    }
    if candidates.is_empty() {
        candidates.extend(entries);
    }
    let mut seen = HashSet::new();
    let mut choices: Vec<_> = candidates
        .into_iter()
        .filter_map(|entry| {
            let key = normalize(&entry.headword)?;
            seen.insert(key.clone()).then(|| FavoriteChoice {
                key,
                display: entry.headword.clone(),
            })
        })
        .collect();
    if choices.is_empty() {
        choices.push(FavoriteChoice {
            key: key.to_owned(),
            display: original.split_whitespace().collect::<Vec<_>>().join(" "),
        });
    }
    choices
}

fn dictionary_error(error: rusqlite::Error) -> AppError {
    AppError::Dictionary(error.to_string())
}

fn millis(began: Instant) -> f64 {
    began.elapsed().as_secs_f64() * 1000.0
}

fn search(
    db: &Connection,
    key: &str,
    original: &str,
) -> rusqlite::Result<(Vec<Entry>, Vec<String>)> {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |candidate: &str, matched: Match, positions: &[&str]| -> rusqlite::Result<bool> {
        if seen.contains(candidate) {
            return Ok(false);
        }
        let mut query = db.prepare_cached(
            "SELECT id,headword FROM entries WHERE key=?1 ORDER BY (headword<>?2),(headword<>key),headword",
        )?;
        let words = query.query_map(params![candidate, original], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        let before = entries.len();
        for word in words {
            let (id, headword) = word?;
            let item = entry(db, id, candidate, headword, matched)?;
            if positions.is_empty()
                || item
                    .senses
                    .iter()
                    .any(|sense| positions.contains(&sense.pos.as_str()))
            {
                entries.push(item);
            }
        }
        let found = before != entries.len();
        if found {
            seen.insert(candidate.to_owned());
        }
        Ok(found)
    };
    add(key, Match::Exact, &[])?;
    let mut query = db.prepare_cached(
        "SELECT DISTINCT lemma FROM forms WHERE form=?1 AND lemma<>?1 ORDER BY lemma",
    )?;
    let lemmas = query.query_map([key], |row| row.get::<_, String>(0))?;
    for candidate in lemmas {
        add(&candidate?, Match::Attested, &[])?;
    }
    for candidate in morphology::irregular(key) {
        add(candidate, Match::Irregular, &[])?;
    }
    if key.contains('-') {
        add(&key.replace('-', " "), Match::Attested, &[])?;
    }
    // An attested historical spelling can coexist with a productive modern form.
    for candidate in morphology::fallback(key) {
        add(&candidate.lemma, Match::Rule, candidate.positions)?;
    }
    let suggestions = if entries.is_empty() && key.len() >= 3 {
        let mut query = db.prepare_cached(
            "SELECT min(headword) FROM entries WHERE key>=?1 AND key<?2 GROUP BY key ORDER BY key LIMIT 8",
        )?;
        query
            .query_map(params![key, format!("{key}\u{10ffff}")], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?
    } else {
        Vec::new()
    };
    Ok((entries, suggestions))
}

fn entry(
    db: &Connection,
    id: i64,
    key: &str,
    headword: String,
    matched: Match,
) -> rusqlite::Result<Entry> {
    let mut query = db.prepare_cached(
        "SELECT pos,gloss,language,labels,source,english FROM senses WHERE entry_id=?1 ORDER BY ordinal",
    )?;
    let senses = query
        .query_map([id], |row| {
            Ok(Sense {
                pos: row.get(0)?,
                gloss: row.get(1)?,
                language: row.get(2)?,
                labels: row.get(3)?,
                source: row.get(4)?,
                english: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut query = db.prepare_cached(
        "SELECT accent,ipa,source FROM pronunciations WHERE entry_id=?1 ORDER BY accent,ordinal",
    )?;
    let pronunciations = query
        .query_map([id], |row| {
            Ok(Pronunciation {
                accent: row.get(0)?,
                ipa: row.get(1)?,
                source: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut query = db.prepare_cached(
        "SELECT spelling,tags FROM forms WHERE lemma=?1 AND form<>?1 ORDER BY form,tags",
    )?;
    let forms = query
        .query_map([key], |row| {
            Ok(Form {
                spelling: row.get(0)?,
                tags: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut query =
        db.prepare_cached("SELECT phrase FROM collocations WHERE entry_id=?1 ORDER BY ordinal")?;
    let collocations = query
        .query_map([id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Entry {
        headword,
        matched,
        senses,
        pronunciations,
        forms,
        collocations,
    })
}

#[tauri::command]
pub async fn lookup_word(app: AppHandle, text: String) -> Result<Lookup, CommandError> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Dictionary>().find(&text))
        .await
        .map_err(|_| AppError::Internal)?
        .map_err(Into::into)
}

#[tauri::command]
pub async fn pronounce_word(
    app: AppHandle,
    voice: speech::Voice,
    word: String,
) -> Result<Response, CommandError> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        speech::synthesize(&app.state::<Dictionary>().root.join("speech"), &word, voice)
    })
    .await
    .map_err(|_| AppError::Internal)??;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn word_double_click_ms() -> u32 {
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn GetDoubleClickTime() -> u32;
        }
        // The Win32 function takes no pointers and returns the current user preference.
        unsafe { GetDoubleClickTime() }
    }
    #[cfg(not(windows))]
    {
        500
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::collections::BTreeMap;

    #[derive(Deserialize)]
    struct Truth {
        common: Vec<String>,
        academic: Vec<String>,
        morphology: BTreeMap<String, Vec<String>>,
        meanings: BTreeMap<String, String>,
    }

    fn resource_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../resources/runtime")
    }

    #[test]
    fn favorites_prefer_attested_lemmas_and_offer_independent_headwords() {
        let dictionary = Dictionary::new(resource_root());
        for (term, preferred) in [
            ("running", "run"),
            ("studies", "study"),
            ("children", "child"),
            ("went", "go"),
        ] {
            let lookup = dictionary.find(term).unwrap();
            let keys: Vec<_> = lookup
                .favorite_choices
                .iter()
                .map(|word| word.key.as_str())
                .collect();
            assert_eq!(keys, [preferred]);
        }
        for (term, expected) in [("leaves", ["leaf", "leave"]), ("saw", ["saw", "see"])] {
            let lookup = dictionary.find(term).unwrap();
            let mut keys: Vec<_> = lookup
                .favorite_choices
                .iter()
                .map(|word| word.key.as_str())
                .collect();
            keys.sort_unstable();
            assert_eq!(keys, expected);
        }
        let missing = dictionary.find("Zoxerquv").unwrap();
        assert_eq!(missing.favorite_choices[0].key, "zoxerquv");
        assert_eq!(missing.favorite_choices[0].display, "Zoxerquv");
    }

    #[test]
    fn resolves_morphology_against_the_packaged_dictionary() {
        let truth: Truth = serde_json::from_str(include_str!(
            "../../../tests/fixtures/dictionary-samples.json"
        ))
        .unwrap();
        let dictionary = Dictionary::new(resource_root());
        assert!(truth.common.len() >= 100 && truth.academic.len() >= 100);
        assert!(truth.morphology.len() >= 50);
        for word in truth.common.iter().chain(truth.academic.iter()) {
            assert!(!dictionary.find(word).unwrap().entries.is_empty(), "{word}");
        }
        for (word, lemmas) in truth.morphology {
            let result = dictionary.find(&word).unwrap();
            let headwords: Vec<_> = result
                .entries
                .iter()
                .map(|entry| entry.headword.as_str())
                .collect();
            for lemma in lemmas {
                assert!(
                    headwords.contains(&lemma.as_str()),
                    "{word} → {lemma}, got {headwords:?}"
                );
            }
        }
        for (word, fragment) in truth.meanings {
            let row = dictionary.find(&word).unwrap();
            assert!(
                row.entries
                    .iter()
                    .flat_map(|entry| &entry.senses)
                    .any(|sense| sense.language == "zh" && sense.gloss.contains(&fragment)),
                "{word} → {fragment}"
            );
        }
        let bank = dictionary.find("bank").unwrap();
        assert!(
            bank.entries[0]
                .senses
                .iter()
                .any(|sense| sense.pos == "noun")
        );
        assert!(
            bank.entries[0]
                .senses
                .iter()
                .any(|sense| sense.pos == "verb")
        );
        assert!(bank.entries[0].senses.len() > 2);
        assert!(
            dictionary
                .find("state-of-the-art")
                .unwrap()
                .entries
                .iter()
                .any(|entry| {
                    entry.headword == "state-of-the-art" || entry.headword == "state of the art"
                })
        );
        assert!(
            dictionary
                .find("zzzunattestedqlmnop")
                .unwrap()
                .entries
                .is_empty()
        );
        assert!(matches!(
            dictionary.find("x' OR 1=1--"),
            Err(AppError::InvalidWord)
        ));
        let found = dictionary.find("quantum").unwrap();
        assert!(found.open_ms.is_none());
        assert!(
            found.entries[0]
                .pronunciations
                .iter()
                .any(|ipa| ipa.accent == "gb")
        );
        assert!(
            found.entries[0]
                .pronunciations
                .iter()
                .any(|ipa| ipa.accent == "us")
        );
        assert!(
            dictionary
                .connection
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .execute("DELETE FROM entries", [])
                .is_err()
        );
    }

    #[test]
    fn the_two_speech_resources_generate_distinct_pcm_and_fail_when_missing() {
        let speech_root = resource_root().join("speech");
        let gb = speech::synthesize(&speech_root, "water", speech::Voice::Gb).unwrap();
        let us = speech::synthesize(&speech_root, "water", speech::Voice::Us).unwrap();
        assert_ne!(gb, us);
        for wave in [gb, us] {
            assert_eq!(
                u32::from_le_bytes(wave[40..44].try_into().unwrap()) as usize,
                wave.len() - 44
            );
            assert!(wave[44..].iter().any(|value| *value != 0));
        }
        let missing = tempfile::tempdir().unwrap();
        assert!(matches!(
            speech::synthesize(missing.path(), "water", speech::Voice::Gb),
            Err(AppError::Pronunciation(_))
        ));
    }
}
