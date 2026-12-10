use tauri::{AppHandle, Manager, WebviewWindow, ipc::Response};
use tauri_plugin_dialog::DialogExt;

use crate::{
    error::{AppError, CommandError},
    storage::{
        Storage, StorageStatus,
        imports::{ImportCandidate, Imports, PdfMetadata, PdfSource},
        library::{self, Bookmark, Document, Position, Progress, ReadingDocument},
    },
};

#[tauri::command]
pub async fn storage_status(app: AppHandle) -> Result<StorageStatus, CommandError> {
    worker(app, |storage, _| storage.status()).await
}

async fn worker<T: Send + 'static>(
    app: AppHandle,
    operation: impl FnOnce(&Storage, &Imports) -> Result<T, AppError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        operation(&app.state::<Storage>(), &app.state::<Imports>())
    })
    .await
    .map_err(|_| AppError::Internal)?
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn pick_documents(app: AppHandle, window: WebviewWindow) -> Result<usize, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("导入 PDF")
            .add_filter("PDF 文档", &["pdf"])
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|path| path.into_path().ok())
            .collect();
        app.state::<Imports>().enqueue(paths)
    })
    .await
    .map_err(|_| AppError::Internal)?
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn next_import(app: AppHandle) -> Result<Option<ImportCandidate>, CommandError> {
    worker(app, |storage, imports| imports.stage_next(storage)).await
}

#[tauri::command]
pub async fn commit_import(
    app: AppHandle,
    ticket: u32,
    metadata: PdfMetadata,
) -> Result<bool, CommandError> {
    worker(app, move |storage, imports| {
        imports.commit(storage, ticket, metadata)
    })
    .await
}

#[tauri::command]
pub async fn discard_import(app: AppHandle, ticket: u32) -> Result<(), CommandError> {
    worker(app, move |_, imports| imports.discard(ticket)).await
}

#[tauri::command]
pub async fn read_pdf_part(
    app: AppHandle,
    source: PdfSource,
    offset: u64,
    length: usize,
) -> Result<Response, CommandError> {
    worker(app, move |storage, imports| {
        Ok(Response::new(
            imports.read(storage, source, offset, length)?,
        ))
    })
    .await
}

#[tauri::command]
pub async fn list_documents(app: AppHandle) -> Result<Vec<Document>, CommandError> {
    worker(app, |storage, _| library::list(storage)).await
}

#[tauri::command]
pub async fn open_document(app: AppHandle, id: i64) -> Result<ReadingDocument, CommandError> {
    worker(app, move |storage, _| library::open(storage, id)).await
}

#[tauri::command]
pub async fn rename_document(app: AppHandle, id: i64, title: String) -> Result<(), CommandError> {
    worker(app, move |storage, _| library::rename(storage, id, &title)).await
}

#[tauri::command]
pub async fn delete_document(app: AppHandle, id: i64) -> Result<(), CommandError> {
    worker(app, move |storage, _| library::delete(storage, id)).await
}

#[tauri::command]
pub async fn save_reading_progress(
    app: AppHandle,
    id: i64,
    progress: Progress,
) -> Result<(), CommandError> {
    worker(app, move |storage, _| {
        library::save_progress(storage, id, progress)
    })
    .await
}

#[tauri::command]
pub async fn add_bookmark(
    app: AppHandle,
    id: i64,
    position: Position,
    label: String,
) -> Result<Vec<Bookmark>, CommandError> {
    worker(app, move |storage, _| {
        library::add_bookmark(storage, id, position, &label)
    })
    .await
}

#[tauri::command]
pub async fn delete_bookmark(
    app: AppHandle,
    id: i64,
    bookmark: i64,
) -> Result<Vec<Bookmark>, CommandError> {
    worker(app, move |storage, _| {
        library::delete_bookmark(storage, id, bookmark)
    })
    .await
}

#[tauri::command]
pub async fn get_thumbnail(app: AppHandle, id: i64, page: u32) -> Result<Response, CommandError> {
    worker(app, move |storage, _| {
        Ok(Response::new(library::thumbnail(storage, id, page)?))
    })
    .await
}

#[tauri::command]
pub async fn save_thumbnail(
    app: AppHandle,
    id: i64,
    page: u32,
    png: Vec<u8>,
) -> Result<(), CommandError> {
    worker(app, move |storage, _| {
        library::save_thumbnail(storage, id, page, &png)
    })
    .await
}
