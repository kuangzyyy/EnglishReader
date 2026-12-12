pub fn preserves_identifiers(source: &str, answer: &str) -> bool {
    let mut references = reference_numbers(source).peekable();
    if references.peek().is_some() {
        let answer = normalize_symbols(answer);
        if !references.all(|expected| {
            answer
                .split(|c: char| !c.is_ascii_digit() && c != '.')
                .any(|number| number.trim_matches('.') == expected)
        }) {
            return false;
        }
    }

    if !source.contains('π') {
        return true;
    }
    let source = compact_math(source);
    let answer = compact_math(answer);
    signed_fractions(&source).all(|expected| signed_fractions(&answer).any(|part| part == expected))
}

fn reference_numbers(source: &str) -> impl Iterator<Item = &str> {
    let words = source.split_ascii_whitespace();
    words
        .clone()
        .zip(words.skip(1))
        .filter_map(|(label, next)| {
            let label = label.trim_matches(['(', '.', ':']);
            let number = next.trim_matches(['(', ')', '[', ']', '.', ',', ';', ':']);
            (["figure", "fig", "table", "section", "equation"]
                .iter()
                .any(|name| label.eq_ignore_ascii_case(name))
                && number.contains('.')
                && number
                    .split('.')
                    .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit())))
            .then_some(number)
        })
}

fn normalize_symbols(text: &str) -> String {
    text.chars()
        .map(|character| match character {
            '０'..='９' => char::from_u32(character as u32 - '０' as u32 + '0' as u32)
                .expect("full-width decimal digit"),
            '．' => '.',
            '＋' => '+',
            '－' | '−' => '-',
            '／' | '⁄' | '∕' => '/',
            c => c,
        })
        .collect()
}

fn compact_math(text: &str) -> String {
    normalize_symbols(text)
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect()
}

fn signed_fractions(text: &str) -> impl Iterator<Item = &str> {
    const NUMERATOR: &str = "π/";
    text.match_indices(NUMERATOR).filter_map(|(index, _)| {
        let start = index.checked_sub(1)?;
        if !matches!(text.as_bytes()[start], b'+' | b'-') {
            return None;
        }
        let denominator = index + NUMERATOR.len();
        let digits = text[denominator..]
            .bytes()
            .take_while(u8::is_ascii_digit)
            .count();
        (digits > 0).then(|| &text[start..denominator + digits])
    })
}

#[cfg(test)]
mod tests {
    use super::preserves_identifiers;

    #[test]
    fn rejects_neighbouring_translations_with_the_wrong_reference_or_math_sign() {
        assert!(preserves_identifiers(
            "As shown in Fig. 1.34, the curve shifts.",
            "如图１．３４所示，曲线平移。"
        ));
        assert!(!preserves_identifiers(
            "Notice in Figure 1.34 that the graph shifts.",
            "同样可以说明 sinx=cos(x-π/2)。"
        ));
        assert!(!preserves_identifiers(
            "In Section 4.5.4.",
            "见第 4.5.40 节。"
        ));
        assert!(preserves_identifiers(
            "Thus sin x = cos(x - π/2).",
            "因此 sin x = cos(x − π⁄２)。"
        ));
        assert!(!preserves_identifiers(
            "Thus sin x = cos(x - π/2).",
            "因此 cos x = sin(x + π/2)。"
        ));
        assert!(preserves_identifiers("Use 2 kW.", "使用两千瓦。"));
    }
}
