<div align="center">

<img src="src-tauri/icons/128x128@2x.png" alt="Scarlet PDF Logo" width="116" />

# Scarlet PDF

**Editor y visor de PDF nativo, ligero, 100% offline y de alto rendimiento para Windows**

[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8D8?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2021-C81E32?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PDFium](https://img.shields.io/badge/Engine-PDFium-0F172A?style=flat-square)](https://pdfium.googlesource.com/pdfium/)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=flat-square&logo=windows&logoColor=white)](#compilaci%C3%B3n-y-distribuci%C3%B3n)

</div>

---

**Scarlet PDF** (`editor-pdf`) es una aplicación de escritorio nativa para Windows construida con **Tauri v2 + Rust + PDFium + Vite/TypeScript**. Combina un visor rápido con caché en memoria, edición directa sobre texto existente en el documento, manipulación interactiva de imágenes/firmas, anotaciones vectoriales y gestión completa de páginas — todo procesado localmente en tu máquina sin enviar documentos a la nube.

> [!NOTE]
> **Ejecutable autocontenido e instalador único:** El binario de release (`editor-pdf.exe`) embebe internamente `pdfium.dll` (`include_bytes!`) para funcionar como ejecutable portable único, y también se distribuye empaquetado mediante **NSIS** (`Scarlet PDF_0.1.0_x64-setup.exe`) con acceso directo y asociación automática de archivos `.pdf`.

---

## Tabla de contenidos

- [Características principales](#caracter%C3%ADsticas-principales)
- [Arquitectura del sistema](#arquitectura-del-sistema)
- [Estructura del proyecto](#estructura-del-proyecto)
- [Referencia de comandos IPC (Tauri)](#referencia-de-comandos-ipc-tauri)
- [Atajos de teclado](#atajos-de-teclado)
- [Requisitos y desarrollo local](#requisitos-y-desarrollo-local)
- [Compilación y distribución](#compilaci%C3%B3n-y-distribuci%C3%B3n)
- [Documentación adicional](#documentaci%C3%B3n-adicional)

---

## Características principales

### 1. Edición directa de texto estilo Canva / Word
- **Detección inteligente de bloques y tablas:** `text_reflow.rs` agrupa segmentos de texto respetando separaciones reales en tablas (`in_table_cell`) y detectando líneas individuales vs. párrafos multilínea.
- **Edición inline transparente sin saltos visuales:** Haz doble clic sobre cualquier texto del documento para editar directamente encima con enmascarado de fondo muestreado del canvas (`0 ms`).
- **Selección precisa letra por letra:**
  - En modo **Seleccionar (`V`)**, capa continua `.pdf-text-layer` (`user-select: text`) para seleccionar y copiar texto nativamente, preservando metadatos ricos de fuente, tamaño, negrita, cursiva y color.
  - En modo **Editar texto (`E`)**, arrastre directo sobre párrafos con vista previa ajustada a `lineNormRects` que mantiene el rango exacto seleccionado al soltar el clic (`setSelectionRange`), además de selección libre dentro del editor sin bordes que estorben.
- **Caja de edición estilizada y manipulable:**
  - Marco continuo redondeado (`2.5px`) en color escarlata con esquinas circulares para **escalar proporcionalmente caja y tamaño de fuente** en tiempo real, y manijas laterales para reajustar el ancho de salto de línea.
  - Clic en los bordes de la caja para seleccionarla completa: pulsa **`Supr` / `Delete`** o **`Backspace`** para borrar todo el contenido del bloque, o muévela con las flechas del teclado.
- **Presets rápidos y portapapeles de estilo:** Inserta **Título**, **Subtítulo** o **Párrafo** listos para arrastrar, y usa **`Ctrl+C` / `Ctrl+V` / `Ctrl+D`** para clonar bloques conservando 100% tipografía, tamaño, negrita, cursiva y color.

### 2. Imágenes y firmas interactivas
- **Inserción directa en un clic:** Selector nativo compatible con **27 formatos** (`png`, `jpg`, `jpeg`, `jpe`, `jfif`, `webp`, `bmp`, `dib`, `gif`, `tif`, `tiff`, `ico`, `cur`, `tga`, `qoi`, `pnm`, `pbm`, `pgm`, `ppm`, `pam`, `dds`, `hdr`, `exr`, `svg`, `svgz`, `avif`, `apng`), con decodificación nativa en Rust (`image 0.25`) y rasterizado en canvas para `svg`/`avif`/`apng`.
- **Panel de firma digital (`SignatureModal.ts`):** Dibuja tu firma en lienzo HTML5 o carga una imagen existente con eliminación automática opcional de fondo blanco (`alpha = 0` para píxeles claros).
- **Manipulación directa sobre la página (`ImageLayer.ts`):**
  - Arrastra cualquier imagen o firma directamente para moverla (con vista previa en tiempo real sin pestañas flotantes).
  - Escala proporcionalmente desde cualquiera de sus 4 esquinas circulares.
  - Pulsa **`Supr` / `Delete`** para eliminarla, o usa **clic derecho** para abrir el menú contextual:
    - **Traer al frente** (`object_index` al final del flujo)
    - **Enviar al fondo** (`object_index = 0`, detrás del texto y tablas preservando el orden relativo del resto de objetos)
    - **Quitar fondo blanco**
    - **Eliminar imagen**

### 3. Anotaciones, dibujo libre y figuras geométricas
- **Marcado de texto y áreas:** Resaltado, subrayado y tachado (`add_markup_annotation`).
- **Trazos a mano alzada y notas adhesivas:** Dibujo libre (`add_ink_stroke`) y notas comentables con posicionamiento en página (`add_sticky_note` / `update_sticky_note`).
- **Galería de formas (`Formas ▾`):** Rectángulo, Óvalo, Línea, Flecha, Triángulo, Rombo y Estrella (`add_shape`) con color de trazo, opacidad y grosor configurables (`1pt` a `6pt`).

### 4. Visor de alto rendimiento y gestión de páginas
- **Renderizado bajo demanda y sin bloqueos:** Hilo worker dedicado para PDFium (`pdfium-worker`) comunicado por canales `tokio::sync::oneshot` e `mpsc` sin saturar el hilo de UI.
- **Frames RGBA sin compresión PNG intermedia + Caché LRU de `150 MB`:** Entrega buffers binarios crudos `[width_le, height_le, ...rgba]` directamente al `<canvas>` e invalida únicamente las páginas/documentos modificados.
- **Panel lateral (`Sidebar.ts`):** Miniaturas cargadas perezosamente con `IntersectionObserver`, reordenamiento de páginas por *drag & drop*, tarjeta `+ Agregar hoja` al final (y también al pie del visor principal), copiar/pegar/duplicar hojas conservando su contenido editable (`Ctrl+C`, `Ctrl+V`, `Ctrl+D` o clic derecho), y árbol de marcadores interactivo.
- **Operaciones de documento:** Rotar (`-90°` / `+90°`), insertar página en blanco al final o después de la hoja actual, duplicar página editable, insertar otro PDF dentro del documento abierto (`Insertar PDF` / `Insertar otro PDF`), eliminar páginas, extraer página actual a un nuevo PDF y unir múltiples PDFs.

### 5. Historial universal (`Ctrl+Z` / `Ctrl+Y`) y UI Word-Style
- **Interfaz limpia sin barra nativa redundante:** Ventana *frameless* (`decorations: false`) con controles de ventana integrados, Ribbon organizado en **Archivo** (*Backstage* con recientes y arrastrar/soltar `.pdf`), **Inicio**, **Insertar**, **Dibujar** y **Páginas**, y tema **Blanco y Escarlata** (con soporte de tema oscuro).
- **Undo / Redo consistente:** Todas las mutaciones de contenido, imágenes, anotaciones y páginas pasan por `mutate_with_undo` (pila de hasta **25 estados** en memoria).
- **Guardado atómico:** Escribe a un archivo temporal `.tmp`, cierra el handle actual de PDFium en Windows, reemplaza el destino de forma segura y reabre el documento actualizado.

---

## Arquitectura del sistema

PDFium (`FPDF_*`) no es *thread-safe* para llamadas concurrentes arbitrarias sobre un mismo documento. Para garantizar estabilidad absoluta y cero bloqueos en la interfaz, **Scarlet PDF** aísla todas las operaciones PDF en un único hilo worker propietario (`pdfium-worker`), mientras la UI gestiona capas sincronizadas sobre cada página.

```mermaid
flowchart TB
    subgraph UI["Frontend · Vite + TypeScript (WebView2)"]
        Shell["wordShell.ts / main.ts\nRibbon, Backstage, Atajos, Estado"]
        Viewer["PdfViewer.ts\nSlots, Lazy Observer, Edición Inline"]
        ImgLayer["ImageLayer.ts\nHitboxes, Escalado, Menú Contextual"]
        Annot["AnnotationOverlay.ts\nDibujo libre, Formas, Notas"]
        IPC_FE["pdfClient.ts\ninvoke() IPC Tipado"]

        Shell --> Viewer
        Viewer --> ImgLayer
        Viewer --> Annot
        Shell --> IPC_FE
        Viewer --> IPC_FE
        ImgLayer --> IPC_FE
        Annot --> IPC_FE
    end

    subgraph Rust["Backend · Tauri v2 + Rust"]
        Cmds["commands/*\ndocument · render · pages · content · annotations"]
        Handle["PdfEngineHandle\nAsync Bridge (mpsc + oneshot)"]
        Worker["worker.rs (Hilo pdfium-worker)\nOpenDocs + Undo/Redo Stacks"]
        Cache["cache.rs\nLRU 150 MB"]
        Reflow["text_reflow.rs\nPárrafos, Tablas, Reflujo"]
        AnnBE["annotations.rs\nFormas, Imágenes, Z-Order"]
        PDFium["PDFium C++ (pdfium.dll)\nEmbebido vía include_bytes!"]

        Cmds --> Handle
        Handle --> Worker
        Worker --> Cache
        Worker --> Reflow
        Worker --> AnnBE
        Reflow --> PDFium
        AnnBE --> PDFium
        Worker --> PDFium
    end

    IPC_FE <-->|"Tauri IPC"| Cmds
```

### Ciclo de arranque autocontenido de `pdfium.dll`
En Windows, `init_pdfium()` ([worker.rs](src-tauri/src/pdf_engine/worker.rs)) busca primero `pdfium.dll` junto al ejecutable, en `bin/` o en el directorio actual. Si no existe (por ejemplo, al ejecutar `editor-pdf.exe` suelto en el Escritorio), extrae automáticamente la copia embebida dentro del `.exe` hacia `%LOCALAPPDATA%\ScarletPDF\runtime\pdfium.dll` (verificando su tamaño esperado antes de escribir) y la enlaza en caliente.

---

## Estructura del proyecto

```text
d:\EDITOR_PDF
├── index.html                        # Punto de entrada HTML de Vite
├── package.json                      # Dependencias Tauri v2, Vite y TypeScript
├── tsconfig.json                     # Configuración estricta de TypeScript
├── src/
│   ├── main.ts                       # Arranque, Ribbon, Backstage, atajos y drag & drop
│   ├── state/appState.ts             # Store reactivo global (tabs, modo, estilos, tema)
│   ├── ipc/pdfClient.ts              # Contratos DTO y wrappers invoke() hacia Rust
│   ├── ui/
│   │   ├── icons.ts                  # Iconografía SVG y foxLogoSvg() unificado
│   │   └── wordShell.ts              # Estructura HTML de cabecera, Ribbon y Backstage
│   ├── panels/
│   │   └── Sidebar.ts                # Miniaturas con drag-reorder y árbol de marcadores
│   ├── viewer/
│   │   ├── PdfViewer.ts              # Visor paginado, capa de texto y edición inline
│   │   ├── ImageLayer.ts             # Selección, movimiento, escala y orden Z de imágenes
│   │   ├── AnnotationOverlay.ts      # Capa SVG/DOM de formas, tinta y notas
│   │   └── SignatureModal.ts         # Modal de firma digital y formatos de imagen
│   └── styles/main.css               # Diseño Blanco & Escarlata y estilos de cajas/menús
├── src-tauri/
│   ├── build.rs                      # tauri_build + rerun-if-changed sobre iconos
│   ├── Cargo.toml                    # Crates Rust y perfil release optimizado (opt-level = "s", LTO)
│   ├── tauri.conf.json               # Ventana frameless, asociación .pdf, NSIS installerIcon
│   ├── capabilities/default.json     # Permisos Tauri v2 (dialog, fs, window)
│   ├── bin/pdfium.dll                # Binario nativo de PDFium x64
│   ├── icons/                        # Iconos desktop (.ico/.icns/.png), Android e iOS
│   └── src/
│       ├── main.rs / lib.rs          # Inicialización Tauri y registro de comandos IPC
│       ├── commands/                 # Endpoints IPC (document, render, pages, content, annotations, recovery)
│       └── pdf_engine/               # Motor (worker, cache, recovery, types, text_reflow, annotations)
└── docs/                             # Especificación técnica extendida y roadmap por módulos
```

---

## Referencia de comandos IPC (Tauri)

Todos los comandos registrados en `tauri::generate_handler!` ([src-tauri/src/lib.rs](src-tauri/src/lib.rs)):

| Módulo | Comandos disponibles |
| :--- | :--- |
| **`document`** | `open_document`, `close_document`, `save_document`, `get_bookmarks`, `search_text`, `undo_document`, `redo_document` |
| **`render`** | `render_page`, `render_page_excluding`, `render_thumbnail`, `get_page_text_layout` |
| **`pages`** | `rotate_pages`, `delete_pages`, `insert_blank_page`, `duplicate_page`, `reorder_pages`, `extract_pages`, `merge_documents`, `append_pdf` |
| **`content`** | `extract_editable_paragraphs`, `apply_paragraph_edit`, `add_text_box`, `move_paragraph`, `apply_redactions` |
| **`annotations`** | `list_annotations`, `add_markup_annotation`, `add_ink_stroke`, `add_shape`, `add_sticky_note`, `update_sticky_note`, `delete_annotation`, `insert_image`, `insert_image_file`, `list_page_images`, `update_image_transform`, `delete_page_object`, `set_image_z_order`, `remove_image_white_bg`, `read_image_data_url` |
| **`recovery`** | `sync_recovery_snapshot`, `list_recovery_entries`, `open_recovery_entry`, `discard_recovery_entry`, `discard_recovery_by_path`, `clear_all_recovery_entries` |

---

## Atajos de teclado

| Atajo | Acción |
| :--- | :--- |
| **`Ctrl + O`** | Abrir documento PDF |
| **`Ctrl + S`** / **`Ctrl + Shift + S`** | Guardar / Guardar como |
| **`Ctrl + F`** | Buscar texto en el documento |
| **`Ctrl + Z`** / **`Ctrl + Y`** (o **`Ctrl + Shift + Z`**) | Deshacer / Rehacer cambios en el documento |
| **`Ctrl + C`** / **`Ctrl + V`** / **`Ctrl + D`** | Copiar texto con estilo o copiar/pegar/duplicar página entera editable (cuando el panel Miniaturas tiene el foco) |
| **`Ctrl + W`** | Cerrar pestaña activa |
| **`Ctrl + +`** / **`Ctrl + -`** / **`Ctrl + 0`** (o **`Ctrl + Rueda`**) | Acercar, alejar o ajustar página |
| **`V`** / **`H`** / **`E`** *(fuera de edición)* | Cambiar a **Seleccionar**, **Mano** o **Editar texto** |
| **`Supr` / `Delete` / `Backspace`** *(con borde o imagen seleccionada)* | Eliminar completamente la caja de texto o la imagen seleccionada |
| **`Flechas` / `Shift + Flechas`** *(con borde o imagen seleccionada)* | Mover con precisión (`1-2px` o `10px`) |
| **`Enter`** *(línea simple)* / **`Ctrl + Enter`** / **`Esc`** | Aplicar edición o cancelar edición/herramienta activa |

---

## Requisitos y desarrollo local

### Prerrequisitos (Windows x64)
1. **Node.js** `18+` y `npm`
2. **Rust toolchain (`rustup`, `cargo`, MSVC Build Tools)** estable para `x86_64-pc-windows-msvc`
3. **WebView2 Runtime** (incluido por defecto en Windows 11 y mayoría de Windows 10)
4. **`src-tauri/bin/pdfium.dll`** presente en `src-tauri/bin/` (ya incluido en este repositorio; en caso de actualizarlo, descargar la compilación `win-x64` desde [`bblanchon/pdfium-binaries`](https://github.com/bblanchon/pdfium-binaries/releases))

### Comandos de desarrollo y tests

```powershell
# 1. Instalar dependencias frontend
npm install

# 2. Lanzar la app en modo desarrollo (Vite + Tauri hot-reload)
npm run tauri dev

# 3. Verificar tipos TypeScript y bundle Vite
npm run build

# 4. Ejecutar tests unitarios del motor Rust + PDFium
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

---

## Compilación y distribución

```powershell
# Generar ejecutable portable autocontenido + instalador NSIS
npx tauri build
```

Al finalizar se generan ambos entregables en `src-tauri/target/release/`:

| Artefacto | Ruta | Descripción |
| :--- | :--- | :--- |
| **Instalador único NSIS** | `src-tauri/target/release/bundle/nsis/Scarlet PDF_0.1.0_x64-setup.exe` | Instalador comprimido para Windows con icono personalizado, acceso directo y asociación de `.pdf`. |
| **Ejecutable portable único** | `src-tauri/target/release/editor-pdf.exe` | Binario optimizado (`opt-level = "s"`, `lto = true`, `strip = true`) con `pdfium.dll` embebido; funciona ejecutándolo directamente en cualquier carpeta. |

> [!TIP]
> Si modificas los vectores del logotipo en [src/ui/icons.ts](src/ui/icons.ts), regenera los activos nativos ejecutando `npx tauri icon <ruta-al-png-1024px>`. El archivo [src-tauri/build.rs](src-tauri/build.rs) vigila `icons/icon.ico` y los PNGs para que Cargo recompile automáticamente el recurso embebido del `.exe`.

---

## Documentación adicional

Consulta los documentos de diseño y especificación técnica en `docs/`:

- [Requisitos y configuración del entorno](docs/REQUISITOS_Y_ENTORNO.md)
- [Arquitectura del sistema y carpetas](docs/ARQUITECTURA.md)
- [Hoja de ruta (Roadmap por fases)](docs/ROADMAP.md)
- Módulos técnicos:
  - [01 - Motor PDF y Gestión de Documentos](docs/modulos/01_motor_pdf.md)
  - [02 - Visor y Renderizado de Alto Rendimiento](docs/modulos/02_visor_renderizado.md)
  - [03 - Gestión de Páginas](docs/modulos/03_gestion_paginas.md)
  - [04 - Anotaciones, Dibujo y Texto](docs/modulos/04_anotaciones_y_dibujo.md)
  - [05 - Formularios y Firmas](docs/modulos/05_formularios_y_firmas.md)
  - [06 - Edición de Contenido y Texto Existente](docs/modulos/06_edicion_contenido.md)
  - [07 - Seguridad, Compresión y Exportación](docs/modulos/07_seguridad_y_exportacion.md)
  - [08 - Interfaz de Usuario (UI/UX) y Atajos](docs/modulos/08_interfaz_usuario.md)
