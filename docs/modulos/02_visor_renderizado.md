# Módulo 02: Visor y Renderizado de Alto Rendimiento

## Propósito
Renderizar páginas PDF con nitidez perfecta a cualquier nivel de zoom (incluido HiDPI/Retina) manteniendo el consumo de RAM bajo control.

## Responsabilidades
- **Virtualización del Scroll:** El frontend calcula el alto total del documento usando las dimensiones en puntos de cada página y solo monta en el DOM/Canvas las páginas visibles en el viewport.
- **Renderizado por DPI dinámico:** Convertir el nivel de zoom del usuario + `window.devicePixelRatio` en la resolución exacta de píxeles solicitada a PDFium.
- **Renderizado por Tiles (mosaicos) en zoom alto:** Si el zoom supera el 200%, dividir la página en cuadrantes (ej. `512x512`) para no generar bitmaps gigantes en memoria.
- **Cola de prioridad con cancelación:** Si el usuario hace scroll rápido de la página 1 a la 80, cancelar las peticiones de renderizado de las páginas intermedias.
- **Caché LRU:** Guardar en Rust las últimas N páginas/miniaturas renderizadas para que volver atrás sea instantáneo.
- **Capa de texto invisible / Selección:** Extraer coordenadas de caracteres y palabras desde PDFium para permitir seleccionar, copiar (`Ctrl+C`) y resaltar texto nativamente.

## Contratos IPC propuestos
- `render_page(doc_id: String, page_index: u32, width_px: u32, height_px: u32) -> BinaryResponse`
- `render_thumbnail(doc_id: String, page_index: u32, max_width: u32) -> BinaryResponse`
- `get_page_text_layout(doc_id: String, page_index: u32) -> Vec<TextRect>`

## Modos de visualización soportados
- Página continua (scroll vertical).
- Página única.
- Vista a dos páginas (libro).
- Ajuste automático: Ajustar al ancho, Ajustar a la página, Zoom personalizado (25% – 800%).
