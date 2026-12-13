use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{error::AppError, translation::config::Profile};

pub const PROMPT: &str = include_str!("prompt.txt");

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReferenceMode {
    None,
    #[default]
    Selected,
    Full,
}

impl ReferenceMode {
    pub fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Selected => "selected",
            Self::Full => "full",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "none" => Self::None,
            "full" => Self::Full,
            _ => Self::Selected,
        }
    }
}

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
            let context = citation
                .context
                .as_deref()
                .filter(|text| text.trim() != citation.text.trim());
            json!({
                "documentTitle":citation.document_title,"pageFrom":citation.page_from,
                "pageTo":citation.page_to,"text":citation.text,
                "context":context,"translation":citation.translation
            })
        })
        .collect();
    let value = json!({"question":question,"citations":citations});
    json!({"role":"user","content":value.to_string()})
}

fn budget_for(message: &Value) -> u64 {
    crate::translation::plan::input_tokens(message["content"].as_str().unwrap_or_default())
}

pub fn estimated_input(messages: &[Value]) -> u64 {
    messages.iter().map(budget_for).sum::<u64>() + 32
}

pub fn compose(
    profile: &Profile,
    current: Value,
    recent: impl IntoIterator<Item = [Value; 2]>,
) -> Result<Vec<Value>, AppError> {
    let system = json!({"role":"system","content": PROMPT});
    let maximum = u64::from(profile.context_tokens.saturating_sub(profile.output_tokens));
    let required = budget_for(&system) + budget_for(&current) + 32;
    if required > maximum {
        return Err(AppError::Ai("chat_context"));
    }
    let target = u64::from(profile.chat_input_tokens.unwrap_or(4096));
    let history_budget = u64::from(profile.chat_history_tokens.unwrap_or(2048));
    let budget = maximum.min(if required > target {
        required + history_budget
    } else {
        target
    });
    let mut history = Vec::new();
    let mut carried = 0;
    for pair in recent {
        carried += pair.iter().map(budget_for).sum::<u64>();
        if carried > history_budget || required + carried > budget {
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
            chat_history_tokens: Some(256),
            ..Profile::default()
        };
        let quote = Citation {
            text: "The entire explicit quotation.".repeat(12),
            page_from: 1,
            page_to: 2,
            pdf_x: None,
            pdf_y: None,
            document_title: "Example".to_owned(),
            context: None,
            translation: None,
        };
        let current = user_message("继续", std::slice::from_ref(&quote));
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
        assert_eq!(result[2]["content"], "recent");
        assert_eq!(result.last(), Some(&current));
        let user: Value = serde_json::from_str(result[3]["content"].as_str().unwrap()).unwrap();
        assert_eq!(user["citations"][0]["text"], quote.text);
        let too_long = user_message(&"a".repeat(9000), &[]);
        assert!(matches!(
            compose(&profile, too_long, []),
            Err(AppError::Ai("chat_context"))
        ));
    }
}
