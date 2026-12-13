use std::{
    fs,
    io::{BufWriter, Write},
    path::Path,
};

use rust_xlsxwriter::{Format, Workbook, XlsxError};
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;

use super::data::Word;
use crate::error::AppError;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FormatKind {
    Csv,
    Xlsx,
}

impl FormatKind {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Xlsx => "xlsx",
        }
    }
}

const TITLES: [&str; 7] = [
    "英文单词",
    "词性",
    "英式音标",
    "美式音标",
    "中文释义",
    "词典来源",
    "收藏时间（本地）",
];

pub fn position(pos: &str) -> &'static str {
    match pos {
        "noun" => "n.",
        "verb" => "v.",
        "adj" => "adj.",
        "adv" => "adv.",
        "name" => "prop. n.",
        "pron" => "pron.",
        "contraction" => "contr.",
        "det" => "det.",
        "prep" => "prep.",
        "conj" => "conj.",
        "phrase" => "phr.",
        "prep_phrase" => "prep. phr.",
        "proverb" => "prov.",
        "abbrev" | "abbreviation" => "abbr.",
        "interj" | "intj" => "interj.",
        "num" => "num.",
        "article" => "art.",
        "prefix" => "pref.",
        "suffix" => "suff.",
        "infix" => "inf.",
        "interfix" => "interf.",
        "particle" => "part.",
        "character" => "char.",
        "symbol" => "sym.",
        _ => "词性未注明",
    }
}

