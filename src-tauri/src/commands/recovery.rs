use crate::pdf_engine::{recovery, types::RecoveryEntry, DocumentInfo, PdfEngineHandle, PdfError};
use tauri::State;

#[tauri::command]
pub async fn sync_recovery_snapshot(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
) -> Result<RecoveryEntry, PdfError> {
    engine.sync_recovery_snapshot(doc_id).await
}

#[tauri::command]
pub async fn list_recovery_entries() -> Result<Vec<RecoveryEntry>, PdfError> {
    recovery::list_entries()
}

#[tauri::command]
pub async fn open_recovery_entry(
    engine: State<'_, PdfEngineHandle>,
    recovery_id: String,
) -> Result<DocumentInfo, PdfError> {
    engine.open_recovery_entry(recovery_id).await
}

#[tauri::command]
pub async fn discard_recovery_entry(recovery_id: String) -> Result<(), PdfError> {
    recovery::remove_by_id(&recovery_id)
}

#[tauri::command]
pub async fn discard_recovery_by_path(original_path: String) -> Result<(), PdfError> {
    recovery::remove_by_original_path(&original_path)
}

#[tauri::command]
pub async fn clear_all_recovery_entries() -> Result<(), PdfError> {
    recovery::clear_all()
}
