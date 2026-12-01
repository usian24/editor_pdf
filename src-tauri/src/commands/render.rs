use crate::pdf_engine::{PdfEngineHandle, PdfError, TextCharRect};
use tauri::ipc::Response;
use tauri::State;

#[tauri::command]
pub async fn render_page(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    width_px: u32,
) -> Result<Response, PdfError> {
    let png_bytes = engine.render_page(doc_id, page_index, width_px, false).await?;
    Ok(Response::new(png_bytes))
}

#[tauri::command]
pub async fn render_thumbnail(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    max_width: u32,
) -> Result<Response, PdfError> {
    let png_bytes = engine.render_page(doc_id, page_index, max_width, true).await?;
    Ok(Response::new(png_bytes))
}

#[tauri::command]
pub async fn get_page_text_layout(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
) -> Result<Vec<TextCharRect>, PdfError> {
    engine.get_page_text_layout(doc_id, page_index).await
}

#[tauri::command]
pub async fn render_page_excluding(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    width_px: u32,
    hidden_object_indices: Vec<u32>,
) -> Result<Response, PdfError> {
    let png_bytes = engine
        .render_page_excluding(doc_id, page_index, width_px, hidden_object_indices)
        .await?;
    Ok(Response::new(png_bytes))
}
