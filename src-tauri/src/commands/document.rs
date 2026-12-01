use crate::pdf_engine::{BookmarkNode, DocumentInfo, PdfEngineHandle, PdfError, SearchMatch};
use tauri::State;

#[tauri::command]
pub async fn open_document(
    engine: State<'_, PdfEngineHandle>,
    path: String,
    password: Option<String>,
) -> Result<DocumentInfo, PdfError> {
    engine.open_document(path, password).await
}

#[tauri::command]
pub async fn close_document(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
) -> Result<(), PdfError> {
    engine.close_document(doc_id).await
}

#[tauri::command]
pub async fn save_document(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    target_path: Option<String>,
) -> Result<DocumentInfo, PdfError> {
    engine.save_document(doc_id, target_path).await
}

#[tauri::command]
pub async fn get_bookmarks(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
) -> Result<Vec<BookmarkNode>, PdfError> {
    engine.get_bookmarks(doc_id).await
}

#[tauri::command]
pub async fn search_text(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    query: String,
    case_sensitive: bool,
) -> Result<Vec<SearchMatch>, PdfError> {
    engine.search_text(doc_id, query, case_sensitive).await
}

#[tauri::command]
pub async fn undo_document(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
) -> Result<DocumentInfo, PdfError> {
    engine.undo_document(doc_id).await
}

#[tauri::command]
pub async fn redo_document(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
) -> Result<DocumentInfo, PdfError> {
    engine.redo_document(doc_id).await
}
