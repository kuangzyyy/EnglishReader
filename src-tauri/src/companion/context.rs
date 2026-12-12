use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{error::AppError, translation::config::Profile};

pub const PROMPT: &str = include_str!("prompt.txt");

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Citation {
    pub text: String,
    pub page_from: u32,
    pub page_to: u32,
    pub pdf_x: Option<f64>,
    pub pdf_y: Option<f64>,
    #[serde(default)]
    pub document_title: String,
    pub context: Option<String>,
    pub translation: Option<String>,
}

pub fn validate(
    question: &str,
    citations: &mut [Citation],
    title: &str,
    pages: u32,
    supplement: bool,
) -> Result<(), AppError> {
    if question.trim().is_empty() || question.len() > 64_000 || citations.len() > 24 {
        return Err(AppError::Ai("chat_input"));
    }
    for reference in citations {
        if !supplement {
            reference.context = None;
            reference.translation = None;
        }
        if reference.text.trim().is_empty()
            || reference.text.len() > 192_000
            || reference.page_from == 0
            || reference.page_to > pages
            || reference.page_to < reference.page_from
            || reference
                .pdf_x
                .into_iter()
                .chain(reference.pdf_y)
                .any(|n| !n.is_finite())
            || reference.context.as_ref().is_some_and(|s| s.len() > 16_000)
            || reference
                .translation
                .as_ref()
                .is_some_and(|s| s.len() > 16_000)
        {
            return Err(AppError::Ai("chat_input"));
        }
        reference.document_title = title.to_owned();
    }
    Ok(())
}

pub fn user_message(question: &str, citations: &[Citation]) -> Value {
    let citations: Vec<_> = citations
        .iter()
        .map(|citation| {
            json!({
                "documentTitle":citation.document_title,"pageFrom":citation.page_from,
                "pageTo":citation.page_to,"text":citation.text,
                "context":citation.context,"translation":citation.translation
            })
        })
        .collect();
    let value = json!({"question":question,"citations":citations});
    json!({"role":"user","content":value.to_string()})
}

fn budget_for(message: &Value) -> usize {
    // Conservative estimate with overhead for each provider's message envelope.
    message["content"].as_str().map_or(0, str::len) + 12
}

pub fn compose(
    profile: &Profile,
    current: Value,
    recent: impl IntoIterator<Item = [Value; 2]>,
) -> Result<Vec<Value>, AppError> {
    let system = json!({"role":"system","content": PROMPT});
    let budget = profile.context_tokens.saturating_sub(profile.output_tokens) as usize;
    let mut size = budget_for(&system) + budget_for(&current) + 32;
    if size > budget {
        return Err(AppError::Ai("chat_context"));
    }
    let mut history = Vec::new();
    for pair in recent {
        size += pair.iter().map(budget_for).sum::<usize>();
        if size > budget {
            break;
        }
        history.push(pair);
    }
    let mut messages = vec![system];
    messages.extend(history.into_iter().rev().flatten());
    messages.push(current);
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_entire_explicit_quote_and_drops_old_turns_in_pairs() {
        let profile = Profile {
            context_tokens: 2600,
            output_tokens: 512,
            ..Profile::default()
        };
        let current = user_message("继续", &[]);
        let history = [
            [
                user_message("最近的问题", &[]),
                json!({"role":"assistant","content":"recent"}),
            ],
            [
                user_message("过早的问题", &[]),
                json!({"role":"assistant","content":"a".repeat(3000)}),
            ],
        ];
        let result = compose(&profile, current.clone(), history).unwrap();
        assert_eq!(result.len(), 4);
        assert_eq!(result.last(), Some(&current));
        let too_long = user_message(&"a".repeat(3000), &[]);
        assert!(matches!(
            compose(&profile, too_long, []),
            Err(AppError::Ai("chat_context"))
        ));
    }
}
