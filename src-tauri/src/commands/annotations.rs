use crate::pdf_engine::{
    AnnotationDto, DocumentInfo, InkStrokeRequest, InsertImageFileRequest, InsertImageRequest,
    MarkupAnnotationRequest, PageImageDto, PdfEngineHandle, PdfError, ShapeRequest,
    StickyNoteRequest, UpdateImageTransformRequest,
};
use std::path::Path;
use tauri::State;

#[tauri::command]
pub async fn list_annotations(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
) -> Result<Vec<AnnotationDto>, PdfError> {
    engine.list_annotations(doc_id, page_index).await
}

#[tauri::command]
pub async fn add_markup_annotation(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    req: MarkupAnnotationRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.add_markup_annotation(doc_id, page_index, req).await
}

#[tauri::command]
pub async fn add_ink_stroke(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    req: InkStrokeRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.add_ink_stroke(doc_id, page_index, req).await
}

#[tauri::command]
pub async fn add_shape(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    req: ShapeRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.add_shape(doc_id, page_index, req).await
}

#[tauri::command]
pub async fn add_sticky_note(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    req: StickyNoteRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.add_sticky_note(doc_id, page_index, req).await
}

#[tauri::command]
pub async fn update_sticky_note(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    annot_index: u32,
    contents: String,
) -> Result<DocumentInfo, PdfError> {
    engine
        .update_sticky_note(doc_id, page_index, annot_index, contents)
        .await
}

#[tauri::command]
pub async fn delete_annotation(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    annot_index: u32,
) -> Result<DocumentInfo, PdfError> {
    engine
        .delete_annotation(doc_id, page_index, annot_index)
        .await
}

#[tauri::command]
pub async fn insert_image(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    req: InsertImageRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.insert_image(doc_id, page_index, req).await
}

#[tauri::command]
pub async fn insert_image_file(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    req: InsertImageFileRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.insert_image_file(doc_id, page_index, req).await
}

#[tauri::command]
pub async fn list_page_images(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
) -> Result<Vec<PageImageDto>, PdfError> {
    engine.list_page_images(doc_id, page_index).await
}

#[tauri::command]
pub async fn render_page_image_bitmap(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    object_index: u32,
) -> Result<tauri::ipc::Response, PdfError> {
    let frame = engine
        .render_image_bitmap(doc_id, page_index, object_index)
        .await?;
    Ok(tauri::ipc::Response::new(frame))
}

#[tauri::command]
pub async fn update_image_transform(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    req: UpdateImageTransformRequest,
) -> Result<DocumentInfo, PdfError> {
    engine.update_image_transform(doc_id, page_index, req).await
}

#[tauri::command]
pub async fn delete_page_object(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    object_index: u32,
) -> Result<DocumentInfo, PdfError> {
    engine
        .delete_page_object(doc_id, page_index, object_index)
        .await
}

#[tauri::command]
pub async fn set_image_z_order(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    object_index: u32,
    to_front: bool,
) -> Result<DocumentInfo, PdfError> {
    engine
        .set_image_z_order(doc_id, page_index, object_index, to_front)
        .await
}

#[tauri::command]
pub async fn remove_image_white_bg(
    engine: State<'_, PdfEngineHandle>,
    doc_id: String,
    page_index: u32,
    object_index: u32,
) -> Result<DocumentInfo, PdfError> {
    engine
        .remove_image_white_bg(doc_id, page_index, object_index)
        .await
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = chunk.get(1).copied().unwrap_or(0) as usize;
        let b2 = chunk.get(2).copied().unwrap_or(0) as usize;
        out.push(TABLE[b0 >> 2] as char);
        out.push(TABLE[((b0 & 0x03) << 4) | (b1 >> 4)] as char);
        out.push(if chunk.len() > 1 { TABLE[((b1 & 0x0f) << 2) | (b2 >> 6)] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[b2 & 0x3f] as char } else { '=' });
    }
    out
}

#[tauri::command]
pub async fn read_image_data_url(path: String) -> Result<String, PdfError> {
    let ext = Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "svg" | "svgz" => "image/svg+xml",
        "avif" => "image/avif",
        "webp" => "image/webp",
        "png" | "apng" => "image/png",
        "jpg" | "jpeg" | "jpe" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" | "dib" => "image/bmp",
        "ico" | "cur" => "image/x-icon",
        "heic" | "heif" => "image/heic",
        _ => return Err(PdfError::ImageEncode(format!("Formato de imagen no soportado: .{ext}"))),
    };
    let bytes = std::fs::read(&path).map_err(PdfError::Io)?;
    if bytes.len() > 25 * 1024 * 1024 {
        return Err(PdfError::ImageEncode("La imagen supera el límite de 25 MB".to_string()));
    }
    Ok(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}
