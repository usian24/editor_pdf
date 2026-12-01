# Módulo 07: Seguridad, Compresión y Exportación

## Propósito
Gestionar la protección de archivos PDF, reducir su tamaño en disco y exportarlos a otros formatos útiles.

## Funcionalidades
### 1. Seguridad y Permisos
- Abrir PDFs protegidos con contraseña de usuario.
- Proteger un PDF al guardar con:
  - Contraseña de apertura (*User Password*).
  - Contraseña de propietario (*Owner Password*) y restricciones (bloquear impresión, copia de texto o edición).
- Eliminar contraseña de un PDF (si el usuario conoce la contraseña actual).
- **Limpieza de metadatos:** Opción de borrar autor, software creador, historial y comentarios ocultos por privacidad.

### 2. Compresión y Optimización
- Reducir el peso de PDFs grandes (ej. escaneos):
  - Recomprimir imágenes incrustadas bajando DPI (ej. 150 DPI para pantalla o 72 DPI para web) y convirtiendo a JPEG/WebP optimizado.
  - Eliminar objetos huérfanos o no referenciados y comprimir flujos (*streams*).
- **Aplanar PDF (*Flatten*):** Convertir todas las anotaciones y formularios en contenido estático de la página para que nadie pueda alterarlos fácilmente.

### 3. Exportación e Impresión
- **Exportar páginas a imágenes:** PNG, JPG o WebP (con selector de DPI: 72, 150, 300).
- **Exportar texto:** Extraer todo el texto del PDF a `.txt` plano o `.md`.
- **Impresión nativa:** Enviar el documento al diálogo de impresión de Windows con ajuste de página y rango.

## Contratos IPC propuestos
- `export_pages_as_images(doc_id: String, pages: Vec<u32>, format: ImageFormat, dpi: u32, output_dir: String) -> Vec<String>`
- `compress_document(doc_id: String, preset: CompressionPreset, output_path: String) -> CompressionStats`
- `flatten_document(doc_id: String, output_path: String) -> ()`
- `set_document_security(doc_id: String, options: SecurityOptions, output_path: String) -> ()`
