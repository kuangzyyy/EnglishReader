use tauri::{AppHandle, Manager};

use crate::{
    error::{AppError, CommandError},
    storage::{Storage, StorageStatus},
};

#[tauri::command]
pub async fn storage_status(app: AppHandle) -> Result<StorageStatus, CommandError> {
    Ok(
        tauri::async_runtime::spawn_blocking(move || app.state::<Storage>().status())
            .await
            .map_err(|_| AppError::Internal)??,
    )
}
