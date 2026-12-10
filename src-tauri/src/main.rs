#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod error;
mod logging;
mod storage;

use storage::{AppPaths, Storage};
use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let paths = AppPaths::new(app.path().app_local_data_dir()?);
            logging::init(&paths.logs);
            app.manage(Storage::new(paths));

            let handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                match handle.state::<Storage>().status() {
                    Ok(status) => {
                        tracing::info!(version = status.schema_version, "storage initialized")
                    }
                    Err(error) => tracing::error!(%error, "storage initialization failed"),
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![commands::storage_status])
        .run(tauri::generate_context!())
        .expect("无法启动 EnglishReader 桌面应用");
}
