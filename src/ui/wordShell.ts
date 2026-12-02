import { icons } from "./icons";

const RECENT_STORAGE_KEY = "editor_pdf_recent_files_v1";

export interface RecentPdfEntry {
  path: string;
  fileName: string;
  lastOpened: number;
}

export function getRecentFiles(): RecentPdfEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordRecentFile(path: string, fileName: string): void {
  const existing = getRecentFiles().filter((r) => r.path !== path);
  existing.unshift({ path, fileName, lastOpened: Date.now() });
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(existing.slice(0, 12)));
  } catch {
    // ignore storage quota failures
  }
}

export function buildWordShellHtml(): string {
  return `
  <div class="app-shell">
    <header class="word-header" data-tauri-drag-region>
      <div class="header-left" data-tauri-drag-region>
        <div class="app-brand" data-tauri-drag-region>${icons.appLogo}<span>Scarlet PDF</span></div>
        <button class="btn icon-only" id="btnSave" title="Guardar (Ctrl+S)" disabled>${icons.save()}</button>
        <button class="btn icon-only" id="btnUndo" title="Deshacer (Ctrl+Z)" disabled>${icons.undo()}</button>
        <button class="btn icon-only" id="btnRedo" title="Rehacer (Ctrl+Y)" disabled>${icons.redo()}</button>
      </div>

      <div class="header-center" data-tauri-drag-region>
        <button class="doc-title-btn" id="btnDocTitle" title="Documento actual">
          <span class="doc-title-name" id="docTitleName">Scarlet PDF</span>
          <span class="doc-title-status" id="docTitleStatus"></span>
        </button>
        <div class="open-docs-menu" id="openDocsMenu" style="display:none;"></div>
      </div>

      <div class="header-right" data-tauri-drag-region>
        <button class="btn icon-only" id="btnSidebar" title="Mostrar u ocultar panel lateral">${icons.sidebar()}</button>
        <button class="btn icon-only" id="btnSearch" title="Buscar texto (Ctrl+F)" disabled>${icons.search()}</button>
        <div class="win-controls">
          <button class="win-btn" id="btnWinMin" title="Minimizar">${icons.winMinimize()}</button>
          <button class="win-btn" id="btnWinMax" title="Maximizar o restaurar">${icons.winMaximize()}</button>
          <button class="win-btn win-close" id="btnWinClose" title="Cerrar">${icons.winClose()}</button>
        </div>
      </div>
    </header>

    <nav class="ribbon-tabs">
      <button class="ribbon-tab-file" id="tabFile">Archivo</button>
      <button class="ribbon-tab-btn active" data-tab="home" id="tabHome">Inicio</button>
      <button class="ribbon-tab-btn" data-tab="insert" id="tabInsert">Insertar</button>
      <button class="ribbon-tab-btn" data-tab="draw" id="tabDraw">Dibujar</button>
      <button class="ribbon-tab-btn" data-tab="pages" id="tabPages">Páginas</button>
    </nav>

    <section class="ribbon-bar" id="ribbonBar">
      <!-- INICIO -->
      <div class="ribbon-section active" data-section="home">
        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnSelect" title="Seleccionar texto (V)">${icons.cursor()} Seleccionar</button>
            <button class="btn" id="btnHand" title="Mano (H)">${icons.hand()} Mano</button>
          </div>
          <div class="ribbon-row">
            <button class="btn" id="btnEditText" title="Editar texto en línea (E)" disabled>${icons.editText()} Editar texto</button>
          </div>
          <div class="ribbon-label">Modo</div>
        </div>

        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnCopyRich" title="Copiar con fuente y tamaño exactos (Ctrl+C)" disabled>${icons.copy()} Copiar estilo</button>
          </div>
          <div class="ribbon-row">
            <button class="btn" id="btnPasteRich" title="Pegar o duplicar exacto (Ctrl+V / Ctrl+D)" disabled>${icons.paste()} Pegar exacto</button>
          </div>
          <div class="ribbon-label">Portapapeles</div>
        </div>

        <div class="ribbon-group" id="ribbonFontGroup">
          <div class="ribbon-row">
            <select class="ribbon-select" id="fmtFontFamily" title="Fuente" disabled style="width:130px;">
              <option value="Arial">Arial</option>
              <option value="Arial Narrow">Arial Narrow</option>
              <option value="Calibri">Calibri</option>
              <option value="Verdana">Verdana</option>
              <option value="Tahoma">Tahoma</option>
              <option value="Segoe UI">Segoe UI</option>
              <option value="Trebuchet MS">Trebuchet MS</option>
              <option value="Georgia">Georgia</option>
              <option value="Times New Roman">Times New Roman</option>
              <option value="Courier New">Courier New</option>
            </select>
            <select class="ribbon-select" id="fmtFontSize" title="Tamaño" disabled style="width:58px;">
              <option value="8">8</option>
              <option value="9">9</option>
              <option value="10">10</option>
              <option value="11">11</option>
              <option value="12">12</option>
              <option value="14">14</option>
              <option value="16">16</option>
              <option value="18">18</option>
              <option value="20">20</option>
              <option value="22">22</option>
              <option value="24">24</option>
              <option value="28">28</option>
              <option value="36">36</option>
              <option value="48">48</option>
            </select>
            <button class="btn" id="fmtSizeUp" title="Aumentar tamaño" disabled>A+</button>
            <button class="btn" id="fmtSizeDown" title="Reducir tamaño" disabled>A-</button>
          </div>
          <div class="ribbon-row">
            <button class="btn" id="fmtBold" title="Negrita" disabled><b>N</b></button>
            <button class="btn" id="fmtItalic" title="Cursiva" disabled><i>K</i></button>
            <input type="color" class="ribbon-color" id="fmtColor" value="#000000" title="Color de texto" disabled />
            <button class="btn icon-only" id="fmtAlignLeft" title="Alinear a la izquierda" disabled>${icons.alignLeft()}</button>
            <button class="btn icon-only" id="fmtAlignCenter" title="Centrar" disabled>${icons.alignCenter()}</button>
            <button class="btn icon-only" id="fmtAlignRight" title="Alinear a la derecha" disabled>${icons.alignRight()}</button>
          </div>
          <div class="ribbon-label">Fuente y Párrafo</div>
        </div>
      </div>

      <!-- INSERTAR -->
      <div class="ribbon-section" data-section="insert">
        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnAddTitle" title="Insertar Título arrastrable" disabled>${icons.titleBox()} Título</button>
            <button class="btn" id="btnAddSubtitle" title="Insertar Subtítulo centrado" disabled>${icons.titleBox(13)} Subtítulo</button>
            <button class="btn" id="btnAddParagraph" title="Insertar Párrafo" disabled>${icons.paragraphBox()} Párrafo</button>
          </div>
          <div class="ribbon-label">Cuadros de texto</div>
        </div>

        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnInsertImage" title="Elegir e insertar imagen directamente en la página" disabled>${icons.image()} Insertar imagen</button>
            <button class="btn" id="btnSignature" title="Dibujar o insertar firma" disabled>${icons.signature()} Firma</button>
            <button class="btn" id="btnShapesInsert" title="Galería de figuras" disabled>${icons.shapes()} Formas ${icons.chevronDown(12)}</button>
            <button class="btn" id="btnStickyNote" title="Agregar nota adhesiva" disabled>${icons.note()} Nota adhesiva</button>
          </div>
          <div class="ribbon-label">Imágenes, Figuras y Firma</div>
        </div>

        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnInsertPdf" title="Insertar otro PDF dentro del documento abierto para editar sus hojas juntas" disabled>${icons.merge()} Insertar PDF</button>
          </div>
          <div class="ribbon-label">Anexar PDF</div>
        </div>
      </div>

      <!-- DIBUJAR -->
      <div class="ribbon-section" data-section="draw">
        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnHighlight" title="Resaltar texto o área" disabled>${icons.highlight()} Resaltar</button>
            <button class="btn" id="btnUnderline" title="Subrayar texto o área" disabled>${icons.underline()} Subrayar</button>
            <button class="btn" id="btnStrikeout" title="Tachar texto o área" disabled>${icons.strikeout()} Tachar</button>
          </div>
          <div class="ribbon-label">Marcado</div>
        </div>

        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnInk" title="Dibujo a mano alzada" disabled>${icons.ink()} Dibujo libre</button>
            <button class="btn" id="btnShapesDraw" title="Elegir figura geométrica" disabled>${icons.shapes()} Formas ${icons.chevronDown(12)}</button>
            <input type="color" class="ribbon-color" id="annotColor" value="#c81e32" title="Color de trazo / resaltado" disabled />
            <select class="ribbon-select" id="annotWidth" title="Grosor de trazo" disabled>
              <option value="1">1pt</option>
              <option value="2" selected>2pt</option>
              <option value="4">4pt</option>
              <option value="6">6pt</option>
            </select>
          </div>
          <div class="ribbon-label">Trazos y Figuras</div>
        </div>
      </div>

      <!-- PAGINAS -->
      <div class="ribbon-section" data-section="pages">
        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnRotateLeft" title="Rotar -90°" disabled>${icons.rotateLeft()} Rotar -90°</button>
            <button class="btn" id="btnRotateRight" title="Rotar +90°" disabled>${icons.rotateRight()} Rotar +90°</button>
            <button class="btn" id="btnInsertBlank" title="Insertar página en blanco" disabled>${icons.addPage()} Nueva página</button>
            <button class="btn" id="btnDuplicatePage" title="Duplicar la página actual como una copia editable" disabled>${icons.copy()} Duplicar hoja</button>
            <button class="btn" id="btnDeletePage" title="Eliminar página actual" disabled>${icons.trash()} Eliminar</button>
          </div>
          <div class="ribbon-label">Edición de páginas</div>
        </div>

        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnAppendPdf" title="Agregar hojas de otro PDF externo dentro de este documento" disabled>${icons.addPage()} Insertar otro PDF</button>
            <button class="btn" id="btnExtract" title="Extraer página actual" disabled>${icons.extract()} Extraer página</button>
            <button class="btn" id="btnMerge" title="Unir PDFs en un archivo nuevo independiente">${icons.merge()} Unir PDFs</button>
          </div>
          <div class="ribbon-label">Documentos</div>
        </div>
      </div>
    </section>

    <main class="workspace" id="workspace">
      <aside class="sidebar" id="sidebar">
        <div class="sidebar-tabs">
          <button class="sidebar-tab-btn active" id="tabThumbnails">Miniaturas</button>
          <button class="sidebar-tab-btn" id="tabBookmarks">Marcadores</button>
        </div>
        <div class="sidebar-content" id="sidebarContent"></div>
      </aside>

      <section style="position:relative; min-width:0; min-height:0; display:flex; flex-direction:column;">
        <div class="search-bar" id="searchBar" style="display:none;">
          <input id="searchInput" type="text" placeholder="Buscar en el PDF..." />
          <span class="search-count" id="searchCount">0 / 0</span>
          <button class="btn icon-only" id="btnSearchPrev" title="Anterior">${icons.chevronUp()}</button>
          <button class="btn icon-only" id="btnSearchNext" title="Siguiente">${icons.chevronDown()}</button>
          <button class="btn icon-only" id="btnSearchClose" title="Cerrar">${icons.closeX()}</button>
        </div>
        <div class="viewer-container" id="viewerContainer" style="flex:1;"></div>
      </section>
    </main>

    <footer class="status-bar">
      <span id="statusText">Listo</span>
      <div class="status-controls" id="statusControls" style="display:none;">
        <span>Página</span>
        <input class="page-input" id="pageInput" type="number" min="1" value="1" />
        <span id="pageTotal">/ 1</span>
        <div class="toolbar-sep"></div>
        <button class="btn icon-only" id="btnZoomOut" title="Alejar (Ctrl+-)">−</button>
        <span id="zoomLabel">100%</span>
        <button class="btn icon-only" id="btnZoomIn" title="Acercar (Ctrl++)">+</button>
        <button class="btn" id="btnFitWidth">Ajustar ancho</button>
        <button class="btn" id="btnFitPage">Ajustar página</button>
      </div>
    </footer>

    <!-- Word-style Backstage Start / Archivo Panel -->
    <div class="backstage-overlay" id="backstageView">
      <aside class="backstage-nav">
        <button class="backstage-nav-btn" id="bsBack" style="display:none;">${icons.backArrow()} Volver al PDF</button>
        <button class="backstage-nav-btn active" id="bsHome">${icons.home()} Inicio</button>
        <button class="backstage-nav-btn" id="bsOpen">${icons.open()} Abrir PDF</button>
        <div class="backstage-nav-sep"></div>
        <button class="backstage-nav-btn" id="bsSave" disabled>${icons.save()} Guardar</button>
        <button class="backstage-nav-btn" id="bsSaveAs" disabled>${icons.saveAs()} Guardar como</button>
        <button class="backstage-nav-btn" id="bsMerge">${icons.merge()} Unir PDFs</button>
        <div class="backstage-nav-sep"></div>
        <button class="backstage-nav-btn" id="bsCloseDoc" disabled>${icons.closeDoc()} Cerrar archivo</button>
      </aside>
      <div class="backstage-main">
        <div class="backstage-title" style="display:flex;align-items:center;gap:12px;">${icons.appLogoLarge}<span>Scarlet PDF · Inicio</span></div>
        <div class="backstage-cards">
          <button class="backstage-card" id="bsCardOpen">
            <span class="backstage-card-icon">${icons.open(22)}</span>
            <strong>Abrir archivo PDF</strong>
            <span>Explora tu PC o usa Ctrl+O</span>
          </button>
          <button class="backstage-card" id="bsCardMerge">
            <span class="backstage-card-icon">${icons.merge(22)}</span>
            <strong>Unir documentos PDF</strong>
            <span>Combina varios archivos en orden</span>
          </button>
        </div>
        <div class="backstage-drop-hint">
          También puedes arrastrar y soltar cualquier archivo <strong>.pdf</strong> directamente sobre la ventana.
        </div>
        <div class="backstage-recent-section">
          <h3>Documentos recientes y abiertos</h3>
          <div class="backstage-recent-list" id="bsRecentList"></div>
        </div>
      </div>
    </div>
  </div>
  <div class="shapes-gallery-popover" id="shapesGalleryPopover" style="display:none;">
    <div class="shapes-gallery-title">Figuras disponibles</div>
    <div class="shapes-gallery-grid">
      <button class="shape-tile" data-shape="rect">${icons.rect(18)}<span>Rectángulo</span></button>
      <button class="shape-tile" data-shape="ellipse">${icons.ellipse(18)}<span>Óvalo</span></button>
      <button class="shape-tile" data-shape="line">${icons.line(18)}<span>Línea</span></button>
      <button class="shape-tile" data-shape="arrow">${icons.arrow(18)}<span>Flecha</span></button>
      <button class="shape-tile" data-shape="triangle">${icons.triangle(18)}<span>Triángulo</span></button>
      <button class="shape-tile" data-shape="diamond">${icons.diamond(18)}<span>Rombo</span></button>
      <button class="shape-tile" data-shape="star">${icons.star(18)}<span>Estrella</span></button>
    </div>
  </div>
  <div class="toast" id="toast" style="display:none;"></div>
  `;
}
