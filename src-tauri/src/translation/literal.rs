pub fn preserve(text: &str, section: &str) -> bool {
    let text = text.trim();
    !text.is_empty()
        && (contact(text)
            || citation_year(text)
            || citation_tail(text)
            || mathematical(text, section)
            || numeric_table(text, section)
            || reference_names(text, section)
            || technical_key(text)
            || model_identifier(text))
}

fn citation_tail(text: &str) -> bool {
    text.strip_prefix("et al., ").is_some_and(citation_year)
}

pub fn abbreviation_pair(text: &str) -> Option<[&str; 2]> {
    let mut words = text
        .split(|c: char| c.is_whitespace() || c == '&')
        .filter(|word| !word.is_empty());
    let first = words.next()?;
    let second = words.next()?;
    (words.next().is_none()
        && [first, second].iter().all(|word| {
            (2..=12).contains(&word.len()) && word.bytes().all(|c| c.is_ascii_uppercase())
        }))
    .then_some([first, second])
}

fn technical_key(text: &str) -> bool {
    text.contains('_')
        && text.split('_').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}

fn numbered_link(token: &str) -> bool {
    let value = token
        .trim_start_matches(|c: char| c.is_ascii_digit())
        .trim_matches(['(', ')', ',', '.', ';']);
    value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"))
        .is_some_and(|url| url.split('/').next().is_some_and(domain))
}

fn domain(value: &str) -> bool {
    let Some((host, suffix)) = value.rsplit_once('.') else {
        return false;
    };
    !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        && suffix.len() >= 2
        && suffix.bytes().all(|b| b.is_ascii_alphabetic())
}

fn contact(text: &str) -> bool {
    if let Some((name, host)) = text.trim_end_matches('.').rsplit_once('@')
        && domain(host)
    {
        return !name.is_empty()
            && if let Some(group) = name.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                group
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " ,._+-".contains(c))
            } else {
                name.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
            };
    }
    let mut has_link = false;
    for token in text.split_whitespace() {
        if numbered_link(token) {
            has_link = true;
        } else if !token
            .trim_end_matches(['.', ')'])
            .bytes()
            .all(|b| b.is_ascii_digit())
        {
            return false;
        }
    }
    has_link
}

fn citation_year(text: &str) -> bool {
    let text = text.trim_matches(['(', ')', '.', ',', ' ']);
    text.is_ascii()
        && matches!(text.len(), 4 | 5)
        && text[..4]
            .parse::<u16>()
            .is_ok_and(|year| (1500..=2200).contains(&year))
        && text[4..].bytes().all(|b| b.is_ascii_lowercase())
}

fn model_identifier(text: &str) -> bool {
    let text = text.trim_matches(['(', ')', '.', ',', ' ']);
    if !text
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-_.+".contains(&b))
    {
        return false;
    }
    if text.bytes().any(|b| b.is_ascii_digit())
        && text.as_bytes().first().is_some_and(u8::is_ascii_uppercase)
    {
        return true;
    }
    if text.bytes().all(|b| b.is_ascii_alphanumeric())
        && text
            .as_bytes()
            .windows(2)
            .any(|pair| pair[0].is_ascii_lowercase() && pair[1].is_ascii_uppercase())
    {
        return true;
    }
    text.split_once('-').is_some_and(|(prefix, suffix)| {
        prefix.len() >= 2
            && prefix.bytes().all(|b| b.is_ascii_uppercase())
            && suffix.split('-').next().is_some_and(|size| {
                matches!(
                    size,
                    "base" | "large" | "small" | "tiny" | "medium" | "xl" | "xxl"
                )
            })
    })
}

fn numeric_table(text: &str, section: &str) -> bool {
    if section != "table" {
        return false;
    }
    let mut numbers = 0;
    let mut unqualified_identifiers = 0;
    for token in text.split_whitespace() {
        let token = token.trim_matches(['(', ')', ',', '%']);
        if token.bytes().any(|b| b.is_ascii_digit())
            && token
                .chars()
                .all(|c| c.is_ascii_digit() || ".+-–".contains(c))
        {
            numbers += 1;
        } else if token.trim_start_matches('-').len() >= 2
            && token
                .trim_start_matches('-')
                .bytes()
                .all(|b| b.is_ascii_uppercase())
        {
            unqualified_identifiers += 1;
        } else if !model_identifier(token) && !versioned_table_token(token) {
            return false;
        }
    }
    numbers >= 2 && (unqualified_identifiers == 0 || numbers >= 6)
}

fn versioned_table_token(token: &str) -> bool {
    token.bytes().any(|b| b.is_ascii_digit())
        && token.bytes().any(|b| b.is_ascii_uppercase())
        && token
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b"-.+".contains(&b))
}

