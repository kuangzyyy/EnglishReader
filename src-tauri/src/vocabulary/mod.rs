mod data;
mod export;
pub mod print;

use std::{path::PathBuf, sync::Arc};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::{
    dictionary::Dictionary,
    error::{AppError, CommandError},
    storage::Storage,
};

pub use print::Preview;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Request {
    List {
        filter: data::Filter,
        page: u32,
    },
    Ids {
        filter: data::Filter,
    },
    Status {
        keys: Vec<String>,
    },
    Set {
        key: String,
        display: String,
        saved: bool,
    },
    Delete {
        ids: Vec<i64>,
    },
    Export {
        filter: data::Filter,
        format: export::FormatKind,
        with_date: bool,
    },
    Preview {
        filter: data::Filter,
        with_date: bool,
    },
}

#[tauri::command]
pub async fn vocabulary_request(
    app: AppHandle,
    window: WebviewWindow,
    request: Request,
) -> Result<Value, CommandError> {
    if window.label() != "main" {
        return Err(AppError::Internal.into());
    }
    match request {
        Request::Export {
            filter,
            format,
            with_date,
        } => {
            let Some(path) = choose_file(window, format.extension()).await? else {
                return Ok(json!(false));
            };
            tauri::async_runtime::spawn_blocking(move || -> Result<Value, AppError> {
                let data = collect(&app, &filter, with_date)?;
                export::write(&path, format, &data)?;
                Ok(json!(true))
            })
            .await
            .map_err(|_| AppError::Internal)?
            .map_err(Into::into)
        }
        Request::Preview { filter, with_date } => {
            tauri::async_runtime::spawn_blocking(move || -> Result<Value, AppError> {
                let data = collect(&app, &filter, with_date)?;
                print::open(&app, Arc::new(data))?;
                Ok(Value::Null)
            })
            .await
            .map_err(|_| AppError::Internal)?
            .map_err(Into::into)
        }
        request => tauri::async_runtime::spawn_blocking(move || local(&app, request))
            .await
            .map_err(|_| AppError::Internal)?
            .map_err(Into::into),
    }
}

fn collect(app: &AppHandle, filter: &data::Filter, date: bool) -> Result<export::Sheet, AppError> {
    let dictionary = app.state::<Dictionary>().path();
    let words = app.state::<Storage>().with_connection(|db| {
        data::attach(db, &dictionary)?;
        data::words(db, filter, -1, 0)
    })?;
    if words.is_empty() {
        return Err(AppError::Vocabulary("vocabulary_empty"));
    }
    export::sheet(words, date, &dictionary)
}

fn local(app: &AppHandle, request: Request) -> Result<Value, AppError> {
    let dictionary = app.state::<Dictionary>().path();
    app.state::<Storage>().with_connection(|db| match request {
        Request::List { filter, page } => {
            data::attach(db, &dictionary)?;
            Ok(json!(data::page(db, &filter, page)?))
        }
        Request::Ids { filter } => {
            data::attach(db, &dictionary)?;
            Ok(json!(data::ids(db, &filter)?))
        }
        Request::Status { keys } => Ok(json!(data::status(db, keys)?)),
        Request::Set {
            key,
            display,
            saved,
        } => {
            data::set(db, &key, &display, saved)?;
            Ok(Value::Null)
        }
        Request::Delete { ids } => {
            data::delete(db, ids)?;
            Ok(Value::Null)
        }
        _ => Err(AppError::Internal),
    })
}

async fn choose_file(
    window: WebviewWindow,
    extension: &'static str,
) -> Result<Option<PathBuf>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("保存生词表")
            .set_file_name(format!("EnglishReader-生词表.{extension}"))
            .add_filter(extension.to_uppercase(), &[extension])
            .blocking_save_file()
            .map(|path| {
                path.into_path()
                    .map_err(|_| AppError::Vocabulary("vocabulary_export"))
            })
            .transpose()
    })
    .await
    .map_err(|_| AppError::Internal)?
}
