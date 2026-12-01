# Módulo 01: Motor PDF y Gestión de Documentos

## Propósito
Encapsular toda la interacción con `pdfium.dll` dentro de un módulo seguro, aislado y asíncrono en Rust, gestionando la apertura, cierre, múltiples pestañas y guardado de documentos.

## Responsabilidades
- Inicializar la librería dinámica `pdfium.dll` al arrancar la app (sin bloquear la ventana inicial).
- Mantener un **Worker Thread dedicado** que recibe comandos a través de un canal (`mpsc` / `crossbeam`), ya que PDFium requiere acceso secuencial por instancia.
- Gestionar múltiples documentos abiertos simultáneamente (identificados por `doc_id: String`).
- Extraer metadatos del documento: título, autor, número de páginas, tamaño de cada página (ancho/alto en puntos PDF), árbol de marcadores (*bookmarks/outline*) y estado de cifrado.
- Guardar cambios de forma segura (*atomic save*: escribir a un archivo temporal y reemplazar el destino solo si el guardado fue exitoso).

## Contratos IPC propuestos (Rust <-> Frontend)
- `open_document(path: String, password?: String) -> DocumentInfo`
- `close_document(doc_id: String) -> ()`
- `save_document(doc_id: String, target_path?: String) -> ()`
- `get_bookmarks(doc_id: String) -> Vec<BookmarkNode>`
- `search_text(doc_id: String, query: String, case_sensitive: bool) -> Vec<SearchMatch>`

## Criterios de calidad y rendimiento
- **Archivos corruptos o protegidos:** Manejar errores de contraseña incorrecta y PDFs parcialmente dañados devolviendo errores descriptivos al frontend sin cerrar la app.
- **Sin bloqueos de UI:** Abrir un PDF de 500 MB debe devolver el control a la interfaz en milisegundos y cargar las dimensiones de página de forma progresiva si es necesario.
