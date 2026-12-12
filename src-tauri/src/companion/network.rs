use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{Value, json};
use url::Url;

use crate::translation::{client, config::Profile, http};

#[derive(Clone, Copy, Default)]
pub struct Usage {
    pub input: Option<u64>,
    pub output: Option<u64>,
}

#[derive(Default)]
struct Sse {
    line: Vec<u8>,
    data: Vec<u8>,
}

impl Sse {
    fn feed(
        &mut self,
        bytes: &[u8],
        mut event: impl FnMut(&str) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        for part in bytes.split_inclusive(|&byte| byte == b'\n') {
            self.line.extend_from_slice(part);
            if self.line.len() + self.data.len() > 1_000_000 {
                return Err("chat_response");
            }
            if !part.ends_with(b"\n") {
                continue;
            }
            let line = self.line.strip_suffix(b"\n").unwrap_or_default();
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if line.is_empty() && !self.data.is_empty() {
                let text = std::str::from_utf8(&self.data).map_err(|_| "chat_response")?;
                event(text)?;
                self.data.clear();
            } else if let Some(data) = line.strip_prefix(b"data:") {
                if !self.data.is_empty() {
                    self.data.push(b'\n');
                }
                self.data
                    .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
            }
            self.line.clear();
        }
        Ok(())
    }
}

#[derive(Default)]
struct Response {
    done: bool,
    finished: bool,
    incomplete: bool,
    usage: Usage,
}

impl Response {
    fn event(&mut self, payload: &str, emit: &mut impl FnMut(&str)) -> Result<(), &'static str> {
        if payload.trim() == "[DONE]" {
            self.done = true;
            return Ok(());
        }
        let value: Value = serde_json::from_str(payload).map_err(|_| "chat_response")?;
        self.read(&value, true, emit)
    }

    fn read(
        &mut self,
        value: &Value,
        stream: bool,
        emit: &mut impl FnMut(&str),
    ) -> Result<(), &'static str> {
        if !value["error"].is_null() {
            return Err(client::response_error(200, value));
        }
        if !value["usage"].is_null() {
            self.usage = Usage {
                input: value["usage"]["prompt_tokens"]
                    .as_u64()
                    .filter(|n| *n <= 100_000_000),
                output: value["usage"]["completion_tokens"]
                    .as_u64()
                    .filter(|n| *n <= 100_000_000),
            };
        }
        let choice = &value["choices"][0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.finished = true;
            self.incomplete = reason != "stop";
        }
        if let Some(text) = choice[if stream { "delta" } else { "message" }]["content"].as_str() {
            emit(text);
            if !stream {
                self.done = true;
            }
        }
        Ok(())
    }
}

pub struct Redactor<'a> {
    key: Option<&'a str>,
    pending: String,
}

impl<'a> Redactor<'a> {
    pub fn new(key: Option<&'a str>) -> Self {
        Self {
            key,
            pending: String::new(),
        }
    }

    pub fn feed(&mut self, text: &str) -> String {
        let Some(key) = self.key else {
            return text.to_owned();
        };
        self.pending.push_str(text);
        self.pending = self.pending.replace(key, "[凭据已隐藏]");
        let held = self
            .pending
            .char_indices()
            .rev()
            .take(key.len().saturating_sub(1))
            .filter_map(|(start, _)| key.starts_with(&self.pending[start..]).then_some(start))
            .last()
            .unwrap_or(self.pending.len());
        self.pending.drain(..held).collect()
    }

    pub fn finish(self) -> String {
        self.pending
    }
}

fn stream_unsupported(status: u32, body: &Value) -> bool {
    if !matches!(status, 400 | 422) {
        return false;
    }
    let error = &body["error"];
    matches!(error["param"].as_str(), Some("stream" | "stream_options"))
        || error["message"].as_str().is_some_and(|message| {
            let message = message.to_ascii_lowercase();
            message.contains("stream")
                && ["unsupported", "not support", "unknown", "unrecognized"]
                    .iter()
                    .any(|word| message.contains(word))
        })
}

pub fn send(
    profile: &Profile,
    url: &Url,
    key: Option<&str>,
    messages: Vec<Value>,
    cancelled: &AtomicBool,
    mut emit: impl FnMut(&str),
) -> (Usage, Result<(), &'static str>) {
    let mut request = json!({
        "model":profile.model,"messages":messages,"stream":true,
        "stream_options":{"include_usage":true}, (client::output_field(url)):profile.output_tokens
    });
    if profile.disable_thinking {
        request["reasoning_effort"] = json!("none");
    }
    let mut result = Response::default();
    let mut decoder = Sse::default();
    let mut first = true;
    let status = loop {
        if cancelled.load(Ordering::Acquire) {
            break Err("chat_stopped");
        }
        let reply = match http::streaming(
            url,
            key,
            request.to_string().into_bytes(),
            profile.timeout_seconds,
            cancelled,
            |chunk| decoder.feed(chunk, |data| result.event(data, &mut emit)),
        ) {
            Ok(value) => value,
            Err(error) => break Err(error),
        };
        if !reply.body.is_empty() || !(200..300).contains(&reply.status) {
            let value: Value = serde_json::from_slice(&reply.body).unwrap_or(Value::Null);
            if first && stream_unsupported(reply.status, &value) {
                first = false;
                request["stream"] = json!(false);
                if let Some(map) = request.as_object_mut() {
                    map.remove("stream_options");
                }
                continue;
            }
            if !(200..300).contains(&reply.status) {
                break Err(client::response_error(reply.status, &value));
            }
            if let Err(error) = result.read(&value, false, &mut emit) {
                break Err(error);
            }
        }
        break if result.incomplete {
            Err("chat_length")
        } else if result.done || result.finished {
            Ok(())
        } else {
            Err("chat_response")
        };
    };
    (result.usage, status)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_split_chinese_and_crlf_events_with_usage() {
        let input = "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\r\n\r\ndata: {\"usage\":{\"prompt_tokens\":14,\"completion_tokens\":2}}\n\ndata: [DONE]\n\n";
        let mut stream = Sse::default();
        let mut result = Response::default();
        let mut text = String::new();
        for byte in input.as_bytes() {
            stream
                .feed(&[*byte], |data| {
                    result.event(data, &mut |part| text.push_str(part))
                })
                .unwrap();
        }
        assert_eq!(text, "你好");
        assert!(result.done);
        assert_eq!(result.usage.input, Some(14));
    }

    #[test]
    fn never_publishes_a_credential_split_across_tokens() {
        let mut redactor = Redactor::new(Some("free-fixture"));
        assert_eq!(redactor.feed("结果 free-"), "结果 ");
        assert_eq!(redactor.feed("fixture 结束"), "[凭据已隐藏] 结束");
    }
}
