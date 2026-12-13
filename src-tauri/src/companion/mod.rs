mod context;
mod full;
mod network;
mod store;

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, WebviewWindow, ipc::Channel};

use crate::{
    error::{AppError, CommandError},
    storage::Storage,
    translation::{client, config},
};

use self::context::{Citation, ReferenceMode};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Local {
    List {
        document: i64,
    },
    Create {
        document: i64,
    },
    FullEstimate {
        document: i64,
        question: String,
    },
    Read {
        document: i64,
        thread: i64,
        before: Option<i64>,
    },
    Rename {
        document: i64,
        thread: i64,
        title: String,
    },
    Delete {
        document: i64,
        thread: i64,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    document: i64,
    thread: i64,
    nonce: String,
    action: SendAction,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum SendAction {
    Send {
        question: String,
        citations: Vec<Citation>,
        supplement: bool,
        #[serde(default)]
        mode: ReferenceMode,
    },
    Regenerate {
        turn: i64,
    },
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Delta {
        answer: i64,
        text: String,
    },
    Finished {
        answer: i64,
        error: Option<&'static str>,
    },
}

struct Active {
    document: i64,
    nonce: String,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Runs(Mutex<HashMap<i64, Active>>);

impl Runs {
    fn stop(&self, doc: i64, thread: i64, nonce: Option<&str>) -> Result<(), AppError> {
        let runs = self.0.lock().map_err(|_| AppError::Internal)?;
        if let Some(run) = runs.get(&thread)
            && run.document == doc
            && nonce.is_none_or(|key| key == run.nonce)
        {
            run.cancelled.store(true, Ordering::Release);
        }
        Ok(())
    }

    pub fn stop_document(&self, doc: i64) {
        if let Ok(runs) = self.0.lock() {
            for run in runs.values().filter(|run| run.document == doc) {
                run.cancelled.store(true, Ordering::Release);
            }
        }
    }
}

fn check_window(window: &WebviewWindow) -> Result<(), CommandError> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(AppError::Ai("chat_missing").into())
    }
}

#[tauri::command]
pub async fn companion_local(
    app: AppHandle,
    window: WebviewWindow,
    request: Local,
) -> Result<Value, CommandError> {
    check_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Local::Delete { document, thread } = &request {
            app.state::<Runs>().stop(*document, *thread, None)?;
        }
        app.state::<Storage>().with_connection(|db| match request {
            Local::List { document } => store::list(db, document),
            Local::Create { document } => Ok(json!(store::new(db, document)?)),
            Local::FullEstimate { document, question } => full::estimate(
                db,
                document,
                &question,
                &config::active(db)?.unwrap_or_default(),
            ),
            Local::Read {
                document,
                thread,
                before,
            } => store::history(db, document, thread, before),
            Local::Rename {
                document,
                thread,
                title,
            } => {
                store::rename(db, document, thread, &title)?;
                Ok(Value::Null)
            }
            Local::Delete { document, thread } => {
                store::delete(db, document, thread)?;
                Ok(Value::Null)
            }
        })
    })
    .await
    .map_err(|_| AppError::Internal)?
    .map_err(Into::into)
}

#[tauri::command]
pub async fn companion_stop(
    app: AppHandle,
    window: WebviewWindow,
    document: i64,
    thread: i64,
    nonce: String,
) -> Result<(), CommandError> {
    check_window(&window)?;
    app.state::<Runs>()
        .stop(document, thread, Some(&nonce))
        .map_err(Into::into)
}

#[tauri::command]
pub async fn companion_start(
    app: AppHandle,
    window: WebviewWindow,
    request: Start,
    events: Channel<Event>,
) -> Result<Value, CommandError> {
    check_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || start(app, request, events))
        .await
        .map_err(|_| AppError::Internal)?
        .map_err(Into::into)
}