fn reference_names(text: &str, section: &str) -> bool {
    if section != "reference" || !text.contains(',') {
        return false;
    }
    let mut full_names = 0;
    for surname in text.split(',') {
        let surname = surname.trim().trim_start_matches("and ");
        let mut parts = 0;
        for part in surname.split_whitespace() {
            if matches!(part, "de" | "da" | "dos" | "van" | "von") {
                continue;
            }
            if !part.chars().all(|c| {
                c.is_alphabetic() || "-.'’".contains(c) || ('\u{0300}'..='\u{036f}').contains(&c)
            }) {
                return false;
            }
            if part.starts_with(|c: char| ('\u{0300}'..='\u{036f}').contains(&c)) {
                continue;
            }
            if !part.starts_with(char::is_uppercase) {
                return false;
            }
            parts += 1;
        }
        if !(1..=5).contains(&parts) {
            return false;
        }
        full_names += u8::from(parts >= 2) as usize;
    }
    full_names >= 2
}

fn math_identifier(value: &str) -> bool {
    if value.len() == 1 {
        return true;
    }
    let mut rest = value;
    while let Some(next) = [
        "sin", "cos", "tan", "cot", "sec", "csc", "rad", "deg", "exp", "log", "ln",
    ]
    .iter()
    .find_map(|prefix| rest.strip_prefix(prefix))
    {
        if next.len() <= 1 {
            return true;
        }
        rest = if ["sin", "cos", "tan", "cot", "sec", "csc"]
            .iter()
            .any(|prefix| next.starts_with(prefix))
        {
            next
        } else {
            &next[1..]
        };
    }
    false
}

fn mathematical(text: &str, section: &str) -> bool {
    let words: Vec<_> = text
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|s| !s.is_empty())
        .collect();
    if words.is_empty() {
        return false;
    }
    let notation = text
        .chars()
        .any(|c| "=<>+-*/^±∓∈∼·⎛⎝⎠°".contains(c) || ('\u{0370}'..='\u{03ff}').contains(&c));
    let variables = words.iter().all(|word| word.len() == 1)
        && (words.len() > 1 || !matches!(text, "A" | "a" | "I" | "i"));
    let trig_product = words.len() == 2
        && words.iter().all(|word| {
            word.len() == 4 && ["csc", "sec", "cot", "sin", "cos", "tan"].contains(&&word[..3])
        })
        && words.iter().any(|word| word.starts_with("csc"));
    if variables
        || trig_product
        || (notation || matches!(section, "formula" | "unknown"))
            && words.iter().all(|word| math_identifier(word))
    {
        return true;
    }
    let emphatic_notation = text.contains('(')
        && (text.contains(['∈', '∼']) || (text.contains("exp(") && text.contains('/')));
    emphatic_notation
        && !matches!(words[0], "a" | "A" | "i" | "I")
        && words.iter().all(|word| {
            word.len() <= 5
                && !matches!(
                    word.to_ascii_lowercase().as_str(),
                    "the"
                        | "if"
                        | "then"
                        | "let"
                        | "find"
                        | "from"
                        | "for"
                        | "is"
                        | "are"
                        | "and"
                        | "when"
                        | "with"
                        | "use"
                        | "where"
                        | "see"
                        | "all"
                        | "while"
                )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_only_data_rows_without_discarding_adjacent_prose() {
        for (source, section) in [
            ("{one, two}@example.org", "title"),
            ("1https://example.org/resources", "footnote"),
            ("2024a.", "reference"),
            ("et al., 2021).", "body"),
            ("csct sect", "body"),
            ("BART-large-cnn", "body"),
            ("T5-base", "body"),
            ("news_plus", "reference"),
            ("Ada Reed, Yoon Kim, and Grace Hopper.", "reference"),
            ("1.5B-PROMPTING 1 2 3 4 5 6 -UNIGEN 7 8", "table"),
            (
                "GPT2-XL 82.15 70.26 SUNGEN 74.43 73.71 68.00 72.05",
                "table",
            ),
            ("sin⎝α±β⎠= sinαcos β± cosαsin β", "body"),
            ("sinx(cscx- sinx) 163.", "unknown"),
            ("xsyn∼ P(·|Tuni(ysyn)) (2)", "body"),
            ("SCL zi∈B|P(i)|exp(zi·za/τSCL) za∈A(i)", "body"),
            ("x y x", "body"),
        ] {
            assert!(preserve(source, section), "{source}");
        }
        for (source, section) in [
            ("See https://example.org for details.", "footnote"),
            ("Ablation 82.15 70.26", "table"),
            ("Latency 82.15 70.26", "table"),
            ("LATENCY 82.15 70.26", "table"),
            ("Let x ∈ B and find an answer.", "formula"),
            ("Find sin x.", "formula"),
            ("Hello GPT-4o.", "reference"),
            ("The company launched a project.", "body"),
            ("The", "heading"),
            ("Attention", "title"),
            ("API-key", "body"),
            ("2024a. A study of the English language.", "reference"),
        ] {
            assert!(!preserve(source, section), "{source}");
        }
    }
}
