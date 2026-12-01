# Módulo 05: Formularios y Firmas

## Propósito
Permitir rellenar formularios PDF estándar (AcroForms) y firmar documentos tanto de forma visual (firma manuscrita/imagen) como mediante firma digital criptográfica.

## Funcionalidades
### 1. Formularios interactivos (AcroForms)
- Detección automática de campos de formulario en cada página:
  - Campos de texto (una línea y multilínea).
  - Casillas de verificación (*Checkboxes*).
  - Botones de opción (*Radio buttons*).
  - Listas desplegables (*ComboBox / ListBox*).
- Resaltado visual opcional de campos editables ("Resaltar campos de formulario").
- Validación básica y guardado de los valores dentro del PDF (o aplanado opcional para que no se puedan editar después).

### 2. Firmas visuales rápidas
- **Dibujar firma:** Pad de firma con mouse o pantalla táctil (guardado en almacenamiento local como perfil reutilizable).
- **Subir imagen de firma:** Importar PNG con fondo transparente (o quitar fondo blanco automáticamente mediante umbral de luminancia).
- **Colocar y escalar:** Insertar la firma en cualquier página como objeto vectorial o imagen de alta resolución.

### 3. Firmas digitales (Certificados X.509 / `.pfx` / `.p12`) *(Fase avanzada)*
- Verificar si un PDF tiene firmas digitales existentes y mostrar su estado.
- Firmar criptográficamente un documento usando un certificado local `.pfx`/`.p12` (apoyándose en crates Rust como `lopdf` + `pkcs12`/`openssl` o `rustls`).

## Contratos IPC propuestos
- `get_form_fields(doc_id: String, page_index: u32) -> Vec<FormFieldDto>`
- `set_form_field_value(doc_id: String, field_id: String, value: FormValue) -> ()`
- `place_signature_image(doc_id: String, page_index: u32, rect: RectPt, image_bytes: Vec<u8>) -> ()`
