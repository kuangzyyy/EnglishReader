use std::collections::HashSet;

fn english_letter(character: char) -> bool {
    character.is_ascii_alphabetic()
        || (matches!(character, '\u{00c0}'..='\u{024f}') && character.is_alphabetic())
}

pub fn normalize(input: &str) -> Option<String> {
    if input.len() > 320 {
        return None;
    }
    let word = input
        .replace(['\u{2018}', '\u{2019}', '\u{02bc}'], "'")
        .replace(['\u{2010}', '\u{2011}'], "-")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    (word.chars().count() <= 80
        && word.chars().any(english_letter)
        && word.chars().all(|character| {
            english_letter(character) || character.is_ascii_digit() || "-'. ".contains(character)
        }))
    .then_some(word)
}

pub fn irregular(word: &str) -> &'static [&'static str] {
    match word {
        "am" | "are" | "is" | "was" | "were" | "been" => &["be"],
        "better" | "best" => &["good", "well"],
        "worse" | "worst" => &["bad", "ill"],
        "children" => &["child"],
        "mice" => &["mouse"],
        "men" => &["man"],
        "women" => &["woman"],
        "feet" => &["foot"],
        "teeth" => &["tooth"],
        "went" | "gone" => &["go"],
        "saw" => &["see", "saw"],
        "left" => &["leave", "left"],
        "rose" => &["rise", "rose"],
        "found" => &["find", "found"],
        "written" | "wrote" => &["write"],
        "analyses" => &["analysis", "analyse"],
        "leaves" => &["leaf", "leave"],
        "axes" => &["axis", "axe"],
        "don't" | "doesn't" | "didn't" => &["do"],
        "can't" | "couldn't" => &["can"],
        "won't" => &["will"],
        "isn't" | "aren't" | "wasn't" | "weren't" => &["be"],
        "haven't" | "hasn't" | "hadn't" => &["have"],
        "it's" => &["it", "it is", "it has"],
        "i'm" => &["i am", "be"],
        "they're" => &["they are", "be"],
        "we've" => &["we have", "have"],
        "he'd" => &["he had", "he would", "have", "will"],
        _ => &[],
    }
}

pub struct Rule {
    pub lemma: String,
    pub positions: &'static [&'static str],
}

pub fn fallback(key: &str) -> Vec<Rule> {
    let (prefix, word) = key.rsplit_once('-').unwrap_or(("", key));
    let mut rules = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |base: String, positions: &'static [&'static str]| {
        let lemma = if prefix.is_empty() {
            base
        } else {
            format!("{prefix}-{base}")
        };
        if lemma != key && lemma.len() >= 2 && seen.insert((lemma.clone(), positions)) {
            rules.push(Rule { lemma, positions });
        }
    };
    if let Some(base) = word.strip_suffix("'s").or_else(|| word.strip_suffix('\'')) {
        add(base.to_owned(), &[]);
    }
    if let Some(stem) = word.strip_suffix("ies") {
        add(format!("{stem}y"), &["noun", "verb"]);
        add(format!("{stem}ie"), &["noun", "verb"]);
    }
    for (ending, positions) in [
        ("ing", &["verb"][..]),
        ("ed", &["verb"][..]),
        ("est", &["adj", "adv"][..]),
        ("er", &["adj", "adv"][..]),
    ] {
        let Some(stem) = word.strip_suffix(ending).filter(|value| value.len() > 1) else {
            continue;
        };
        if let Some(root) = stem.strip_suffix('i').filter(|_| ending != "ing") {
            add(format!("{root}y"), positions);
        }
        if let Some(last) = stem.as_bytes().last().copied()
            && b"bdgklmnprst".contains(&last)
            && stem.as_bytes().iter().rev().nth(1) == Some(&last)
        {
            add(stem[..stem.len() - 1].to_owned(), positions);
        }
        add(stem.to_owned(), positions);
        add(format!("{stem}e"), positions);
    }
    if let Some(stem) = word.strip_suffix("ves") {
        add(format!("{stem}f"), &["noun"]);
        add(format!("{stem}fe"), &["noun"]);
    }
    if let Some(stem) = word.strip_suffix("es") {
        add(stem.to_owned(), &["noun", "verb"]);
    }
    if let Some(stem) = word.strip_suffix('s') {
        add(stem.to_owned(), &["noun", "verb"]);
    }
    rules
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_punctuation_used_in_english_and_rejects_invalid_queries() {
        assert_eq!(normalize("  Alice’s  ").as_deref(), Some("alice's"));
        assert_eq!(
            normalize("STATE‑OF‑THE‑ART").as_deref(),
            Some("state-of-the-art")
        );
        for input in ["", "123", "单词", "a' OR 1=1 --", "a/b", "-?"] {
            assert_eq!(normalize(input), None, "{input}");
        }
    }
}
