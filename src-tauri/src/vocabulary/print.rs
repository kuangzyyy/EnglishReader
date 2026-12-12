use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use super::{choose_file, export::Sheet};
use crate::error::{AppError, CommandError};

const LABEL: &str = "vocabulary-print";

#[derive(Default)]
pub struct Preview(Mutex<Option<Arc<Sheet>>>);

impl Preview {
    pub fn closed(&self, label: &str) {
        if label == LABEL
            && let Ok(mut state) = self.0.lock()
        {
            *state = None;
        }
    }
}

pub fn open(app: &AppHandle, data: Arc<Sheet>) -> Result<(), AppError> {
    let preview = app.state::<Preview>();
    {
        let mut state = preview.0.lock().map_err(|_| AppError::Internal)?;
        if state.is_some() {
            if let Some(window) = app.get_webview_window(LABEL) {
                let _ = window.set_focus();
            }
            return Err(AppError::Vocabulary("vocabulary_preview_open"));
        }
        *state = Some(data);
    }
    let window = WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("index.html#vocabulary-print".into()),
    )
    .title("生词表打印预览")
    .inner_size(940.0, 740.0)
    .min_inner_size(620.0, 420.0)
    .build();
    if let Err(error) = window {
        preview.closed(LABEL);
        return Err(print_error(error));
    }
    Ok(())
}

#[tauri::command]
pub fn vocabulary_preview(window: WebviewWindow) -> Result<Arc<Sheet>, CommandError> {
    authorized(&window)?;
    window
        .state::<Preview>()
        .0
        .lock()
        .map_err(|_| AppError::Internal)?
        .clone()
        .ok_or_else(|| AppError::Vocabulary("vocabulary_empty").into())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Output {
    Pdf,
    Preview,
    System,
}

#[tauri::command]
pub async fn vocabulary_print(window: WebviewWindow, action: Output) -> Result<bool, CommandError> {
    authorized(&window)?;
    #[cfg(windows)]
    return windows::output(window, action).await.map_err(Into::into);
    #[cfg(not(windows))]
    {
        let _ = action;
        Err(AppError::Vocabulary("vocabulary_print").into())
    }
}

fn authorized(window: &WebviewWindow) -> Result<(), CommandError> {
    if window.label() == LABEL {
        Ok(())
    } else {
        Err(AppError::Internal.into())
    }
}

fn print_error(error: impl std::fmt::Display) -> AppError {
    tracing::warn!(%error,"vocabulary print failed");
    AppError::Vocabulary("vocabulary_print")
}

#[cfg(windows)]
mod windows {
    use std::{
        os::windows::ffi::OsStrExt,
        sync::{Arc, Mutex},
    };

    use ::windows::core::{Interface, PCWSTR};
    use tempfile::Builder;
    use tokio::sync::oneshot;
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, PrintToPdfCompletedHandler};

    use super::*;

    pub async fn output(window: WebviewWindow, action: Output) -> Result<bool, AppError> {
        if let Output::Pdf = action {
            let Some(path) = choose_file(window.clone(), "pdf").await? else {
                return Ok(false);
            };
            let temporary = Builder::new()
                .prefix(".englishreader-export-")
                .suffix(".pdf")
                .tempfile_in(
                    path.parent()
                        .ok_or(AppError::Vocabulary("vocabulary_export"))?,
                )?
                .into_temp_path();
            let target: Vec<u16> = temporary.as_os_str().encode_wide().chain([0]).collect();
            let (send, receive) = oneshot::channel();
            let send = Arc::new(Mutex::new(Some(send)));
            window
                .with_webview(move |webview| {
                    let completed = Arc::clone(&send);
                    let handler =
                        PrintToPdfCompletedHandler::create(Box::new(move |status, success| {
                            let result = status.map_err(print_error).and_then(|()| {
                                if success {
                                    Ok(())
                                } else {
                                    Err(AppError::Vocabulary("vocabulary_print"))
                                }
                            });
                            if let Ok(mut sender) = completed.lock()
                                && let Some(sender) = sender.take()
                            {
                                let _ = sender.send(result);
                            }
                            Ok(())
                        }));
                    // Tauri dispatches this closure on the controller's COM/UI thread.
                    let started = unsafe {
                        (|| -> ::windows::core::Result<()> {
                            let web: ICoreWebView2_7 =
                                webview.controller().CoreWebView2()?.cast()?;
                            let env: ICoreWebView2Environment6 = webview.environment().cast()?;
                            let settings = env.CreatePrintSettings()?;
                            settings.SetPageWidth(210.0 / 25.4)?;
                            settings.SetPageHeight(297.0 / 25.4)?;
                            settings.SetShouldPrintHeaderAndFooter(false)?;
                            web.PrintToPdf(PCWSTR(target.as_ptr()), &settings, &handler)
                        })()
                    };
                    if let Err(error) = started
                        && let Ok(mut sender) = send.lock()
                        && let Some(sender) = sender.take()
                    {
                        let _ = sender.send(Err(print_error(error)));
                    }
                })
                .map_err(print_error)?;
            tokio::time::timeout(Duration::from_secs(300), receive)
                .await
                .map_err(print_error)?
                .map_err(print_error)??;
            temporary
                .persist(path)
                .map_err(|error| AppError::File(error.error))?;
        } else {
            let kind = if matches!(action, Output::System) {
                COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM
            } else {
                COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER
            };
            let (send, receive) = oneshot::channel();
            window
                .with_webview(move |webview| {
                    // Print UI requires the same apartment as the WebView2 controller.
                    let result = unsafe {
                        (|| -> ::windows::core::Result<()> {
                            let web: ICoreWebView2_16 =
                                webview.controller().CoreWebView2()?.cast()?;
                            web.ShowPrintUI(kind)
                        })()
                    };
                    let _ = send.send(result.map_err(print_error));
                })
                .map_err(print_error)?;
            receive.await.map_err(print_error)??;
        }
        Ok(true)
    }
}
