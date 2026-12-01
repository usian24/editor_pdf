use crate::pdf_engine::{
    DocumentInfo, EditableParagraph, ParagraphEditRequest, PdfEngineHandle, PdfError, RectPt,
};
use tauri::State;

#[tauri::command]
pub async fn extract_editable_paragraphs(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
) -> Result<Vec<EditableParagraph>, PdfError> {
    engine.extract_editable_paragraphs(doc_id, page_index).await
}

#[tauri::command]
pub async fn apply_paragraph_edit(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    edit: ParagraphEditRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.apply_paragraph_edit(doc_id, page_index, edit).await
}

#[tauri::command]
pub async fn apply_redactions(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    areas: Vec<RectPt>,
) -> Result<DocumentInfo, PdfError> {
    engine.apply_redactions(doc_id, page_index, areas).await
}
