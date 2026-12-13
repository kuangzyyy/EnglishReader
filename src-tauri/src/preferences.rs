use crate::{
    error::{AppError, CommandError},
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Clone, Copy, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Light,
    Dark,
    #[default]
    System,
}

#[derive(Serialize)]
pub struct Preferences {
    theme: Theme,
    tour: u8,
}

#[tauri::command]
pub async fn desktop_preferences(
    app: AppHandle,
    window: WebviewWindow,
    theme: Option<Theme>,
    tour: Option<u8>,
) -> Result<Preferences, CommandError> {
    if window.label() != "main" || tour.is_some_and(|step| step > 15) {
        return Err(AppError::InvalidDocument.into());
    }
    tauri::async_runtime::spawn_blocking(move || app.state::<Storage>().with_connection(|db| {
        use rusqlite::OptionalExtension;
        let tx = db.transaction()?;
        for (key, value) in [
            ("ui_theme", theme.and_then(|value| serde_json::to_string(&value).ok())),
            ("ui_tour_step", tour.map(|step| step.to_string())),
        ] {
            if let Some(value) = value {
                tx.execute("INSERT INTO app_metadata VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [key,&value])?;
            }
        }
        let fetch = |key: &str| tx.query_row("SELECT value FROM app_metadata WHERE key=?1", [key], |r| r.get::<_,String>(0)).optional();
        let theme = fetch("ui_theme")?.and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default();
        let previously_used: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM documents WHERE sha256<>'a3d2b0d197173a70b8cba5962f5edc231f43ea3765f08e96ae2ab7b0d09cc67b')",
            [], |r| r.get(0),
        )?;
        let tour = fetch("ui_tour_step")?.and_then(|raw| raw.parse().ok()).unwrap_or(if previously_used { 0 } else { 1 });
        tx.commit()?;
        Ok(Preferences { theme, tour })
    })).await.map_err(|_| AppError::Internal)?.map_err(Into::into)
}

#[tauri::command]
pub fn set_desktop_fullscreen(window: WebviewWindow, active: bool) -> Result<(), CommandError> {
    if window.label() != "main" {
        return Err(AppError::InvalidDocument.into());
    }
    window
        .set_fullscreen(active)
        .map_err(|_| AppError::Internal.into())
}
