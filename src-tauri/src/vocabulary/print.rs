use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tempfile::{Builder, TempDir};

use super::{choose_file, export::Sheet};
use crate::error::{AppError, CommandError};

const LABEL: &str = "vocabulary-print";
const PART_ROWS: usize = 128;
mod merge;

#[derive(Default)]
pub struct Preview(Mutex<Option<Session>>);

struct Session {
    sheet: Arc<Sheet>,
    pdf: Option<PdfExport>,
}

struct PdfExport {
    files: Arc<TempDir>,
    target: PathBuf,
    next: usize,
    busy: bool,
}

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
        *state = Some(Session {
            sheet: data,
            pdf: None,
        });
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
pub fn vocabulary_preview(
    window: WebviewWindow,
    part: usize,
    full: bool,
) -> Result<Chunk, CommandError> {
    authorized(&window)?;
    let preview = window.state::<Preview>();
    let state = preview.0.lock().map_err(|_| AppError::Internal)?;
    let sheet = &state
        .as_ref()
        .ok_or(AppError::Vocabulary("vocabulary_empty"))?
        .sheet;
    let parts = sheet.rows.len().div_ceil(PART_ROWS);
    if part >= parts {
        return Err(AppError::Vocabulary("vocabulary_print").into());
    }
    let rows = if full {
        sheet.rows.as_slice()
    } else {
        &sheet.rows[part * PART_ROWS..(part.saturating_add(1) * PART_ROWS).min(sheet.rows.len())]
    };
    Ok(Chunk {
        count: sheet.rows.len(),
        parts,
        rows: rows.to_vec(),
        notices: if full || part + 1 == parts {
            sheet.notices.clone()
        } else {
            Vec::new()
        },
    })
}

#[derive(Serialize)]
pub struct Chunk {
    count: usize,
    parts: usize,
    rows: Vec<Vec<String>>,
    notices: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Output {
    BeginPdf,
    PartPdf,
    FinishPdf,
    AbortPdf,
    Preview,
    System,
}

#[tauri::command]
pub async fn vocabulary_print(
    window: WebviewWindow,
    action: Output,
    part: Option<usize>,
) -> Result<bool, CommandError> {
    authorized(&window)?;
    #[cfg(windows)]
    return output(window, action, part).await.map_err(Into::into);
    #[cfg(not(windows))]
    {
        let _ = (action, part);
        Err(AppError::Vocabulary("vocabulary_print").into())
    }
}

#[cfg(windows)]
async fn output(
    window: WebviewWindow,
    action: Output,
    part: Option<usize>,
) -> Result<bool, AppError> {
    let preview = window.state::<Preview>();
    let error = || AppError::Vocabulary("vocabulary_print");
    match action {
        Output::BeginPdf => {
            let Some(target) = choose_file(window.clone(), "pdf").await? else {
                return Ok(false);
            };
            let path = target.parent().ok_or_else(error)?;
            let files = Arc::new(
                Builder::new()
                    .prefix(".englishreader-print-")
                    .tempdir_in(path)?,
            );
            let mut state = preview.0.lock().map_err(|_| AppError::Internal)?;
            let session = state.as_mut().ok_or_else(error)?;
            if session.pdf.is_some() {
                return Err(error());
            }
            session.pdf = Some(PdfExport {
                files,
                target,
                next: 0,
                busy: false,
            });
        }
        Output::PartPdf => {
            let number = part.ok_or_else(error)?;
            let files = {
                let mut state = preview.0.lock().map_err(|_| AppError::Internal)?;
                let session = state.as_mut().ok_or_else(error)?;
                let export = session.pdf.as_mut().ok_or_else(error)?;
                if export.busy
                    || export.next != number
                    || number >= session.sheet.rows.len().div_ceil(PART_ROWS)
                {
                    return Err(error());
                }
                export.busy = true;
                Arc::clone(&export.files)
            };
            let result =
                windows::pdf(window.clone(), files.path().join(format!("{number}.pdf"))).await;
            let mut state = preview.0.lock().map_err(|_| AppError::Internal)?;
            let export = state
                .as_mut()
                .and_then(|s| s.pdf.as_mut())
                .ok_or_else(error)?;
            if !Arc::ptr_eq(&files, &export.files) {
                return Err(error());
            }
            export.busy = false;
            result?;
            export.next += 1;
        }
        Output::FinishPdf => {
            let export = {
                let mut state = preview.0.lock().map_err(|_| AppError::Internal)?;
                let session = state.as_mut().ok_or_else(error)?;
                let export = session.pdf.as_ref().ok_or_else(error)?;
                if export.busy || export.next != session.sheet.rows.len().div_ceil(PART_ROWS) {
                    return Err(error());
                }
                session.pdf.take().ok_or_else(error)?
            };
            tauri::async_runtime::spawn_blocking(move || merge::save(export))
                .await
                .map_err(print_error)??;
        }
        Output::AbortPdf => {
            if let Some(session) = preview.0.lock().map_err(|_| AppError::Internal)?.as_mut() {
                session.pdf = None;
            }
        }
        Output::Preview | Output::System => windows::dialog(window.clone(), action).await?,
    }
    Ok(true)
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
    use tokio::sync::oneshot;
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, PrintToPdfCompletedHandler};

    use super::*;

    pub async fn pdf(window: WebviewWindow, path: PathBuf) -> Result<(), AppError> {
        let target: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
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
                        let web: ICoreWebView2_7 = webview.controller().CoreWebView2()?.cast()?;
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
        Ok(())
    }

    pub async fn dialog(window: WebviewWindow, action: Output) -> Result<(), AppError> {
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
                        let web: ICoreWebView2_16 = webview.controller().CoreWebView2()?.cast()?;
                        web.ShowPrintUI(kind)
                    })()
                };
                let _ = send.send(result.map_err(print_error));
            })
            .map_err(print_error)?;
        receive.await.map_err(print_error)??;
        Ok(())
    }
}
