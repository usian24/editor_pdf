# Módulo 08: Interfaz de Usuario (UI/UX) y Atajos

## Propósito
Ofrecer una interfaz limpia, rápida, familiar y sin distracciones que aproveche el rendimiento del backend en Rust.

## Estructura visual de la ventana
1. **Barra de pestañas superior:** Permite tener varios PDFs abiertos a la vez (arrastrar y soltar archivos `.pdf` directamente sobre la ventana para abrirlos).
2. **Barra de herramientas contextual (Ribbon compacto):**
   - Archivo: Abrir, Guardar, Guardar como, Imprimir, Exportar.
   - Modo: Mano (desplazar), Seleccionar texto, Editar contenido.
   - Anotar: Resaltar, Dibujo libre, Texto, Formas, Imagen/Firma.
   - Páginas: Rotar izq/der, Unir, Dividir.
3. **Panel lateral izquierdo (colapsable):**
   - Pestaña de **Miniaturas** de páginas (con drag & drop para reordenar).
   - Pestaña de **Marcadores** (índice del libro/documento).
   - Pestaña de **Anotaciones** (lista rápida para saltar a cualquier comentario).
4. **Área central (Viewport):**
   - Fondo neutro (gris oscuro en modo oscuro, gris suave en modo claro) con sombra sutil en cada página.
   - Barra flotante de búsqueda (`Ctrl+F`) con contador de resultados y navegación anterior/siguiente.
5. **Barra de estado inferior:**
   - Página actual (`3 / 42`) con salto directo al escribir el número.
   - Controles de zoom (`-`, `100%`, `+`, Ajustar al ancho, Ajustar a página).
   - Indicador de cambios sin guardar (`●`).

## Atajos de teclado esenciales
| Atajo | Acción |
| :--- | :--- |
| `Ctrl + O` | Abrir PDF |
| `Ctrl + S` / `Ctrl + Shift + S` | Guardar / Guardar como |
| `Ctrl + W` | Cerrar pestaña actual |
| `Ctrl + Z` / `Ctrl + Y` | Deshacer / Rehacer |
| `Ctrl + F` | Buscar texto |
| `Ctrl + +` / `Ctrl + -` / `Ctrl + Rueda` | Zoom in / Zoom out |
| `Ctrl + 0` | Ajustar a la página |
| `V` / `H` | Herramienta Selección / Mano |
| `Delete` | Eliminar anotación o página seleccionada |

## Temas y ligereza
- **Modo Claro y Modo Oscuro** mediante variables CSS puras (sin librerías pesadas de componentes).
- **Asociación de archivos en Windows:** Configurar `fileAssociations` en `tauri.conf.json` para que el usuario pueda hacer doble clic en cualquier `.pdf` de Windows y abrirlo con esta app.