fn start(app: AppHandle, request: Start, events: Channel<Event>) -> Result<Value, AppError> {
    if request.nonce.len() != 36
        || !request
            .nonce
            .bytes()
            .all(|c| c.is_ascii_hexdigit() || c == b'-')
    {
        return Err(AppError::Ai("chat_input"));
    }
    let thread = request.thread;
    let state = app.state::<Runs>();
    let mut runs = state.0.lock().map_err(|_| AppError::Internal)?;
    if runs.contains_key(&thread) || runs.len() >= 4 {
        return Err(AppError::Ai("chat_busy"));
    }
    let context_started = Instant::now();
    let (id, turn, profile, endpoint, key, messages) =
        app.state::<Storage>().with_connection(|db| {
            let tx = db.transaction()?;
            store::verify(&tx, request.document, thread)?;
            let profile = config::active(&tx)?.ok_or(AppError::Ai("ai_config"))?;
            let (endpoint, key) =
                client::authorize(&profile, None).map_err(|failure| AppError::Ai(failure.code))?;
            let (existing, question, citations, mode) = match request.action {
                SendAction::Send {
                    question,
                    mut citations,
                    supplement,
                    mode,
                } => {
                    let (title, pages) = store::document(&tx, request.document)?;
                    if !matches!(mode, ReferenceMode::Selected) {
                        citations.clear();
                    }
                    context::validate(&question, &mut citations, &title, pages, supplement)?;
                    if matches!(mode, ReferenceMode::Full) {
                        citations.push(full::reference(&tx, request.document)?);
                    }
                    (None, question, citations, mode)
                }
                SendAction::Regenerate { turn } => {
                    let (question, citations, mode) = store::last_question(&tx, thread, turn)?;
                    (Some(turn), question, citations, mode)
                }
            };
            let current = context::user_message(&question, &citations);
            let recent = store::recent(
                &tx,
                thread,
                existing.unwrap_or(i64::MAX),
                matches!(mode, ReferenceMode::Selected),
            )?;
            let messages = context::compose(&profile, current, recent)?;
            let estimated = context::estimated_input(&messages);
            if profile.chat_session_tokens.is_some() || profile.chat_session_cost.is_some() {
                let (input, output) = store::spent(&tx, thread)?;
                let input = input + estimated;
                let output = output + u64::from(profile.output_tokens);
                if profile
                    .chat_session_tokens
                    .is_some_and(|limit| input + output > limit)
                    || profile.chat_session_cost.is_some_and(|limit| {
                        profile.cost(input, output).is_none_or(|cost| cost > limit)
                    })
                {
                    return Err(AppError::Ai("chat_budget"));
                }
            }
            if key.as_ref().is_some_and(|key| {
                messages.iter().any(|message| {
                    message["content"]
                        .as_str()
                        .is_some_and(|text| text.contains(key))
                })
            }) {
                return Err(AppError::Ai("chat_secret"));
            }
            let turn = match existing {
                Some(turn) => turn,
                None => store::insert_turn(&tx, thread, &question, &citations, mode)?,
            };
            let id = store::insert_answer(
                &tx,
                thread,
                turn,
                &profile.model,
                context_started.elapsed().as_millis() as u64,
                estimated,
                profile.output_tokens,
            )?;
            tx.commit()?;
            Ok((id, turn, profile, endpoint, key, messages))
        })?;
    let cancelled = Arc::new(AtomicBool::new(false));
    runs.insert(
        thread,
        Active {
            document: request.document,
            nonce: request.nonce,
            cancelled: Arc::clone(&cancelled),
        },
    );
    drop(runs);
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let mut checkpoint = started
            .checked_sub(Duration::from_secs(1))
            .unwrap_or(started);
        let mut answer = String::new();
        let mut redactor = network::Redactor::new(key.as_deref());
        let mut emit = |text: String| {
            if cancelled.load(Ordering::Acquire) || text.is_empty() {
                return;
            }
            answer.push_str(&text);
            if checkpoint.elapsed() >= Duration::from_millis(250) {
                checkpoint = Instant::now();
                let _ = handle
                    .state::<Storage>()
                    .with_connection(|db| store::checkpoint(db, id, &answer));
            }
            if events.send(Event::Delta { answer: id, text }).is_err() {
                cancelled.store(true, Ordering::Release);
            }
        };
        let (usage, outcome) = network::send(
            &profile,
            &endpoint,
            key.as_deref(),
            messages,
            &cancelled,
            |text| emit(redactor.feed(text)),
        );
        emit(redactor.finish());
        let stopped = cancelled.load(Ordering::Acquire) || outcome == Err("chat_stopped");
        let (status, error) = match outcome {
            _ if stopped => ("stopped", None),
            Ok(()) if !answer.trim().is_empty() => ("complete", None),
            Ok(()) => ("failed", Some("chat_response")),
            Err(code) => ("failed", Some(code)),
        };
        let final_record = handle.state::<Storage>().with_connection(|db| {
            store::finish(
                db,
                id,
                store::Finished {
                    content: &answer,
                    state: status,
                    error,
                    usage,
                    cost: usage
                        .input
                        .zip(usage.output)
                        .and_then(|(input, output)| profile.cost(input, output)),
                    elapsed_ms: started.elapsed().as_millis() as u64,
                },
            )
        });
        if let Ok(mut runs) = handle.state::<Runs>().0.lock() {
            runs.remove(&thread);
        }
        let error = if final_record.is_ok() {
            error
        } else {
            Some("database_unavailable")
        };
        let _ = events.send(Event::Finished { answer: id, error });
    });
    Ok(json!({"answer":id,"turn":turn}))
}
