# Módulo 04: Anotaciones, Dibujo y Texto

## Propósito
Proveer herramientas visuales fluidas para marcar, comentar, dibujar y agregar contenido nuevo encima de las páginas PDF, cumpliendo con el estándar de anotaciones PDF.

## Herramientas incluidas
1. **Resaltado (*Highlight*), Subrayado y Tachado:** Basado en la selección de texto real del PDF o por área libre.
2. **Dibujo libre (*Ink*):** Trazos suaves en Canvas/SVG en el frontend (usando suavizado Bézier) que se guardan como anotaciones vectoriales `Ink` dentro del PDF.
3. **Formas geométricas:** Rectángulo, elipse, línea, flecha (con color de borde, relleno, opacidad y grosor configurables).
4. **Cuadro de texto (*FreeText*):** Insertar texto nuevo en cualquier parte de la página eligiendo fuente, tamaño, color y alineación.
5. **Notas adhesivas (*Sticky Notes*):** Icono de comentario desplegable con texto emergente.
6. **Insertar imágenes y sellos:** Pegar PNG/JPG con transparencia (ideal para sellos de "APROBADO", logos, etc.), redimensionables y rotables.

## Estrategia de fluidez (Frontend + Backend)
- Mientras el usuario dibuja o arrastra una forma, la interacción ocurre a 60+ FPS en la **capa Overlay (SVG/Canvas)** del frontend.
- Al soltar el ratón (o al guardar), la anotación se convierte a coordenadas PDF (origen abajo-izquierda en puntos `pt`) y se escribe en el documento vía PDFium.
- Todas las anotaciones deben poder seleccionarse, moverse, editarse y eliminarse posteriormente.

## Contratos IPC propuestos
- `list_annotations(doc_id: String, page_index: u32) -> Vec<AnnotationDto>`
- `upsert_annotation(doc_id: String, page_index: u32, annotation: AnnotationDto) -> String`
- `delete_annotation(doc_id: String, page_index: u32, annot_id: String) -> ()`
