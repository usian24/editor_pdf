# Requisitos y Configuración del Entorno (Windows)

Para compilar y ejecutar este editor en Windows de forma ligera, necesitas preparar las siguientes herramientas.

## 1. Herramientas base
1. **Rust (rustup + cargo):**
   - Descarga `rustup-init.exe` desde [rustup.rs](https://rustup.rs/).
   - Durante la instalación, asegúrate de incluir **Visual Studio C++ Build Tools** (Desktop development with C++), necesario para compilar binarios nativos en Windows.
2. **Node.js (LTS v20+):**
   - Necesario únicamente en tiempo de desarrollo para Vite, TypeScript y el CLI de Tauri (`npm install`). El usuario final **no** necesitará Node.js para usar tu `.exe`.
3. **WebView2 Runtime:**
   - Ya viene preinstalado en Windows 10 (actualizado) y Windows 11. Tauri lo usa para renderizar la UI sin incluir un navegador completo dentro del `.exe`.

## 2. Motor PDFium (`pdfium.dll`)
`pdfium-render` enlaza dinámicamente (o bajo demanda) con `pdfium.dll` en tiempo de ejecución.

1. Descarga el binario precompilado oficial para Windows (`pdfium-win-x64.tgz`) desde:
   `https://github.com/bblanchon/pdfium-binaries/releases`
2. Extrae `bin/pdfium.dll` y colócalo en `src-tauri/bin/pdfium.dll`.
3. En `tauri.conf.json`, configura `bundle.resources` para que `pdfium.dll` se copie junto al `.exe` final al generar el instalador o ejecutable portable.

## 3. Crates de Rust principales (`src-tauri/Cargo.toml`)
- `tauri = "2"`
- `pdfium-render = "0.8"` (verificar última versión estable)
- `serde` y `serde_json` (serialización IPC)
- `lru` (caché de páginas renderizadas)
- `image` (codificación rápida a PNG/WebP o manipulación de firmas/imágenes)
- `thiserror` (manejo limpio de errores)

## 4. Optimización del `.exe` final (Tamaño mínimo)
En `src-tauri/Cargo.toml`, agrega el perfil de release para reducir drásticamente el tamaño del `.exe`:

```toml
[profile.release]
panic = "abort"
codegen-units = 1
lto = true
opt-level = "s"   # Optimizar para tamaño (o "3" para máxima velocidad)
strip = true      # Elimina símbolos de depuración del .exe
```

Con esto, el binario principal en Rust suele pesar entre **4 MB y 8 MB**.
