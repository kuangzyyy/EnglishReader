use super::config::{Profile, hash};
use crate::{error::AppError, storage::analysis::VERSION};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Material {
    pub text: String,
    pub context: String,
    pub before: String,
    pub after: String,
    pub section: String,
    pub offset: Option<usize>,
    pub chapter: String,
}
pub struct Target {
    pub key: String,
    pub kind: &'static str,
    pub hash: String,
    pub parts: Vec<Material>,
    pub preserved: Option<String>,
}
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    pub pages: u32,
    pub characters: u64,
    pub sentences: usize,
    pub words: usize,
    pub scan_pages: Vec<u32>,
    pub graphic_pages: Vec<u32>,
    pub formulae: usize,
    #[serde(default)]
    pub preserved_credits: usize,
    pub unreadable: usize,
}
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Estimate {
    pub input: u64,
    pub output: u64,
    pub batches: u64,
    pub cost: Option<f64>,
}
pub struct Plan {
    pub title: String,
    pub fingerprint: String,
    pub scope: Scope,
    pub targets: Vec<Target>,
}
fn english(value: &str) -> bool {
    value.chars().any(|c| {
        c.is_ascii_alphabetic() || ('\u{00c0}'..='\u{024f}').contains(&c) && c.is_alphabetic()
    })
}

fn is_author_list(text: &str) -> bool {
    let Some((earlier, last)) = text.rsplit_once(" and ") else {
        return false;
    };
    let earlier = earlier.trim_end().trim_end_matches(',');
    earlier.contains(',')
        && earlier.split(',').chain([last]).all(|name| {
            let words: Vec<_> = name.split_whitespace().collect();
            (2..=4).contains(&words.len())
                && words.iter().all(|word| {
                    word.starts_with(char::is_uppercase)
                        && word.chars().any(char::is_lowercase)
                        && word
                            .chars()
                            .all(|ch| ch.is_alphabetic() || "-'’".contains(ch))
                })
        })
}
fn head(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}
fn tail(value: &str, max: usize) -> String {
    let mut chars: Vec<_> = value.chars().rev().take(max).collect();
    chars.reverse();
    chars.into_iter().collect()
}
fn segment(mut text: &str, max: usize) -> Vec<String> {
    let mut parts = Vec::new();
    while let Some((boundary, _)) = text.char_indices().nth(max) {
        let split = text[..boundary]
            .rfind(char::is_whitespace)
            .filter(|n| *n > boundary / 2)
            .unwrap_or(boundary);
        parts.push(text[..split].trim().to_owned());
        text = text[split..].trim_start();
    }
    if !text.trim().is_empty() {
        parts.push(text.trim().to_owned());
    }
    parts
}
fn utf16(slice: &[u16], from: usize, to: usize) -> Result<String, AppError> {
    slice
        .get(from..to)
        .and_then(|s| String::from_utf16(s).ok())
        .ok_or(AppError::Ai("ai_index"))
}

fn word_hash(sentence: &str, offset: usize, text: &str, word: &str) -> String {
    hash(&format!("{sentence}\n{offset}\n{text}\n{word}"))
}

