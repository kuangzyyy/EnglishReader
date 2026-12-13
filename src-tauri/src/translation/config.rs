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
    #[serde(default)]
    pub json_mode: bool,
    #[serde(default)]
    pub json_schema: bool,
    #[serde(default)]
    pub disable_thinking: bool,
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
            json_mode: false,
            json_schema: false,
            disable_thinking: false,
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
    Ok(active_record(db)?.map(|(_, profile)| profile))
}

pub fn active_record(db: &Connection) -> Result<Option<(String, Profile)>, AppError> {
    let record = db.query_row(
        "SELECT p.id,p.saved FROM ai_profiles p JOIN app_metadata m ON p.id=m.value WHERE m.key='ai_profile'",
        [], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    ).optional()?;
    record
        .map(|(id, json)| {
            serde_json::from_str(&json)
                .map(|profile| (id, profile))
                .map_err(|_| AppError::Ai("ai_config"))
        })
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
