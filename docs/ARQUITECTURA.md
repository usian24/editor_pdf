# Arquitectura del Sistema y Estructura de Carpetas

## 1. Visión general

La aplicación se divide en dos capas comunicadas por **Tauri IPC** (comandos asíncronos y eventos/streams binarios):

```mermaid
flowchart LR
    UI["Frontend (TypeScript + Canvas/HTML)"] <-->|Tauri IPC / Buffers| Core["Backend Rust (Tauri Commands)"]
    Core --> State["Gestor de Estado y Caché LRU"]
    Core --> Engine["Módulo Motor PDF (pdfium-render)"]
    Engine --> DLL["pdfium.dll (Motor C++ nativo)"]
    Core --> FS["Sistema de Archivos Windows"]
```

### Principios de diseño para mantenerla ligera
1. **El Frontend nunca parsea el PDF:** Solo recibe bitmaps/tiles renderizados o metadatos JSON (dimensiones de página, árbol de marcadores, lista de anotaciones).
2. **Renderizado bajo demanda (*Lazy Rendering*):** En un PDF de 500 páginas, solo se renderizan las páginas visibles en pantalla ± 2 páginas de buffer.
3. **Caché LRU en memoria:** Se mantiene un límite configurable de memoria (ej. 150 MB) para páginas ya renderizadas y miniaturas, liberando automáticamente las más antiguas.
4. **Cero copias innecesarias:** Las imágenes renderizadas se transfieren como bytes crudos (PNG/WebP/RGBA) usando `tauri::ipc::Response` para evitar la sobrecarga de Base64.
5. **Hilos dedicados:** PDFium no es *thread-safe* para llamadas concurrentes sobre el mismo documento; se encapsula en un *worker thread* dedicado en Rust con una cola de tareas priorizada (la página actual cancela trabajos pendientes de páginas fuera de vista).

---

## 2. Estructura de carpetas del proyecto

```text
EDITOR_PDF/
├── README.md
├── .gitignore
├── package.json                  # Scripts de frontend y Tauri CLI
├── tsconfig.json
├── vite.config.ts
├── docs/                         # Documentación y especificaciones
│   ├── ARQUITECTURA.md
│   ├── REQUISITOS_Y_ENTORNO.md
│   ├── ROADMAP.md
│   └── modulos/
│       ├── 01_motor_pdf.md
│       ├── 02_visor_renderizado.md
│       ├── 03_gestion_paginas.md
│       ├── 04_anotaciones_y_dibujo.md
│       ├── 05_formularios_y_firmas.md
│       ├── 06_edicion_contenido.md
│       ├── 07_seguridad_y_exportacion.md
│       └── 08_interfaz_usuario.md
├── src/                          # Frontend (TypeScript + CSS)
│   ├── main.ts                   # Punto de entrada UI
│   ├── styles/                   # Temas claro/oscuro y layout
│   ├── ipc/                      # Wrappers tipados hacia comandos Rust
│   ├── state/                    # Estado reactivo (documento activo, zoom, herramienta)
│   ├── viewer/                   # Viewport virtualizado, scroll, zoom, selección
│   ├── overlays/                 # Capa SVG/Canvas para dibujo libre, cajas y firmas
│   ├── panels/                   # Barra lateral (miniaturas, marcadores, propiedades)
│   └── toolbar/                  # Barra superior de herramientas y atajos
└── src-tauri/                    # Backend nativo en Rust
    ├── Cargo.toml                # Dependencias Rust + perfil release optimizado
    ├── tauri.conf.json           # Configuración de ventana, permisos y bundle .exe
    ├── capabilities/             # Permisos de Tauri v2 (fs, dialog)
    ├── bin/                      # Binarios nativos empaquetados (pdfium.dll)
    └── src/
        ├── main.rs               # Arranque de Tauri
        ├── lib.rs                # Registro de comandos y estado global
        ├── commands/             # Endpoints IPC expuestos al frontend
        │   ├── mod.rs
        │   ├── document.rs       # Abrir, cerrar, guardar, info
        │   ├── render.rs         # Renderizar página y miniaturas
        │   ├── pages.rs          # Unir, dividir, rotar, reordenar, eliminar
        │   ├── annotations.rs    # Crear, editar, borrar anotaciones
        │   ├── forms.rs          # Leer y escribir AcroForms
        │   └── security.rs       # Contraseñas, permisos, compresión
        └── pdf_engine/           # Capa pura de lógica PDF (desacoplada de Tauri)
            ├── mod.rs
            ├── worker.rs         # Hilo dedicado para PDFium + cola de prioridad
            ├── cache.rs          # Caché LRU de bitmaps
            ├── document.rs       # Apertura, guardado y metadatos
            ├── renderer.rs       # Rasterización a RGBA/PNG según DPI/zoom
            ├── page_ops.rs       # Manipulación estructural de páginas
            └── annotations.rs    # Lectura/escritura de objetos y anotaciones
```

---

## 3. Flujo de edición y guardado (Historial Undo/Redo)
- Cada operación estructural o de anotación se registra como un **comando reversible** en una pila `Undo/Redo`.
- Al editar, nunca se sobreescribe el archivo original automáticamente: se trabaja sobre el estado en memoria o un archivo temporal, y solo se escribe en disco al hacer **Guardar** (`Ctrl+S`) o **Guardar como** (`Ctrl+Shift+S`).
