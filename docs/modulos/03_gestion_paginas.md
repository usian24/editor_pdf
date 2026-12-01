# Módulo 03: Gestión de Páginas

## Propósito
Permitir al usuario reorganizar, combinar, dividir y transformar la estructura de páginas de uno o varios PDFs.

## Funcionalidades
- **Miniaturas interactivas:** Panel lateral con vista previa rápida de todas las páginas y selección múltiple (`Ctrl+Click`, `Shift+Click`).
- **Reordenar (Drag & Drop):** Arrastrar páginas para cambiar su orden dentro del documento.
- **Rotar:** Rotación incremental de 90°, 180°, 270° por página o selección.
- **Eliminar:** Borrar páginas seleccionadas (con soporte para `Ctrl+Z` / Deshacer).
- **Insertar:**
  - Insertar página en blanco (A4, Carta, o igual a la página actual).
  - Insertar páginas desde otro archivo PDF.
  - Convertir imágenes (PNG, JPG, WebP) en nuevas páginas PDF.
- **Unir (Merge):** Combinar múltiples archivos PDF en uno solo eligiendo el orden.
- **Dividir (Split) / Extraer:**
  - Extraer un rango de páginas (ej. `1-5, 8, 12-15`) a un nuevo PDF.
  - Dividir un PDF cada N páginas en archivos separados.

## Contratos IPC propuestos
- `rotate_pages(doc_id: String, pages: Vec<u32>, degrees: i16) -> ()`
- `delete_pages(doc_id: String, pages: Vec<u32>) -> ()`
- `reorder_pages(doc_id: String, new_order: Vec<u32>) -> ()`
- `insert_blank_page(doc_id: String, at_index: u32, width_pt: f32, height_pt: f32) -> ()`
- `merge_documents(paths: Vec<String>, output_path: String) -> ()`
- `extract_pages(doc_id: String, pages: Vec<u32>, output_path: String) -> ()`
