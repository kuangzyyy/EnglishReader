use crate::error::AppError;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::{Host, Url};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub base_url: String,
    pub model: String,
    pub local_http: bool,
    pub parallel: u32,
    pub timeout_seconds: u32,
    pub retries: u32,
    pub context_tokens: u32,
    pub output_tokens: u32,
    pub input_price: Option<f64>,
    pub output_price: Option<f64>,
    #[serde(default)]
    pub json_mode: bool,
    #[serde(default)]
    pub json_schema: bool,
    #[serde(default)]
    pub disable_thinking: bool,
    #[serde(default)]
    pub chat_input_tokens: Option<u32>,
    #[serde(default)]
    pub chat_history_tokens: Option<u32>,
    #[serde(default)]
    pub chat_session_tokens: Option<u64>,
    #[serde(default)]
    pub chat_session_cost: Option<f64>,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            base_url: String::new(),
            model: String::new(),
            local_http: false,
            parallel: 3,
            timeout_seconds: 90,
            retries: 3,
            context_tokens: 16_384,
            output_tokens: 4096,
            input_price: None,
            output_price: None,
            json_mode: false,
            json_schema: false,
            disable_thinking: false,
            chat_input_tokens: None,
            chat_history_tokens: None,
            chat_session_tokens: None,
            chat_session_cost: None,
        }
    }
}

pub fn hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

impl Profile {
    pub fn endpoint(&self) -> Result<Url, AppError> {
        let bad = AppError::Ai("ai_config");
        if self.base_url.len() > 2048
            || self.model.trim().is_empty()
            || self.model.len() > 160
            || self.model.chars().any(char::is_control)
            || !(1..=8).contains(&self.parallel)
            || !(1..=600).contains(&self.timeout_seconds)
            || self.retries > 10
            || !(2048..=2_000_000).contains(&self.context_tokens)
            || !(256..=65_536).contains(&self.output_tokens)
            || self.output_tokens >= self.context_tokens
            || self
                .chat_input_tokens
                .is_some_and(|n| !(512..=2_000_000).contains(&n))
            || self.chat_history_tokens.is_some_and(|n| n > 2_000_000)
            || self
                .chat_session_tokens
                .is_some_and(|n| !(256..=1_000_000_000).contains(&n))
            || self.chat_session_cost.is_some_and(|n| {
                !n.is_finite()
                    || !(0.000001..=1_000_000.0).contains(&n)
                    || self.cost(0, 0).is_none()
            })
            || [self.input_price, self.output_price]
                .into_iter()
                .flatten()
                .any(|p| !p.is_finite() || !(0.0..=1e6).contains(&p))
        {
            return Err(bad);
        }
        let mut url = Url::parse(self.base_url.trim()).map_err(|_| AppError::Ai("ai_config"))?;
        if !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.host().is_none()
        {
            return Err(bad);
        }
        if url.scheme() != "https" && !(url.scheme() == "http" && self.local_http && loopback(&url))
        {
            return Err(bad);
        }
        let path = url.path().trim_end_matches('/');
        let endpoint = if path.ends_with("/chat/completions") {
            path.to_owned()
        } else if path.is_empty() {
            "/v1/chat/completions".to_owned()
        } else {
            format!("{path}/chat/completions")
        };
        url.set_path(&endpoint);
        Ok(url)
    }

    pub fn credential_target(&self) -> Result<String, AppError> {
        Ok(format!(
            "EnglishReader/AI/{}",
            hash(self.endpoint()?.as_str())
        ))
    }

    pub fn cost(&self, input: u64, output: u64) -> Option<f64> {
        Some((input as f64 * self.input_price? + output as f64 * self.output_price?) / 1_000_000.0)
    }
}

pub fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(host)) => host.is_loopback(),
        Some(Host::Ipv6(host)) => host.is_loopback(),
        Some(Host::Domain("localhost")) => true,
        _ => false,
    }
}

pub fn active(db: &Connection) -> Result<Option<Profile>, AppError> {
    let json: Option<String> = db.query_row(
        "SELECT p.saved FROM ai_profiles p JOIN app_metadata m ON p.id=m.value WHERE m.key='ai_profile'",
        [], |row| row.get(0),
    ).optional()?;
    json.map(|json| serde_json::from_str(&json).map_err(|_| AppError::Ai("ai_config")))
        .transpose()
}

pub fn save(
    db: &mut Connection,
    mut profile: Profile,
    key: Option<String>,
    delete: bool,
) -> Result<(), AppError> {
    profile.base_url = profile.base_url.trim().to_owned();
    profile.model = profile.model.trim().to_owned();
    let target = profile.credential_target()?;
    let json = serde_json::to_string(&profile).map_err(|_| AppError::Ai("ai_config"))?;
    if let Some(key) = key {
        if delete || key.trim().is_empty() || json.contains(key.trim()) {
            return Err(AppError::Ai("ai_config"));
        }
        super::credentials::write(&target, key.trim())?;
    } else if delete {
        super::credentials::delete(&target)?;
    }
    let id = hash(&json);
    let tx = db.transaction()?;
    tx.execute(
        "INSERT OR IGNORE INTO ai_profiles(id,saved) VALUES(?1,?2)",
        [&id, &json],
    )?;
    tx.execute("INSERT INTO app_metadata(key,value) VALUES('ai_profile',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [&id])?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_the_chat_endpoint_without_forwarding_to_another_origin() {
        let mut profile = Profile {
            base_url: "https://example.test/prefix/v1/".into(),
            model: "fixture".into(),
            ..Profile::default()
        };
        let target = profile.credential_target().unwrap();
        assert_eq!(
            profile.endpoint().unwrap().as_str(),
            "https://example.test/prefix/v1/chat/completions"
        );
        profile.base_url = "https://example.test/prefix/v1/chat/completions".into();
        assert_eq!(profile.credential_target().unwrap(), target);
        profile.base_url = "https://example.test/another/v1".into();
        assert_ne!(profile.credential_target().unwrap(), target);
        for url in [
            "http://127.0.0.1:11434/v1",
            "http://192.0.2.1/v1",
            "https://key@example.test/v1",
            "https://example.test/v1?key=sample",
        ] {
            profile.base_url = url.into();
            assert!(profile.endpoint().is_err());
        }
        profile.local_http = true;
        profile.base_url = "http://127.0.0.1:11434/".into();
        assert_eq!(profile.endpoint().unwrap().path(), "/v1/chat/completions");
        profile.base_url = "http://localhost.example.test/v1".into();
        assert!(profile.endpoint().is_err());
    }
}