fn source(origin: &str, word: &str, reference: &str) -> String {
    match origin {
        "wikt" => format!(
            "中文维基词典贡献者 · CC BY-SA 4.0 · https://zh.wiktionary.org/wiki/{}",
            url::form_urlencoded::byte_serialize(word.as_bytes())
                .collect::<String>()
                .replace('+', "%20")
        ),
        "enwikt" => format!("英文维基词典贡献者 · CC BY-SA 4.0 · {reference}"),
        "cow" => format!(
            "Chinese Open Wordnet 1.4（Francis Bond、Shan Wang）与 Princeton WordNet 3.0 · {reference}"
        ),
        "wordnet" => format!("Princeton WordNet 3.0 · {reference}"),
        "cedict" => format!("CC-CEDICT 贡献者与 MDBG · CC BY-SA 4.0 · {reference}"),
        _ => "本地词典".to_owned(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub rows: Vec<Vec<String>>,
    pub with_date: bool,
    pub notices: Vec<String>,
}

pub fn sheet(words: Vec<Word>, with_date: bool, dictionary: &Path) -> Result<Sheet, AppError> {
    let mut notices = vec![
        "中文维基词典与英文维基词典贡献者及 CC-CEDICT 贡献者与 MDBG。释义经本项目选取、规范化和编排。适用 CC BY-SA 4.0，https://creativecommons.org/licenses/by-sa/4.0/".into(),
        "中文维基词典修订及作者可由词条历史查看。CC-CEDICT 资料和署名见 https://www.mdbg.net/chinese/dictionary?page=cedict。".into(),
        "Chinese Open Wordnet 来源 https://bond-lab.github.io/cow/。Princeton WordNet 来源 https://wordnet.princeton.edu/。".into(),
    ];
    let path = dictionary
        .parent()
        .ok_or(AppError::Internal)?
        .join("licenses");
    for file in [
        "Chinese-Open-Wordnet.txt",
        "Princeton-WordNet.txt",
        "cmudict-LICENSE.txt",
    ] {
        notices.extend(
            fs::read_to_string(path.join(file))?
                .split("\n\n")
                .map(str::trim)
                .filter(|paragraph| !paragraph.is_empty())
                .map(str::to_owned),
        );
    }
    let rows = words
        .into_iter()
        .map(|word| {
            let mut pos: Vec<_> = word.positions.iter().map(|pos| position(pos)).collect();
            pos.sort_unstable();
            pos.dedup();
            let meanings = word
                .meanings
                .iter()
                .enumerate()
                .map(|(i, meaning)| {
                    format!("{}. {} {}", i + 1, position(&meaning.pos), meaning.gloss)
                })
                .collect::<Vec<_>>()
                .join("\n");
            let origins = word
                .meanings
                .iter()
                .enumerate()
                .map(|(i, meaning)| {
                    format!(
                        "{}. {}",
                        i + 1,
                        source(&meaning.source, &word.display, &meaning.reference)
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            let mut values = vec![
                word.display,
                available(pos.join("、"), "词性未注明"),
                available(word.gb.join(" · "), "暂无音标"),
                available(word.us.join(" · "), "暂无音标"),
                available(meanings, "暂无中文词典释义"),
                origins,
            ];
            if with_date {
                values.push(word.saved_label);
            }
            values
        })
        .collect();
    Ok(Sheet {
        rows,
        with_date,
        notices,
    })
}

fn available(value: String, missing: &str) -> String {
    if value.is_empty() {
        missing.to_owned()
    } else {
        value
    }
}

fn csv_cell(value: &str) -> String {
    let mut cell = String::from("\"");
    let first = value
        .trim_start_matches(|c: char| c.is_whitespace() || c.is_control() || c == '\u{feff}')
        .chars()
        .next();
    if first.is_some_and(|c| "=+-@＝＋－＠".contains(c)) || value.starts_with(['\t', '\r', '\n'])
    {
        cell.push('\'');
    }
    cell.push_str(&value.replace('"', "\"\""));
    cell.push('"');
    cell
}

fn csv_line<'a>(
    mut out: impl Write,
    cells: impl IntoIterator<Item = &'a str>,
) -> std::io::Result<()> {
    for (index, value) in cells.into_iter().enumerate() {
        if index != 0 {
            out.write_all(b",")?;
        }
        out.write_all(csv_cell(value).as_bytes())?;
    }
    out.write_all(b"\r\n")
}

fn csv(file: &mut fs::File, data: &Sheet) -> Result<(), AppError> {
    let mut out = BufWriter::new(file);
    out.write_all(b"\xEF\xBB\xBF")?;
    let columns = if data.with_date { 7 } else { 6 };
    csv_line(&mut out, TITLES[..columns].iter().copied())?;
    for row in &data.rows {
        csv_line(&mut out, row.iter().map(String::as_str))?;
    }
    for note in &data.notices {
        csv_line(
            &mut out,
            std::iter::once("词典授权说明")
                .chain(std::iter::repeat_n("", columns - 2))
                .chain([note.as_str()]),
        )?;
    }
    out.flush()?;
    Ok(())
}

fn spreadsheet(file: &mut fs::File, data: &Sheet) -> Result<(), XlsxError> {
    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet().set_name("生词表")?;
    let columns = if data.with_date { 7 } else { 6 };
    let header = Format::new().set_bold().set_background_color(0xe3eee6);
    let wrapped = Format::new()
        .set_text_wrap()
        .set_align(rust_xlsxwriter::FormatAlign::Top);
    for (index, width) in [24, 18, 25, 25, 66, 50, 24]
        .into_iter()
        .enumerate()
        .take(columns)
    {
        sheet.set_column_width(index as u16, width)?;
        sheet.write_string_with_format(0, index as u16, TITLES[index], &header)?;
    }
    let mut number = 1;
    for values in &data.rows {
        // Excel stores at most 32,767 characters in a cell. Continue on another row if needed.
        let columns: Vec<_> = values.iter().map(|value| chunks(value)).collect();
        let lines = columns.iter().map(Vec::len).max().unwrap_or(1);
        for line in 0..lines {
            for (column, pieces) in columns.iter().enumerate() {
                if let Some(value) = pieces.get(line) {
                    sheet.write_string_with_format(number, column as u16, *value, &wrapped)?;
                } else if column == 0 {
                    sheet.write_string(number, 0, &values[0])?;
                }
            }
            number += 1;
        }
    }
    sheet.set_freeze_panes(1, 1)?;
    if number > 1 {
        sheet.autofilter(0, 0, number - 1, (columns - 1) as u16)?;
    }
    let notices = workbook.add_worksheet().set_name("资料出处与许可")?;
    notices.set_column_width(0, 110)?;
    for (row, note) in data.notices.iter().enumerate() {
        notices.write_string_with_format(row as u32, 0, note, &wrapped)?;
    }
    workbook.save_to_writer(file)
}

fn chunks(text: &str) -> Vec<&str> {
    let mut start = 0;
    let mut used = 0;
    let mut parts = Vec::new();
    for (offset, c) in text.char_indices() {
        if used + c.len_utf16() > 32_000 {
            parts.push(&text[start..offset]);
            start = offset;
            used = 0;
        }
        used += c.len_utf16();
    }
    parts.push(&text[start..]);
    parts
}

pub fn write(path: &Path, format: FormatKind, data: &Sheet) -> Result<(), AppError> {
    let mut temporary = NamedTempFile::new_in(
        path.parent()
            .ok_or(AppError::File(std::io::ErrorKind::InvalidInput.into()))?,
    )?;
    match format {
        FormatKind::Csv => csv(temporary.as_file_mut(), data)?,
        FormatKind::Xlsx => spreadsheet(temporary.as_file_mut(), data).map_err(|error| {
            tracing::warn!(%error,"vocabulary workbook could not be written");
            AppError::Vocabulary("vocabulary_export")
        })?,
    }
    temporary.as_file().sync_all()?;
    temporary
        .persist(path)
        .map_err(|error| AppError::File(error.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spreadsheet_cells_escape_delimiters_and_formula_prefixes() {
        assert_eq!(
            csv_cell("明确,\"义项\"\n下一项"),
            "\"明确,\"\"义项\"\"\n下一项\""
        );
        assert_eq!(csv_cell(" \u{feff}=SUM(1,2)"), "\"' \u{feff}=SUM(1,2)\"");
        for input in ["-1", "+1", "@data", "\t文本", "\n文本"] {
            assert!(csv_cell(input).starts_with("\"'"));
        }
        let text = "𠀀".repeat(20_001);
        let pieces = chunks(&text);
        assert!(
            pieces
                .iter()
                .all(|part| part.encode_utf16().count() <= 32_000)
        );
        assert_eq!(pieces.concat(), text);
    }
}
