# Módulo 06: Edición Fluida de Contenido y Texto Existente

## Propósito
Permitir modificar, mover o eliminar texto e imágenes que ya forman parte del contenido nativo del PDF **de forma continua y fluida por párrafos (sin edición incómoda por bloques rotos)**, recalculando saltos de línea (*reflow*) y resolviendo fuentes embebidas incompletas automáticamente.

## Arquitectura de Edición Fluida (Text Flow + Reflow)
1. **Reconstrucción inteligente de párrafos (*Reflow Clustering*):**
   - Rust recorre los `PdfPageTextObject` de la página en orden visual (arriba → abajo, izquierda → derecha).
   - Agrupa fragmentos consecutivos en **líneas** (tolerancia vertical en puntos) y líneas en **párrafos continuos** (misma familia/tamaño aproximado de fuente, interlineado coherente y alineación similar), preservando el texto completo, bounding box del párrafo, tamaño de fuente, color RGBA, estilo (negrita/cursiva) y lista de IDs/índices de los objetos originales.
2. **Editor continuo superpuesto en vivo (*Live Word-Wrap Overlay*):**
   - Al activar el modo **Editar Texto** y hacer clic en cualquier frase, el frontend oculta visualmente la región original del párrafo (con el color de fondo muestreado o blanco) y abre un editor continuo editable (`contenteditable`) posicionado con precisión milimétrica sobre la caja del párrafo.
   - El usuario escribe, borra, pega o corrige letras de corrido con salto de línea automático (*word wrap*), sin notar fragmentos internos del PDF.
3. **Manejo automático de fuentes embebidas (*Font Matching & Fallback*):**
   - Si el PDF usó *font subsetting* y le faltan glifos que el usuario escribió (ej. `ñ`, acentos o letras nuevas), o al reescribir un párrafo modificado, Rust selecciona la fuente estándar o del sistema Windows equivalente (`Helvetica/Arial`, `Times New Roman`, `Courier`, etc.) o carga una fuente TrueType del sistema (`C:\Windows\Fonts\...`) para garantizar que ningún carácter aparezca como `□`.
4. **Reescritura atómica en PDFium:**
   - Al confirmar la edición, Rust elimina los objetos de texto originales pertenecientes a ese párrafo, calcula el *word-wrap* exacto línea por línea dentro del ancho del párrafo, y crea nuevos `PdfPageTextObject` en PDFium respetando posición, tamaño, interlineado y color.
5. **Censura / Redacción permanente (*Redaction*):**
   - Elimina realmente los objetos de texto/imagen subyacentes dentro del área marcada y dibuja el recuadro de censura antes de guardar.
6. **OCR nativo para PDFs escaneados *(Fase siguiente dentro del módulo)*:**
   - Integración con la API nativa de **Windows OCR** (`Windows.Media.Ocr`) para convertir páginas escaneadas (solo imagen) en texto editable sin añadir peso al `.exe`.

## Contratos IPC propuestos
- `extract_editable_paragraphs(doc_id: String, page_index: u32) -> Vec<EditableParagraph>`
- `apply_paragraph_edit(doc_id: String, page_index: u32, edit: ParagraphEditRequest) -> DocumentInfo`
- `get_page_objects(doc_id: String, page_index: u32) -> Vec<PageObjectSummary>`
- `apply_redactions(doc_id: String, page_index: u32, areas: Vec<RectPt>) -> DocumentInfo`

