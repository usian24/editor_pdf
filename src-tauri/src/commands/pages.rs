use crate::pdf_engine::{DocumentInfo, PdfEngineHandle, PdfError};
use tauri::State;

#[tauri::command]
pub async fn rotate_pages(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    pages: Vec<u32>,
    degrees: i16,
) -> Result<DocumentInfo, PdfError> {
    engine.rotate_pages(doc_id, pages, degrees).await
}

#[tauri::command]
pub async fn delete_pages(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    pages: Vec<u32>,
) -> Result<DocumentInfo, PdfError> {
    engine.delete_pages(doc_id, pages).await
}

#[tauri::command]
pub async fn insert_blank_page(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    at_index: u32,
    width_pt: f32,
    height_pt: f32,
) -> Result<DocumentInfo, PdfError> {
    engine
        .insert_blank_page(doc_id, at_index, width_pt, height_pt)
        .await
}

#[tauri::command]
pub async fn reorder_pages(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    from_index: u32,
    to_index: u32,
) -> Result<DocumentInfo, PdfError> {
    engine.reorder_pages(doc_id, from_index, to_index).await
}

#[tauri::command]
pub async fn extract_pages(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    pages: Vec<u32>,
    output_path: String,
) -> Result<(), PdfError> {
    engine.extract_pages(doc_id, pages, output_path).await
}

#[tauri::command]
pub async fn merge_documents(
    engine: State<'_, PdfEngineHandle>,
    paths: Vec<String>,
    output_path: String,
) -> Result<(), PdfError> {
    engine.merge_documents(paths, output_path).await
}

#[tauri::command]
pub async fn duplicate_page(
    engine: State<'_, PdfEngineHandle>,
    source_doc_id: String,
    source_index: u32,
    target_doc_id: String,
    target_index: u32,
) -> Result<DocumentInfo, PdfError> {
    engine
        .duplicate_page(source_doc_id, source_index, target_doc_id, target_index)
        .await
}

#[tauri::command]
pub async fn append_pdf(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    paths: Vec<String>,
    at_index: Option<u32>,
) -> Result<DocumentInfo, PdfError> {
    engine.append_pdf(doc_id, paths, at_index).await
}
