use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PdfError {
    #[error("No se pudo cargar pdfium.dll: {0}")]
    LibraryLoad(String),

    #[error("Error al abrir el documento: {0}")]
    OpenFailed(String),

    #[error("Documento no encontrado: {0}")]
    DocumentNotFound(String),

    #[error("Índice de página fuera de rango: {0}")]
    InvalidPage(u32),

    #[error("Error de PDFium: {0}")]
    Pdfium(String),

    #[error("Error de entrada/salida: {0}")]
    Io(#[from] std::io::Error),

    #[error("Error al codificar imagen: {0}")]
    ImageEncode(String),

    #[error("Error interno del worker: {0}")]
    Worker(String),
}

impl Serialize for PdfError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageDimension {
    pub index: u32,
    pub width_pt: f32,
    pub height_pt: f32,
    pub rotation: i16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInfo {
    pub doc_id: String,
    pub path: String,
    pub file_name: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub page_count: u32,
    pub pages: Vec<PageDimension>,
    pub revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkNode {
    pub title: String,
    pub page_index: Option<u32>,
    pub children: Vec<BookmarkNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextCharRect {
    pub ch: String,
    /// Normalized coordinates [0..1] relative to top-left of rendered page
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub page_index: u32,
    pub snippet: String,
    pub rects: Vec<NormalizedRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedRect {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RectPt {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditableParagraph {
    pub id: String,
    pub object_indices: Vec<u32>,
    pub text: String,
    pub bounds_pt: RectPt,
    pub norm_bounds: NormalizedRect,
    pub max_width_pt: f32,
    pub font_size_pt: f32,
    pub line_height_pt: f32,
    pub font_name: String,
    pub is_bold: bool,
    pub is_italic: bool,
    pub color_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParagraphEditRequest {
    pub object_indices: Vec<u32>,
    pub new_text: String,
    pub bounds_pt: RectPt,
    pub max_width_pt: f32,
    pub font_size_pt: f32,
    pub line_height_pt: f32,
    pub font_name: String,
    pub is_bold: bool,
    pub is_italic: bool,
    pub color_hex: String,
    #[serde(default)]
    pub align: Option<String>,
}
