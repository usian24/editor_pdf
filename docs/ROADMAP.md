# Hoja de Ruta (Roadmap de Desarrollo)

Construir un editor de PDF completo es mucho más manejable si se entrega valor usable desde la Fase 1.

## Fase 1: MVP — Visor Ultra Ligero y Rápido
- [x] Inicializar proyecto Tauri v2 + Vite + TypeScript.
- [x] Integrar `pdfium-render` + `pdfium.dll` en `src-tauri/bin/`.
- [x] Implementar Worker Thread de PDFium y Caché LRU.
- [x] Abrir PDF (botón, `Ctrl+O` o arrastrar archivo) y mostrar páginas con scroll virtualizado y zoom nítido.
- [x] Panel lateral de miniaturas y marcadores (*bookmarks*).
- [x] Búsqueda de texto (`Ctrl+F`) y selección/copia de texto.

## Fase 2: Manipulación de Páginas (Editor Estructural)
- [x] Rotar, eliminar y reordenar páginas (drag & drop en miniaturas).
- [x] Insertar páginas en blanco.
- [ ] Insertar imágenes como páginas.
- [x] Unir múltiples PDFs (*Merge*) y extraer páginas.
- [x] Guardado atómico (`Ctrl+S` / `Ctrl+Shift+S`).
- [x] Historial `Undo / Redo` completo.

## Fase 3: Anotaciones, Dibujo y Firmas Visuales
- [x] Capa Overlay SVG/Canvas sincronizada con el zoom de cada página.
- [x] Resaltador, subrayado y tachado sobre selección de texto.
- [x] Dibujo libre (*Ink*), formas (rectángulo, flecha, elipse) y cuadros de texto (*FreeText*).
- [x] Notas adhesivas e inserción de imágenes/firmas PNG.

## Fase 4: Formularios y Exportación
- [ ] Detección y rellenado interactivo de AcroForms (texto, checkbox, radio, select).
- [ ] Exportación de páginas a PNG/JPG/WebP e impresión nativa.
- [ ] Aplanado (*Flatten*) de anotaciones y formularios.

## Fase 5: Edición Avanzada, Seguridad y `.exe` Final
- [x] Edición fluida de texto existente por párrafos con *reflow*, *word-wrap* y *fallback* a fuentes Unicode de Windows.
- [x] Censura permanente (*Redaction*) en backend.
- [ ] Edición/reemplazo de imágenes existentes y OCR nativo de Windows para escaneos.
- [ ] Cifrado con contraseña, permisos y compresión de PDFs pesados.
- [ ] Asociación de archivos `.pdf` en Windows y compilación `--release` optimizada del `.exe` e instalador NSIS/MSI.
