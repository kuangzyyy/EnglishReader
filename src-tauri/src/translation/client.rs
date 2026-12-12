use super::{
    config::{Profile, loopback},
    credentials, http,
};
use serde_json::{Value, json};

pub const PROMPT: &str = include_str!("prompt.txt");
pub const REPAIR: &str = "\n这是待补译的目标。只译 targets 中列出的编号，每个编号一项。";
pub const SINGLE: &str = include_str!("single-prompt.txt");
pub const SINGLE_REQUEST: &str = "请翻译 source 字段。目标只有一个，普通英语词也要译。\n";
pub const PROMPT_VERSION: u32 = 2;

#[derive(Debug)]
pub struct Failure {
    pub code: &'static str,
    pub delay: Option<u64>,
}

impl Failure {
    pub fn new(code: &'static str) -> Self {
        Self { code, delay: None }
    }
    pub fn retryable(&self) -> bool {
        matches!(
            self.code,
            "ai_rate" | "ai_server" | "ai_timeout" | "ai_network" | "ai_structure" | "ai_context"
        )
    }
}

pub struct Completion {
    pub content: Option<String>,
    pub truncated: bool,
    pub input: Option<u64>,
    pub output: Option<u64>,
    pub reasoning: Option<u64>,
    pub request_id: Option<String>,
}

fn response_schema(data: &str) -> Option<Value> {
    let payload: Value = serde_json::from_str(data).ok()?;
    let tag = payload["batch"].as_str()?;
    let rows: Vec<_> = payload["paragraphs"]
        .as_array()?
        .iter()
        .flat_map(|paragraph| paragraph["targets"].as_array().into_iter().flatten())
        .map(|target| {
            json!({"type":"array","minItems":2,"maxItems":2,"prefixItems":[
                {"type":"integer","enum":[target[0]]},
                {"type":"string","minLength":1}
            ]})
        })
        .collect();
    Some(
        json!({"type":"json_schema","json_schema":{"name":"englishreader_batch","strict":true,"schema":{
            "type":"object","additionalProperties":false,"required":["batch","items"],"properties":{
                "batch":{"type":"string","enum":[tag]},
                "items":{"type":"array","minItems":rows.len(),"maxItems":rows.len(),"prefixItems":rows}
            }}
        }}),
    )
}

pub fn complete(
    profile: &Profile,
    override_key: Option<&str>,
    system: &str,
    data: &str,
    max_output: u32,
    plain: bool,
) -> Result<Completion, Failure> {
    let (url, key) = authorize(profile, override_key)?;
    if key.as_ref().is_some_and(|secret| data.contains(secret)) {
        return Err(Failure::new("ai_sensitive"));
    }
    let user = if plain {
        format!("{SINGLE_REQUEST}{data}")
    } else {
        data.to_owned()
    };
    let mut request = json!({
        "model": profile.model, "stream": false,
        "messages": [{"role":"system","content":system},{"role":"user","content":user}],
        // Legacy-compatible services still use max_tokens. Operators can choose the field.
        (output_field(&url)): max_output
    });
    if profile.json_mode && !plain {
        request["response_format"] = json!({"type":"json_object"});
    }
    if profile.json_schema
        && !plain
        && let Some(schema) = response_schema(data)
    {
        request["response_format"] = schema;
    }
    if profile.disable_thinking {
        request["reasoning_effort"] = json!("none");
    }
    let reply = http::post(
        &url,
        key.as_deref(),
        request.to_string().as_bytes(),
        profile.timeout_seconds,
    )
    .map_err(Failure::new)?;
    let value: Value = serde_json::from_slice(&reply.body).unwrap_or(Value::Null);
    if !(200..300).contains(&reply.status) || !value["error"].is_null() {
        return Err(Failure {
            code: response_error(reply.status, &value),
            delay: reply.retry_after,
        });
    }
    let choice = &value["choices"][0];
    Ok(Completion {
        content: choice["message"]["content"]
            .as_str()
            .filter(|v| !key.as_ref().is_some_and(|secret| v.contains(secret)))
            .map(str::to_owned),
        truncated: choice["finish_reason"].as_str() == Some("length"),
        input: value["usage"]["prompt_tokens"]
            .as_u64()
            .filter(|n| *n <= 100_000_000),
        output: value["usage"]["completion_tokens"]
            .as_u64()
            .filter(|n| *n <= 100_000_000),
        reasoning: value["usage"]["completion_tokens_details"]["reasoning_tokens"]
            .as_u64()
            .filter(|n| *n <= 100_000_000),
        request_id: reply
            .request_id
            .filter(|v| !key.as_ref().is_some_and(|secret| v.contains(secret))),
    })
}

pub(crate) fn authorize(
    profile: &Profile,
    override_key: Option<&str>,
) -> Result<(url::Url, Option<String>), Failure> {
    let url = profile.endpoint().map_err(|_| Failure::new("ai_config"))?;
    let key = if let Some(key) = override_key {
        (!key.is_empty()).then(|| key.to_owned())
    } else {
        let target = profile
            .credential_target()
            .map_err(|_| Failure::new("ai_config"))?;
        credentials::read(&target).map_err(|_| Failure::new("ai_credentials"))?
    };
    if key.is_none() && !loopback(&url) {
        return Err(Failure::new("ai_auth"));
    }
    Ok((url, key))
}

pub(crate) fn output_field(url: &url::Url) -> &'static str {
    if url.host_str() == Some("api.openai.com") {
        "max_completion_tokens"
    } else {
        "max_tokens"
    }
}

pub(crate) fn response_error(status: u32, value: &Value) -> &'static str {
    let code = value["error"]["code"].as_str().unwrap_or("");
    let kind = value["error"]["type"].as_str().unwrap_or("");
    match (status, code, kind) {
        (_, "insufficient_quota" | "billing_hard_limit_reached", _)
        | (402, _, _)
        | (_, _, "insufficient_quota") => "ai_quota",
        (401 | 403, _, _) | (_, "invalid_api_key", _) => "ai_auth",
        (404, _, _) | (_, "model_not_found" | "invalid_model", _) => "ai_model",
        (429, _, _) | (_, "rate_limit_exceeded", _) => "ai_rate",
        (408, _, _) => "ai_timeout",
        (500..=599, _, _) => "ai_server",
        (_, "context_length_exceeded" | "context_window_exceeded", _) => "ai_context",
        (300..=399, _, _) => "ai_redirect",
        _ => "ai_provider",
    }
}
