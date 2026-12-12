pub(crate) mod client;
pub(crate) mod config;
mod credentials;
pub(crate) mod http;
mod plan;
pub(crate) mod store;

use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::{
    error::{AppError, CommandError},
    storage::Storage,
};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Request {
    Settings,
    Save {
        profile: config::Profile,
        key: Option<String>,
        delete: bool,
    },
    Test {
        profile: config::Profile,
        key: Option<String>,
    },
    Estimate {
        document: i64,
    },
    Start {
        request: store::Start,
    },
    Statuses,
    Control {
        job: i64,
        operation: store::Action,
    },
    Cached {
        document: i64,
        target: String,
        kind: String,
    },
}

#[tauri::command]
pub async fn ai_request(
    app: AppHandle,
    window: WebviewWindow,
    request: Request,
) -> Result<Value, CommandError> {
    if window.label() != "main" {
        return Err(AppError::Ai("ai_state").into());
    }
    tauri::async_runtime::spawn_blocking(move || dispatch(&app, request))
        .await
        .map_err(|_| AppError::Internal)?
        .map_err(Into::into)
}

fn dispatch(app: &AppHandle, request: Request) -> Result<Value, AppError> {
    if let Request::Test { profile, key } = request {
        let reply = client::complete(
            &profile,
            key.as_deref(),
            if profile.json_mode {
                "Return one JSON object with a string value named result, following the user's simple response instruction."
            } else { "Follow the user's simple response instruction." },
            "Reply with the exact phrase: 连接正常",
            128,
        )
        .map_err(|error| AppError::Ai(error.code))?;
        return reply
            .content
            .filter(|text| text.contains("连接正常"))
            .map(|_| json!(true))
            .ok_or(AppError::Ai("ai_structure"));
    }
    app.state::<Storage>().with_connection(|db| match request {
        Request::Settings => {
            let profile = config::active(db)?;
            let has_key = if let Some(profile) = &profile {
                credentials::read(&profile.credential_target()?)?.is_some()
            } else {
                false
            };
            Ok(json!({"profile":profile.unwrap_or_default(),"hasKey":has_key}))
        }
        Request::Save {
            profile,
            key,
            delete,
        } => {
            config::save(db, profile, key, delete)?;
            Ok(Value::Null)
        }
        Request::Estimate { document } => store::estimate(db, document),
        Request::Start { request } => Ok(json!(store::start(db, request)?)),
        Request::Statuses => store::statuses(db),
        Request::Control { job, operation } => {
            store::control(db, job, operation)?;
            Ok(Value::Null)
        }
        Request::Cached {
            document,
            target,
            kind,
        } => Ok(json!(store::cached(db, document, &target, &kind)?)),
        Request::Test { .. } => unreachable!(),
    })
}

pub fn launch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let app = app.clone();
            let recovered = tauri::async_runtime::spawn_blocking(move || {
                app.state::<Storage>().with_connection(store::recover)
            })
            .await;
            if matches!(recovered, Ok(Ok(()))) {
                break;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        loop {
            let handle = app.clone();
            let claimed = tauri::async_runtime::spawn_blocking(move || {
                handle.state::<Storage>().with_connection(store::claim)
            })
            .await;
            match claimed {
                Ok(Ok(Some(batch))) => {
                    let app = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let began = Instant::now();
                        let result = client::complete(
                            &batch.profile,
                            None,
                            &batch.system,
                            &batch.content,
                            batch.output_limit,
                        );
                        let elapsed = began.elapsed().as_millis() as u64;
                        loop {
                            match app
                                .state::<Storage>()
                                .with_connection(|db| store::finish(db, &batch, &result, elapsed))
                            {
                                Ok(()) => break,
                                Err(error) => {
                                    tracing::warn!(%error, "AI result could not be committed");
                                    std::thread::sleep(Duration::from_secs(3));
                                }
                            }
                        }
                    });
                }
                Ok(Ok(None)) => tokio::time::sleep(Duration::from_millis(300)).await,
                _ => tokio::time::sleep(Duration::from_secs(2)).await,
            }
        }
    });
}
