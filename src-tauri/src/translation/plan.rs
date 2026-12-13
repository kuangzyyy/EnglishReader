use super::{
    config::{Profile, hash},
    literal,
};
use crate::{error::AppError, storage::analysis::VERSION};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

pub const MAX_TARGETS: usize = 96;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Material {
    pub text: String,
    pub before: String,
    pub after: String,
    pub section: String,
    pub chapter: String,
    #[serde(default)]
    pub paragraph: String,
}
pub struct Target {
    pub key: String,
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
    pub scan_pages: Vec<u32>,
    pub graphic_pages: Vec<u32>,
    pub formulae: usize,
    #[serde(default)]
    pub preserved_credits: usize,
    #[serde(default)]
    pub preserved_data: usize,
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

pub fn sentence_text(db: &Connection, doc: i64, id: &str) -> Result<Option<String>, AppError> {
    let row = db
        .prepare_cached(
            "SELECT s.offset_from,s.offset_to,json_extract(p.data,'$.text')
         FROM analysis_sentences s JOIN analysis_paragraphs p ON p.id=s.paragraph_id
         WHERE p.document_id=?1 AND p.parser_version=?2 AND s.id=?3",
        )?
        .query_row(params![doc, VERSION, id], |row| {
            Ok((
                row.get::<_, u32>(0)?,
                row.get::<_, u32>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .optional()?;
    row.map(|(from, to, paragraph)| {
        utf16(
            &paragraph.encode_utf16().collect::<Vec<_>>(),
            from as usize,
            to as usize,
        )
    })
    .transpose()
}

pub fn load(db: &Connection, doc: i64) -> Result<Plan, AppError> {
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
    let mut targets = Vec::new();
    let mut chapter = String::new();
    let mut front_matter = true;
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
            .query_map([&paragraph], |r| {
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
                text: value.clone(),
                before: tail(&previous, 250),
                after: head(&following, 250),
                section: kind.clone(),
                chapter: chapter.clone(),
                paragraph: paragraph.clone(),
            };
            let mut preserved =
                (front_matter && is_author_list(&value)).then(|| format!("作者：{value}"));
            if preserved.is_some() {
                scope.preserved_credits += 1;
            } else if literal::preserve(&value, &kind) {
                preserved = Some(value.clone());
                scope.preserved_data += 1;
            }
            targets.push(Target {
                key: id.clone(),
                hash: hash(&value),
                parts: vec![material],
                preserved,
            });
            scope.sentences += 1;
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
    ascii.div_ceil(3) + other * 2 + 32
}
pub fn output_tokens(material: &Material) -> u64 {
    material.text.chars().count() as u64 / 2 + 16
}
pub fn payload(tag: &str, title: &str, rows: &[&Material]) -> String {
    let mut groups = Vec::new();
    let mut from = 0;
    let mut chapter = "";
    while let Some(first) = rows.get(from) {
        let until = (from + 1..rows.len())
            .find(|&next| {
                let previous = rows[next - 1];
                let next = rows[next];
                first.paragraph.is_empty()
                    || first.paragraph != next.paragraph
                    || previous.after != head(&next.text, 250)
                    || next.before != tail(&previous.text, 250)
            })
            .unwrap_or(rows.len());
        let targets: Vec<_> = rows[from..until]
            .iter()
            .enumerate()
            .map(|(offset, item)| json!([from + offset + 1, item.text]))
            .collect();
        let mut group = json!({"section":first.section,"targets":targets});
        if chapter != first.chapter {
            chapter = &first.chapter;
            group["chapter"] = json!(chapter);
        }
        if !first.before.is_empty() {
            group["before"] = json!(first.before);
        }
        if !rows[until - 1].after.is_empty() {
            group["after"] = json!(rows[until - 1].after);
        }
        groups.push(group);
        from = until;
    }
    json!({"batch":tag,"title":head(title, 120),"paragraphs":groups}).to_string()
}
pub fn estimate(profile: &Profile, plan: &Plan) -> Estimate {
    let mut output = Estimate::default();
    let mut rows = Vec::new();
    let mut expected = 0;
    let overhead = input_tokens(super::client::PROMPT);
    let flush = |output: &mut Estimate, rows: &[&Material], expected: u64| {
        if rows.is_empty() {
            return;
        }
        output.input += overhead + input_tokens(&payload("b1000000", &plan.title, rows));
        output.output += expected + 32;
        output.batches += 1;
    };
    for item in &plan.targets {
        if item.preserved.is_some() {
            continue;
        }
        for part in &item.parts {
            let cost = output_tokens(part);
            rows.push(part);
            let total = overhead + input_tokens(&payload("b1000000", &plan.title, &rows));
            if rows.len() > 1
                && (rows.len() > MAX_TARGETS
                    || expected + cost + 32 > u64::from(profile.output_tokens)
                    || total + expected + cost + 32 > u64::from(profile.context_tokens))
            {
                rows.pop();
                flush(&mut output, &rows, expected);
                rows.clear();
                expected = 0;
                rows.push(part);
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
    first.after = head(&second.text, 250);
    second.before = tail(&first.text, 250);
    Some((first, second))
}
fn response_text(content: &str) -> Option<&str> {
    let original = content.trim();
    if let Some(rest) = original.strip_prefix("```") {
        let (language, lines) = rest.split_once('\n')?;
        if !matches!(language.trim(), "" | "json" | "JSON") {
            return None;
        }
        Some(lines.trim_end().strip_suffix("```")?.trim())
    } else {
        Some(original)
    }
}

pub fn validate(
    content: &str,
    tag: &str,
    total: usize,
    truncated: bool,
) -> (BTreeMap<usize, String>, bool) {
    let Some(text) = response_text(content) else {
        return (BTreeMap::new(), false);
    };
    let (items, mut flawless) = match serde_json::from_str::<Value>(text) {
        Ok(object) if object["batch"].as_str() == Some(tag) => {
            let flawless = object.as_object().is_some_and(|object| object.len() == 2);
            let Some(items) = object["items"].as_array() else {
                return (BTreeMap::new(), false);
            };
            (items.clone(), flawless)
        }
        Err(_) if truncated => (recover_rows(text, tag).unwrap_or_default(), false),
        _ => return (BTreeMap::new(), false),
    };
    let mut good = BTreeMap::new();
    let mut seen = HashSet::new();
    for entry in &items {
        let Some(row) = entry.as_array().filter(|row| row.len() == 2) else {
            flawless = false;
            continue;
        };
        let Some(id) = row[0]
            .as_u64()
            .and_then(|id| usize::try_from(id).ok())
            .filter(|&id| id > 0 && id <= total)
        else {
            flawless = false;
            continue;
        };
        if !seen.insert(id) {
            good.remove(&id);
            flawless = false;
            continue;
        }
        let Some(value) = row[1].as_str().map(str::trim).filter(|s| answer_text(s)) else {
            flawless = false;
            continue;
        };
        good.insert(id, value.to_owned());
    }
    flawless &= good.len() == total && !truncated;
    (good, flawless)
}

fn answer_text(text: &str) -> bool {
    !text.is_empty() && text.len() <= 12_000 && !text.contains('\0')
}

pub fn validate_single(
    content: &str,
    tag: &str,
    truncated: bool,
) -> (BTreeMap<usize, String>, bool) {
    if truncated {
        return (BTreeMap::new(), false);
    }
    let Some(text) = response_text(content) else {
        return (BTreeMap::new(), false);
    };
    let decoded = serde_json::from_str::<Value>(text);
    let answer = match &decoded {
        Ok(Value::String(value)) => value.trim(),
        Ok(Value::Object(object))
            if object.len()
                == 1 + usize::from(object.get("context").is_some_and(Value::is_object)) =>
        {
            let Some(value) = object
                .get("translation")
                .or_else(|| object.get("source"))
                .and_then(Value::as_str)
            else {
                return (BTreeMap::new(), false);
            };
            value.trim()
        }
        Ok(_) => return validate(text, tag, 1, false),
        Err(_) if text.starts_with(['{', '`']) || content.trim_start().starts_with("```") => {
            return (BTreeMap::new(), false);
        }
        Err(_)
            if text
                .chars()
                .any(|ch| ('\u{3400}'..='\u{9fff}').contains(&ch)) =>
        {
            text
        }
        Err(_) => return (BTreeMap::new(), false),
    };
    if !answer_text(answer) {
        return (BTreeMap::new(), false);
    }
    (BTreeMap::from([(1, answer.to_owned())]), true)
}

pub fn single_payload(title: &str, material: &Material, reference: Option<(&str, &str)>) -> String {
    let mut context = json!({"title":title,"chapter":material.chapter,"section":material.section,
        "before":material.before,"after":material.after});
    if let Some(reference) = reference {
        context["reference"] = json!(reference);
    }
    format!(
        "{{\"source\":{},\"context\":{context}}}",
        json!(material.text)
    )
}

fn recover_rows(text: &str, tag: &str) -> Option<Vec<Value>> {
    fn take<T: serde::de::DeserializeOwned>(text: &str) -> Option<(T, &str)> {
        let mut stream = serde_json::Deserializer::from_str(text).into_iter();
        let value = stream.next()?.ok()?;
        Some((value, text[stream.byte_offset()..].trim_start()))
    }
    let (field, rest) = take::<String>(text.strip_prefix('{')?)?;
    let (actual, rest) = take::<String>(rest.strip_prefix(':')?)?;
    let (items, rest) = take::<String>(rest.strip_prefix(',')?)?;
    if field != "batch" || actual != tag || items != "items" {
        return None;
    }
    let mut rest = rest.strip_prefix(':')?.trim_start().strip_prefix('[')?;
    let mut rows = Vec::new();
    while let Some((value, next)) = take::<Value>(rest) {
        rows.push(value);
        let Some(after_comma) = next.strip_prefix(',') else {
            break;
        };
        rest = after_comma;
    }
    Some(rows)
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
        let (good, valid) = validate(
            r#"{"batch":"b1","items":[[3,"第三句"],[2,"第二项"],
           [1,"一句。"],[2,"重复条目"],[4,"格式","类型不符"],[5,17],[777,"未知编号"]]}"#,
            "b1",
            6,
            false,
        );
        assert!(!valid);
        assert_eq!(
            good.into_iter().collect::<Vec<_>>(),
            vec![(1, "一句。".to_owned()), (3, "第三句".to_owned())]
        );
        assert!(
            validate(
                r#"{"batch":"old","items":[[1,"其他请求"]]}"#,
                "b1",
                1,
                false
            )
            .0
            .is_empty()
        );
        assert_eq!(
            validate(
                r#"{"batch":"b1","items":[[1,"Mistral 7B"]]}"#,
                "b1",
                1,
                false
            )
            .0[&1],
            "Mistral 7B"
        );
        assert!(
            validate(r#"{"batch":"b1","items":[[1,"  "]]}"#, "b1", 1, false)
                .0
                .is_empty()
        );
        assert!(
            validate(
                "```json\n{\"batch\":\"b1\",\"items\":[[1,\"正文\"]]}\n```",
                "b1",
                1,
                false
            )
            .1
        );
    }

    #[test]
    fn truncation_reuses_verified_complete_rows_only() {
        let partial = r#"{"batch":"b1","items":[[2,"值中有括号 [1, 2]。"],[1,"#;
        let (answers, complete) = validate(partial, "b1", 2, true);
        assert_eq!(answers.len(), 1);
        assert!(answers.contains_key(&2));
        assert!(!complete);
        assert!(validate(partial, "old", 2, true).0.is_empty());
        assert!(validate(partial, "b1", 2, false).0.is_empty());
    }

    #[test]
    fn isolated_retry_accepts_only_a_complete_chinese_result() {
        assert_eq!(
            validate_single("[4] 可提取的正文。", "b1", false).0[&1],
            "[4] 可提取的正文。"
        );
        assert!(!validate_single("The original English sentence.", "b1", false).1);
        assert_eq!(
            validate_single(r#"{"source":"你好 GPT-4o。"}"#, "b1", false).0[&1],
            "你好 GPT-4o。"
        );
        assert_eq!(
            validate_single(
                "```json\n{\"source\":\"你好 GPT-4o。\",\"context\":{\"title\":\"参考\"}}\n```",
                "b1",
                false,
            )
            .0[&1],
            "你好 GPT-4o。"
        );
        assert!(!validate_single(r#"{"source":"旧译文","batch":"other"}"#, "b1", false).1);
        assert!(
            !validate_single(
                r#"{"source":"Identical English","context":"请用上下文"}"#,
                "b1",
                false
            )
            .1
        );
        assert!(!validate_single("一段尚未完成的译文", "b1", true).1);
        assert!(!validate_single(r#"{"batch":"other","items":[[1,"旧译文"]]}"#, "b1", false).1);
    }
}