pub fn current_hash(
    db: &Connection,
    doc: i64,
    target: &str,
    kind: &str,
) -> Result<Option<String>, AppError> {
    let row = db.query_row(
        "SELECT s.id,s.offset_from,s.offset_to,json_extract(p.data,'$.text'),NULL,NULL
         FROM analysis_sentences s JOIN analysis_paragraphs p ON p.id=s.paragraph_id
         WHERE p.document_id=?1 AND p.parser_version=?2 AND ?4='sentence' AND s.id=?3
         UNION ALL SELECT s.id,s.offset_from,s.offset_to,json_extract(p.data,'$.text'),w.offset_from,w.offset_to
         FROM analysis_words w JOIN analysis_sentences s ON s.id=w.sentence_id
         JOIN analysis_paragraphs p ON p.id=s.paragraph_id
         WHERE p.document_id=?1 AND p.parser_version=?2 AND ?4='word' AND w.id=?3",
        params![doc, VERSION, target, kind],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?, row.get::<_, u32>(2)?, row.get::<_, String>(3)?,
            row.get::<_, Option<u32>>(4)?, row.get::<_, Option<u32>>(5)?)),
    ).optional()?;
    let Some((id, from, to, paragraph, a, b)) = row else {
        return Ok(None);
    };
    let raw: Vec<u16> = paragraph.encode_utf16().collect();
    let text = utf16(&raw, from as usize, to as usize)?;
    let fingerprint = if let (Some(a), Some(b)) = (a, b) {
        // The occurrence fingerprint includes its original position and whole sentence.
        let word = utf16(&raw, a as usize, b as usize)?;
        word_hash(&id, a as usize, &text, &word)
    } else {
        hash(&text)
    };
    Ok(Some(fingerprint))
}
pub fn load(db: &Connection, doc: i64, profile: &Profile) -> Result<Plan, AppError> {
    let (title, fingerprint, pages, characters, indexed, error) = db
        .query_row(
            "SELECT d.title,d.sha256,d.page_count,a.characters,a.indexed,a.error FROM documents d \
         LEFT JOIN analysis_jobs a ON a.document_id=d.id AND a.parser_version=?2 WHERE d.id=?1",
            params![doc, VERSION],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, u32>(2)?,
                    r.get::<_, Option<u32>>(3)?,
                    r.get::<_, Option<u32>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()?
        .ok_or(AppError::MissingDocument)?;
    if indexed != Some(pages) || error.is_some() {
        return Err(AppError::Ai("ai_index"));
    }
    let mut scope = Scope {
        pages,
        characters: u64::from(characters.unwrap_or(0)),
        ..Default::default()
    };
    if scope.characters == 0 {
        return Err(AppError::Ai("ai_scan"));
    }
    let mut q = db.prepare("SELECT page,json_extract(raw,'$.notes'),EXISTS(SELECT 1 FROM json_each(raw,'$.items') i WHERE length(trim(json_extract(i.value,'$.text')))>0) FROM analysis_pages WHERE document_id=?1 AND parser_version=?2 ORDER BY page")?;
    for row in q.query_map(params![doc, VERSION], |r| {
        Ok((
            r.get::<_, u32>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, bool>(2)?,
        ))
    })? {
        let (page, notes, has_text) = row?;
        if !has_text {
            scope.scan_pages.push(page);
        }
        if notes.contains("\"page-images\"") {
            scope.graphic_pages.push(page);
        }
    }
    let mut q = db.prepare("SELECT id,json_extract(data,'$.kind'),json_extract(data,'$.text'),page_from FROM analysis_paragraphs WHERE document_id=?1 AND parser_version=?2 ORDER BY ordinal")?;
    let mut sentences = db.prepare("SELECT id,offset_from,offset_to FROM analysis_sentences WHERE paragraph_id=?1 ORDER BY ordinal")?;
    let mut words = db.prepare("SELECT id,offset_from,offset_to FROM analysis_words WHERE sentence_id=?1 ORDER BY offset_from,id")?;
    let mut targets = Vec::new();
    let mut chapter = String::new();
    let mut front_matter = true;
    let cap = (profile.output_tokens.saturating_sub(100) as usize * 2).clamp(120, 480);
    for row in q.query_map(params![doc, VERSION], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, u32>(3)?,
        ))
    })? {
        let (paragraph, kind, text, page) = row?;
        front_matter &= page == 1
            && kind != "abstract"
            && !matches!(
                text.trim().to_ascii_lowercase().as_str(),
                "abstract" | "introduction" | "1 introduction"
            );
        if kind == "heading" || kind == "title" {
            chapter = head(&text, 100);
        }
        if kind == "formula"
            && text
                .split_whitespace()
                .filter(|s| s.len() >= 3 && s.bytes().all(|b| b.is_ascii_alphabetic()))
                .count()
                < 2
        {
            scope.formulae += 1;
            continue;
        }
        let data: Vec<u16> = text.encode_utf16().collect();
        let ranges: Vec<_> = sentences
            .query_map([paragraph], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u32>(1)? as usize,
                    r.get::<_, u32>(2)? as usize,
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        for (index, (id, from, to)) in ranges.iter().enumerate() {
            let value = utf16(&data, *from, *to)?;
            if value.contains('\u{fffd}') {
                scope.unreadable += 1;
            }
            if !english(&value) {
                continue;
            }
            let previous = index
                .checked_sub(1)
                .and_then(|n| ranges.get(n))
                .map(|(_, a, b)| utf16(&data, *a, *b))
                .transpose()?
                .unwrap_or_default();
            let following = ranges
                .get(index + 1)
                .map(|(_, a, b)| utf16(&data, *a, *b))
                .transpose()?
                .unwrap_or_default();
            let material = Material {
                text: String::new(),
                context: String::new(),
                before: tail(&previous, 120),
                after: head(&following, 120),
                section: kind.clone(),
                offset: None,
                chapter: chapter.clone(),
            };
            let preserved =
                (front_matter && is_author_list(&value)).then(|| format!("作者：{value}"));
            if preserved.is_some() {
                scope.preserved_credits += 1;
            }
            let fragments = if preserved.is_some() {
                vec![value.clone()]
            } else {
                segment(&value, cap)
            };
            let parts = fragments
                .iter()
                .enumerate()
                .map(|(n, fragment)| {
                    let mut part = material.clone();
                    part.text = fragment.clone();
                    if n > 0 {
                        part.before = tail(&fragments[n - 1], 120);
                    }
                    if let Some(next) = fragments.get(n + 1) {
                        part.after = head(next, 120);
                    }
                    part
                })
                .collect();
            targets.push(Target {
                key: id.clone(),
                kind: "sentence",
                hash: hash(&value),
                parts,
                preserved,
            });
            scope.sentences += 1;
            for word in words.query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u32>(1)? as usize,
                    r.get::<_, u32>(2)? as usize,
                ))
            })? {
                let (key, a, b) = word?;
                let spelling = utf16(&data, a, b)?;
                if !english(&spelling) {
                    continue;
                }
                let window = a.saturating_sub(180).max(*from);
                let end = b.saturating_add(180).min(*to);
                let mut part = material.clone();
                part.offset = a.checked_sub(window);
                part.context = String::from_utf16_lossy(
                    data.get(window..end).ok_or(AppError::Ai("ai_index"))?,
                );
                part.text = spelling;
                targets.push(Target {
                    key,
                    kind: "word",
                    hash: word_hash(id, a, &value, &part.text),
                    parts: vec![part],
                    preserved: None,
                });
                scope.words += 1;
            }
        }
    }
    if targets.is_empty() {
        return Err(AppError::Ai("ai_scan"));
    }
    Ok(Plan {
        title,
        fingerprint,
        scope,
        targets,
    })
}
pub fn input_tokens(text: &str) -> u64 {
    let (ascii, other) = text.chars().fold((0_u64, 0_u64), |(a, u), c| {
        if c.is_ascii() { (a + 1, u) } else { (a, u + 1) }
    });
    ascii.div_ceil(2) + other * 2 + 48
}
pub fn output_tokens(material: &Material, kind: &str) -> u64 {
    if kind == "word" {
        40
    } else {
        material.text.chars().count() as u64 / 2 + 28
    }
}
pub fn payload(tag: &str, doc: i64, title: &str, rows: &[(&str, &Material)]) -> String {
    let mut contexts = Vec::new();
    let mut seen = HashMap::new();
    let items: Vec<_> = rows
        .iter()
        .enumerate()
        .map(|(n, (kind, item))| {
            let key = (
                &item.context,
                &item.before,
                &item.after,
                &item.chapter,
                &item.section,
            );
            let context = *seen.entry(key).or_insert_with(|| {
                let index = contexts.len();
                contexts.push(json!({"text":item.context,"before":item.before,
                "after":item.after,"chapter":item.chapter,"section":item.section}));
                index
            });
            json!({"id":n+1,"kind":if *kind=="word" {"w"} else {"s"},
            "text":item.text,"positionUtf16":item.offset,"context":context})
        })
        .collect();
    json!({"batch":tag,"document":doc,"title":head(title, 120),"context":contexts,"targets":items})
        .to_string()
}
pub fn estimate(profile: &Profile, doc: i64, plan: &Plan) -> Estimate {
    let mut output = Estimate::default();
    let mut rows = Vec::new();
    let mut expected = 0;
    let overhead = input_tokens(super::client::PROMPT);
    let flush = |output: &mut Estimate, rows: &[(&str, &Material)], expected: u64| {
        if rows.is_empty() {
            return;
        }
        output.input += overhead + input_tokens(&payload("b1000000", doc, &plan.title, rows));
        output.output += expected + 32;
        output.batches += 1;
    };
    for item in &plan.targets {
        if item.preserved.is_some() {
            continue;
        }
        for part in &item.parts {
            let cost = output_tokens(part, item.kind);
            rows.push((item.kind, part));
            let total = overhead + input_tokens(&payload("b1000000", doc, &plan.title, &rows));
            if rows.len() > 1
                && (rows.len() > 36
                    || expected + cost + 32 > u64::from(profile.output_tokens)
                    || total + expected + cost + 32 > u64::from(profile.context_tokens))
            {
                rows.pop();
                flush(&mut output, &rows, expected);
                rows.clear();
                expected = 0;
                rows.push((item.kind, part));
            }
            expected += cost;
        }
    }
    flush(&mut output, &rows, expected);
    output.cost = profile.cost(output.input, output.output);
    output
}
pub fn split(material: &Material) -> Option<(Material, Material)> {
    if material.text.chars().count() < 24 {
        return None;
    }
    let pieces = segment(&material.text, material.text.chars().count().div_ceil(2));
    if pieces.len() < 2 {
        return None;
    }
    let mut first = material.clone();
    let mut second = material.clone();
    first.text = pieces[0].clone();
    second.text = pieces[1..].join(" ");
    first.after = head(&second.text, 120);
    second.before = tail(&first.text, 120);
    Some((first, second))
}
pub fn validate(content: &str, tag: &str, kinds: &[&str]) -> (BTreeMap<usize, String>, bool) {
    let original = content.trim();
    let text = if let Some(rest) = original.strip_prefix("```") {
        let Some((language, lines)) = rest.split_once('\n') else {
            return (BTreeMap::new(), false);
        };
        if !matches!(language.trim(), "" | "json" | "JSON") {
            return (BTreeMap::new(), false);
        }
        let Some(lines) = lines.trim_end().strip_suffix("```") else {
            return (BTreeMap::new(), false);
        };
        lines.trim()
    } else {
        original
    };
    let Ok(object) = serde_json::from_str::<Value>(text) else {
        return (BTreeMap::new(), false);
    };
    if object["batch"].as_str() != Some(tag) {
        return (BTreeMap::new(), false);
    }
    let Some(items) = object["items"].as_array() else {
        return (BTreeMap::new(), false);
    };
    let mut good = BTreeMap::new();
    let mut seen = HashSet::new();
    let mut flawless = object.as_object().is_some_and(|object| object.len() == 2);
    for entry in items {
        let Some(row) = entry.as_array().filter(|row| row.len() == 3) else {
            flawless = false;
            continue;
        };
        let Some(id) = row[0]
            .as_u64()
            .and_then(|id| usize::try_from(id).ok())
            .filter(|&id| id > 0 && id <= kinds.len())
        else {
            flawless = false;
            continue;
        };
        if !seen.insert(id) {
            good.remove(&id);
            flawless = false;
            continue;
        }
        let kind = kinds[id - 1];
        let Some(value) = row[2].as_str().map(str::trim).filter(|s| {
            let limit = if kind == "word" { 450 } else { 12_000 };
            s.len() <= limit && s.chars().any(|ch| ('\u{3400}'..='\u{9fff}').contains(&ch))
        }) else {
            flawless = false;
            continue;
        };
        if row[1] != "ok" && !(kind == "word" && row[1] == "function") {
            flawless = false;
            continue;
        }
        good.insert(id, value.to_owned());
    }
    flawless &= good.len() == kinds.len();
    (good, flawless)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_comma_separated_front_matter_name_lists() {
        assert!(is_author_list(
            "Ada Lovelace, Grace Hopper and Katherine Johnson"
        ));
        assert!(!is_author_list(
            "One useful feature, two limits and one alternative"
        ));
        assert!(!is_author_list(
            "Ada Lovelace and Grace Hopper made discoveries."
        ));
    }

    #[test]
    fn keeps_only_independent_valid_targets_when_the_batch_is_incorrect() {
        let kinds = ["sentence", "word", "word", "sentence", "word", "word"];
        let (good, valid) = validate(
            r#"{"batch":"b1","items":[[3,"function","定冠词"],[2,"ok","第二项"],
           [1,"ok","一句。"],[2,"ok","重复条目"],[4,"function","类型不符"],[5,"ok",17],[777,"ok","未知编号"]]}"#,
            "b1",
            &kinds,
        );
        assert!(!valid);
        assert_eq!(
            good.into_iter().collect::<Vec<_>>(),
            vec![(1, "一句。".to_owned()), (3, "定冠词".to_owned())]
        );
        assert!(
            validate(
                r#"{"batch":"old","items":[[1,"ok","其他请求"]]}"#,
                "b1",
                &["sentence"]
            )
            .0
            .is_empty()
        );
        assert!(
            validate(
                r#"{"batch":"b1","items":[[1,"ok","English only"]]}"#,
                "b1",
                &["sentence"]
            )
            .0
            .is_empty()
        );
        assert!(
            validate(
                "```json\n{\"batch\":\"b1\",\"items\":[[1,\"ok\",\"正文\"]]}\n```",
                "b1",
                &["sentence"]
            )
            .1
        );
    }
}
