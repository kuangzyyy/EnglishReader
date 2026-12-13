#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod companion;
mod demo;
mod dictionary;
mod error;
mod logging;
mod preferences;
mod storage;
mod translation;
mod vocabulary;

use storage::{AppPaths, Storage, imports::Imports};
use tauri::{DragDropEvent, Emitter, Manager, WindowEvent};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Imports::default())
        .manage(companion::Runs::default())
        .manage(vocabulary::Preview::default())
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                window.state::<vocabulary::Preview>().closed(window.label());
            }
            if window.label() == "main"
                && let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event
            {
                match window.state::<Imports>().enqueue(paths.clone()) {
                    Ok(count) => {
                        let _ = window.emit("library-drop", count);
                    }
                    Err(error) => tracing::warn!(%error, "could not queue native drop"),
                }
            }
        })
        .setup(|app| {
            let paths = AppPaths::new(app.path().app_local_data_dir()?);
            logging::init(&paths.logs);
            app.manage(dictionary::Dictionary::new(
                app.path().resource_dir()?.join("offline"),
            ));
            app.manage(Storage::new(paths));
            translation::launch(app.handle().clone());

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
        .invoke_handler(tauri::generate_handler![
            commands::storage_status,
            demo::demo_document,
            preferences::desktop_preferences,
            preferences::set_desktop_fullscreen,
            storage::backup::library_backup,
            translation::ai_request,
            companion::companion_local,
            companion::companion_start,
            companion::companion_stop,
            vocabulary::vocabulary_request,
            vocabulary::print::vocabulary_preview,
            vocabulary::print::vocabulary_print,
            dictionary::lookup_word,
            dictionary::pronounce_word,
            dictionary::word_double_click_ms,
            commands::parse_analysis,
            commands::export_analysis,
            commands::pick_documents,
            commands::next_import,
            commands::commit_import,
            commands::discard_import,
            commands::read_pdf_part,
            commands::list_documents,
            commands::open_document,
            commands::rename_document,
            commands::delete_document,
            commands::save_reading_progress,
            commands::save_reader_preferences,
            commands::read_local_translation,
            commands::add_bookmark,
            commands::delete_bookmark,
            commands::get_thumbnail,
            commands::save_thumbnail,
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 EnglishReader 桌面应用");
}
