import "./styles/main.css";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  closeDocument,
  deletePages,
  extractPages,
  getBookmarks,
  insertBlankPage,
  mergeDocuments,
  openDocument,
  rotatePages,
  saveDocument,
  searchText,
} from "./ipc/pdfClient";
import { store, type TabSession } from "./state/appState";
import { PdfViewer } from "./viewer/PdfViewer";
import { SidebarPanel } from "./panels/Sidebar";

const appRoot = document.querySelector<HTMLDivElement>("#app")!;

appRoot.innerHTML = `
  <div class="app-shell">
    <header class="tab-bar" id="tabBar"></header>
    <nav class="ribbon-bar" id="ribbonBar">
      <div class="ribbon-groups">
        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnSidebar" title="Panel lateral">☰</button>
            <button class="btn primary" id="btnOpen" title="Abrir PDF (Ctrl+O)">Abrir</button>
            <button class="btn" id="btnSave" title="Guardar (Ctrl+S)">💾 Guardar</button>
            <button class="btn" id="btnSaveAs" title="Guardar como (Ctrl+Shift+S)">Guardar como</button>
          </div>
          <div class="ribbon-row">
            <button class="btn" id="btnSelect" title="Seleccionar texto (V)">↖ Seleccionar</button>
            <button class="btn" id="btnHand" title="Mano (H)">✋ Mano</button>
            <button class="btn" id="btnEditText" title="Editar texto en línea (E)">✎ Editar texto</button>
          </div>
          <div class="ribbon-label">Archivo y Modo</div>
        </div>

        <div class="ribbon-group" id="ribbonFontGroup">
          <div class="ribbon-row">
            <select class="ribbon-select" id="fmtFontFamily" title="Fuente" disabled style="width:128px;">
              <option value="Arial">Arial</option>
              <option value="Times New Roman">Times New Roman</option>
              <option value="Calibri">Calibri</option>
              <option value="Courier New">Courier New</option>
            </select>
            <select class="ribbon-select" id="fmtFontSize" title="Tamaño de fuente" disabled style="width:56px;">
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
            <button class="btn" id="fmtSizeUp" title="Aumentar tamaño" disabled>A▲</button>
            <button class="btn" id="fmtSizeDown" title="Reducir tamaño" disabled>A▼</button>
          </div>
          <div class="ribbon-row">
            <button class="btn" id="fmtBold" title="Negrita" disabled><b>N</b></button>
            <button class="btn" id="fmtItalic" title="Cursiva" disabled><i>K</i></button>
            <input type="color" class="ribbon-color" id="fmtColor" value="#000000" title="Color de texto" disabled />
            <button class="btn" id="fmtAlignLeft" title="Alinear a la izquierda" disabled>≡</button>
            <button class="btn" id="fmtAlignCenter" title="Centrar" disabled>≣</button>
            <button class="btn" id="fmtAlignRight" title="Alinear a la derecha" disabled>⫸</button>
          </div>
          <div class="ribbon-label">Fuente y Párrafo</div>
        </div>

        <div class="ribbon-group">
          <div class="ribbon-row">
            <button class="btn" id="btnRotateLeft" title="Rotar -90°">↺ Rotar</button>
            <button class="btn" id="btnRotateRight" title="Rotar +90°">↻ Rotar</button>
            <button class="btn" id="btnInsertBlank" title="Insertar página en blanco">+ Página</button>
            <button class="btn" id="btnDeletePage" title="Eliminar página actual">🗑 Eliminar</button>
          </div>
          <div class="ribbon-row">
            <button class="btn" id="btnExtract" title="Extraer página actual">↗ Extraer</button>
            <button class="btn" id="btnMerge" title="Unir PDFs">⊕ Unir PDFs</button>
            <button class="btn" id="btnSearch" title="Buscar texto (Ctrl+F)">🔍 Buscar</button>
          </div>
          <div class="ribbon-label">Páginas y Herramientas</div>
        </div>
      </div>

      <div class="ribbon-group" style="border-right:none;justify-content:center;">
        <button class="btn" id="btnTheme" title="Cambiar tema claro/oscuro">🌓 Tema</button>
      </div>
    </nav>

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
          <button class="btn" id="btnSearchPrev" title="Anterior">▲</button>
          <button class="btn" id="btnSearchNext" title="Siguiente">▼</button>
          <button class="btn" id="btnSearchClose" title="Cerrar">✕</button>
        </div>
        <div class="viewer-container" id="viewerContainer" style="flex:1;"></div>
        <div class="empty-state" id="emptyState">
          <h2>Editor PDF Ligero</h2>
          <p>Arrastra un archivo <strong>.pdf</strong> aquí o haz clic en abrir para comenzar a visualizar, buscar, reordenar, rotar, unir o extraer páginas.</p>
          <button class="btn primary" id="btnEmptyOpen">Abrir archivo PDF</button>
        </div>
      </section>
    </main>

    <footer class="status-bar">
      <span id="statusText">Listo</span>
      <div class="status-controls" id="statusControls" style="display:none;">
        <span>Página</span>
        <input class="page-input" id="pageInput" type="number" min="1" value="1" />
        <span id="pageTotal">/ 1</span>
        <div class="toolbar-sep"></div>
        <button class="btn" id="btnZoomOut" title="Alejar (Ctrl+-)">−</button>
        <span id="zoomLabel">100%</span>
        <button class="btn" id="btnZoomIn" title="Acercar (Ctrl++)">+</button>
        <button class="btn" id="btnFitWidth">Ajustar ancho</button>
        <button class="btn" id="btnFitPage">Ajustar página</button>
      </div>
    </footer>
  </div>
  <div class="toast" id="toast" style="display:none;"></div>
`;

const tabBar = document.getElementById("tabBar")!;
const workspace = document.getElementById("workspace")!;
const sidebarContent = document.getElementById("sidebarContent")!;
const viewerContainer = document.getElementById("viewerContainer")!;
const ribbonFontGroup = document.getElementById("ribbonFontGroup")!;
const emptyState = document.getElementById("emptyState")!;
const statusText = document.getElementById("statusText")!;
const statusControls = document.getElementById("statusControls")!;
const pageInput = document.getElementById("pageInput") as HTMLInputElement;
const pageTotal = document.getElementById("pageTotal")!;
const zoomLabel = document.getElementById("zoomLabel")!;
const searchBar = document.getElementById("searchBar")!;
const searchInput = document.getElementById("searchInput") as HTMLInputElement;
const searchCount = document.getElementById("searchCount")!;
const toastEl = document.getElementById("toast")!;

let toastTimer: number | null = null;
function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.style.display = "block";
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.style.display = "none";
  }, 3000);
}

const viewer = new PdfViewer(viewerContainer, ribbonFontGroup);
const sidebar = new SidebarPanel(
  sidebarContent,
  (pageIdx) => {
    viewer.scrollToPage(pageIdx);
    store.update((draft) => {
      const active = draft.tabs.find((t) => t.doc.docId === draft.activeTabId);
      if (active) active.currentPage = pageIdx;
    });
  },
  (updatedTab) => {
    viewer.render(updatedTab, store.get().toolMode);
  }
);

async function openPdfPath(path: string): Promise<void> {
  try {
    store.update((d) => {
      d.statusMessage = `Abriendo ${path}...`;
    });
    const doc = await openDocument(path);
    const bookmarks = await getBookmarks(doc.docId).catch(() => []);
    const session: TabSession = {
      doc,
      dirty: false,
      currentPage: 0,
      zoom: 1,
      fitMode: "fit-width",
      selectedPages: new Set([0]),
      bookmarks,
      searchQuery: "",
      searchMatches: [],
      activeMatchIndex: -1,
    };
    store.update((draft) => {
      draft.tabs.push(session);
      draft.activeTabId = doc.docId;
      draft.statusMessage = `${doc.fileName} (${doc.pageCount} páginas)`;
    });
  } catch (err) {
    const msg = String(err);
    if (msg.toLowerCase().includes("password")) {
      const pw = window.prompt("Este PDF está protegido. Ingresa la contraseña:");
      if (pw !== null) {
        try {
          const doc = await openDocument(path, pw);
          const bookmarks = await getBookmarks(doc.docId).catch(() => []);
          store.update((draft) => {
            draft.tabs.push({
              doc,
              dirty: false,
              currentPage: 0,
              zoom: 1,
              fitMode: "fit-width",
              selectedPages: new Set([0]),
              bookmarks,
              searchQuery: "",
              searchMatches: [],
              activeMatchIndex: -1,
            });
            draft.activeTabId = doc.docId;
            draft.statusMessage = `${doc.fileName} abierto`;
          });
          return;
        } catch (e2) {
          showToast(`Error al abrir PDF: ${String(e2)}`);
        }
      }
    } else {
      showToast(`Error al abrir PDF: ${msg}`);
    }
    store.update((d) => {
      d.statusMessage = "Error al abrir documento";
    });
  }
}

async function handleOpenDialog(): Promise<void> {
  const selected = await open({
    multiple: true,
    filters: [{ name: "Documentos PDF", extensions: ["pdf"] }],
  });
  if (!selected) return;
  const paths = Array.isArray(selected) ? selected : [selected];
  for (const p of paths) {
    await openPdfPath(p);
  }
}

async function handleSave(saveAs = false): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  let targetPath: string | undefined;
  if (saveAs) {
    const picked = await save({
      defaultPath: tab.doc.path,
      filters: [{ name: "Documento PDF", extensions: ["pdf"] }],
    });
    if (!picked) return;
    targetPath = picked;
  }
  try {
    const updated = await saveDocument(tab.doc.docId, targetPath);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = false;
      }
      draft.statusMessage = `Guardado: ${updated.fileName}`;
    });
    showToast("Documento guardado correctamente");
  } catch (err) {
    showToast(`Error al guardar: ${String(err)}`);
  }
}

async function handleCloseTab(docId: string): Promise<void> {
  const tab = store.get().tabs.find((t) => t.doc.docId === docId);
  if (tab?.dirty) {
    const ok = window.confirm(
      `"${tab.doc.fileName}" tiene cambios sin guardar. ¿Cerrar de todos modos?`
    );
    if (!ok) return;
  }
  await closeDocument(docId).catch(() => undefined);
  store.update((draft) => {
    const idx = draft.tabs.findIndex((t) => t.doc.docId === docId);
    if (idx !== -1) draft.tabs.splice(idx, 1);
    if (draft.activeTabId === docId) {
      draft.activeTabId = draft.tabs[Math.max(0, idx - 1)]?.doc.docId ?? null;
    }
  });
}

async function handleRotate(degrees: number): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  try {
    const updated = await rotatePages(tab.doc.docId, [tab.currentPage], degrees);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
      }
    });
  } catch (err) {
    showToast(`Error al rotar: ${String(err)}`);
  }
}

async function handleInsertBlank(): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  const curDim = tab.doc.pages[tab.currentPage] ?? { widthPt: 595, heightPt: 842 };
  try {
    const updated = await insertBlankPage(
      tab.doc.docId,
      tab.currentPage + 1,
      curDim.widthPt,
      curDim.heightPt
    );
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
      }
    });
    showToast("Página en blanco insertada");
  } catch (err) {
    showToast(`Error al insertar página: ${String(err)}`);
  }
}

async function handleDeleteCurrentPage(): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  if (tab.doc.pageCount <= 1) {
    showToast("No puedes eliminar la única página del documento");
    return;
  }
  try {
    const updated = await deletePages(tab.doc.docId, [tab.currentPage]);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
        t.currentPage = Math.min(t.currentPage, updated.pageCount - 1);
      }
    });
    showToast("Página eliminada");
  } catch (err) {
    showToast(`Error al eliminar página: ${String(err)}`);
  }
}

async function handleExtractCurrentPage(): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  const out = await save({
    defaultPath: `pagina-${tab.currentPage + 1}.pdf`,
    filters: [{ name: "Documento PDF", extensions: ["pdf"] }],
  });
  if (!out) return;
  try {
    await extractPages(tab.doc.docId, [tab.currentPage], out);
    showToast("Página extraída correctamente");
  } catch (err) {
    showToast(`Error al extraer página: ${String(err)}`);
  }
}

async function handleMergePdfs(): Promise<void> {
  const picked = await open({
    multiple: true,
    title: "Selecciona los PDFs a unir (en orden)",
    filters: [{ name: "Documentos PDF", extensions: ["pdf"] }],
  });
  if (!picked || !Array.isArray(picked) || picked.length < 2) {
    if (picked) showToast("Selecciona al menos 2 PDFs para unir");
    return;
  }
  const out = await save({
    defaultPath: "unido.pdf",
    filters: [{ name: "Documento PDF", extensions: ["pdf"] }],
  });
  if (!out) return;
  try {
    await mergeDocuments(picked, out);
    showToast("PDFs unidos correctamente");
    await openPdfPath(out);
  } catch (err) {
    showToast(`Error al unir PDFs: ${String(err)}`);
  }
}

async function runSearch(query: string): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  try {
    const matches = await searchText(tab.doc.docId, query, false);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.searchQuery = query;
        t.searchMatches = matches;
        t.activeMatchIndex = matches.length > 0 ? 0 : -1;
      }
    });
    if (matches.length > 0) {
      viewer.scrollToPage(matches[0].pageIndex);
    }
  } catch (err) {
    showToast(`Error al buscar: ${String(err)}`);
  }
}

function stepSearch(delta: number): void {
  const tab = store.getActiveTab();
  if (!tab || tab.searchMatches.length === 0) return;
  const total = tab.searchMatches.length;
  const next = (tab.activeMatchIndex + delta + total) % total;
  store.update((draft) => {
    const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
    if (t) t.activeMatchIndex = next;
  });
  viewer.scrollToPage(tab.searchMatches[next].pageIndex);
}

function renderUI(): void {
  const state = store.get();
  const activeTab = store.getActiveTab();
  const hasDoc = activeTab !== null;

  // Tabs
  tabBar.innerHTML = "";
  for (const tab of state.tabs) {
    const el = document.createElement("div");
    el.className = `tab-item ${tab.doc.docId === state.activeTabId ? "active" : ""}`;
    el.innerHTML = `
      <span class="tab-title" title="${tab.doc.path}">${tab.doc.fileName}</span>
      ${tab.dirty ? '<span class="tab-dirty">●</span>' : ""}
      <button class="tab-close" title="Cerrar">×</button>
    `;
    el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).classList.contains("tab-close")) {
        void handleCloseTab(tab.doc.docId);
        return;
      }
      store.update((d) => {
        d.activeTabId = tab.doc.docId;
      });
    });
    tabBar.appendChild(el);
  }

  // Toolbar states
  const docBtns = [
    "btnSave",
    "btnSaveAs",
    "btnRotateLeft",
    "btnRotateRight",
    "btnInsertBlank",
    "btnDeletePage",
    "btnExtract",
    "btnSearch",
    "btnEditText",
  ];
  for (const id of docBtns) {
    (document.getElementById(id) as HTMLButtonElement).disabled = !hasDoc;
  }

  document.getElementById("btnSelect")!.classList.toggle("active", state.toolMode === "select");
  document.getElementById("btnHand")!.classList.toggle("active", state.toolMode === "hand");
  document.getElementById("btnEditText")!.classList.toggle("active", state.toolMode === "edit-text");

  // Sidebar
  workspace.classList.toggle("sidebar-collapsed", !state.sidebarOpen);
  document
    .getElementById("tabThumbnails")!
    .classList.toggle("active", state.sidebarTab === "thumbnails");
  document
    .getElementById("tabBookmarks")!
    .classList.toggle("active", state.sidebarTab === "bookmarks");
  sidebar.render(activeTab, state.sidebarTab);

  // Viewport
  emptyState.style.display = hasDoc ? "none" : "block";
  viewerContainer.style.display = hasDoc ? "flex" : "none";
  viewer.render(activeTab, state.toolMode);

  // Search bar
  searchBar.style.display = state.searchOpen && hasDoc ? "flex" : "none";
  if (activeTab) {
    const totalMatches = activeTab.searchMatches.length;
    const currentMatch =
      totalMatches > 0 ? activeTab.activeMatchIndex + 1 : 0;
    searchCount.textContent = `${currentMatch} / ${totalMatches}`;
  }

  // Status bar
  statusText.textContent = state.statusMessage;
  statusControls.style.display = hasDoc ? "flex" : "none";
  if (activeTab) {
    pageInput.max = String(activeTab.doc.pageCount);
    pageInput.value = String(activeTab.currentPage + 1);
    pageTotal.textContent = `/ ${activeTab.doc.pageCount}`;
    zoomLabel.textContent = `${Math.round(activeTab.zoom * 100)}%`;
  }
}

store.subscribe(renderUI);
renderUI();

// Button bindings
document.getElementById("btnOpen")!.addEventListener("click", () => void handleOpenDialog());
document.getElementById("btnEmptyOpen")!.addEventListener("click", () => void handleOpenDialog());
document.getElementById("btnSave")!.addEventListener("click", () => void handleSave(false));
document.getElementById("btnSaveAs")!.addEventListener("click", () => void handleSave(true));
document.getElementById("btnRotateLeft")!.addEventListener("click", () => void handleRotate(-90));
document.getElementById("btnRotateRight")!.addEventListener("click", () => void handleRotate(90));
document.getElementById("btnInsertBlank")!.addEventListener("click", () => void handleInsertBlank());
document.getElementById("btnDeletePage")!.addEventListener("click", () => void handleDeleteCurrentPage());
document.getElementById("btnExtract")!.addEventListener("click", () => void handleExtractCurrentPage());
document.getElementById("btnMerge")!.addEventListener("click", () => void handleMergePdfs());

document.getElementById("btnSidebar")!.addEventListener("click", () => {
  store.update((d) => {
    d.sidebarOpen = !d.sidebarOpen;
  });
});

document.getElementById("tabThumbnails")!.addEventListener("click", () => {
  store.update((d) => {
    d.sidebarTab = "thumbnails";
  });
});

document.getElementById("tabBookmarks")!.addEventListener("click", () => {
  store.update((d) => {
    d.sidebarTab = "bookmarks";
  });
});

document.getElementById("btnSelect")!.addEventListener("click", () => {
  store.update((d) => {
    d.toolMode = "select";
  });
});

document.getElementById("btnHand")!.addEventListener("click", () => {
  store.update((d) => {
    d.toolMode = "hand";
  });
});

document.getElementById("btnEditText")!.addEventListener("click", () => {
  store.update((d) => {
    d.toolMode = "edit-text";
    d.statusMessage = "Modo Edición Fluida: haz clic sobre cualquier párrafo para editarlo";
  });
});

document.getElementById("btnTheme")!.addEventListener("click", () => {
  store.update((d) => {
    d.theme = d.theme === "dark" ? "light" : "dark";
  });
});

document.getElementById("btnSearch")!.addEventListener("click", () => {
  store.update((d) => {
    d.searchOpen = !d.searchOpen;
  });
  if (store.get().searchOpen) {
    searchInput.focus();
    searchInput.select();
  }
});

document.getElementById("btnSearchClose")!.addEventListener("click", () => {
  store.update((d) => {
    d.searchOpen = false;
    const t = d.tabs.find((x) => x.doc.docId === d.activeTabId);
    if (t) {
      t.searchMatches = [];
      t.activeMatchIndex = -1;
    }
  });
});

searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    void runSearch(searchInput.value);
  } else if (e.key === "Escape") {
    document.getElementById("btnSearchClose")!.click();
  }
});

document.getElementById("btnSearchPrev")!.addEventListener("click", () => stepSearch(-1));
document.getElementById("btnSearchNext")!.addEventListener("click", () => stepSearch(1));

pageInput.addEventListener("change", () => {
  const tab = store.getActiveTab();
  if (!tab) return;
  const target = Math.min(
    tab.doc.pageCount,
    Math.max(1, Number(pageInput.value) || 1)
  ) - 1;
  viewer.scrollToPage(target);
});

function setZoom(fn: (t: TabSession) => void): void {
  store.update((draft) => {
    const t = draft.tabs.find((x) => x.doc.docId === draft.activeTabId);
    if (t) fn(t);
  });
}

document.getElementById("btnZoomIn")!.addEventListener("click", () => {
  setZoom((t) => {
    t.fitMode = "custom";
    t.zoom = Math.min(5, +(t.zoom + 0.15).toFixed(2));
  });
});

document.getElementById("btnZoomOut")!.addEventListener("click", () => {
  setZoom((t) => {
    t.fitMode = "custom";
    t.zoom = Math.max(0.25, +(t.zoom - 0.15).toFixed(2));
  });
});

document.getElementById("btnFitWidth")!.addEventListener("click", () => {
  setZoom((t) => {
    t.fitMode = "fit-width";
  });
});

document.getElementById("btnFitPage")!.addEventListener("click", () => {
  setZoom((t) => {
    t.fitMode = "fit-page";
  });
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === "o") {
    e.preventDefault();
    void handleOpenDialog();
  } else if (ctrl && e.shiftKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void handleSave(true);
  } else if (ctrl && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void handleSave(false);
  } else if (ctrl && e.key.toLowerCase() === "f") {
    e.preventDefault();
    store.update((d) => {
      d.searchOpen = true;
    });
    searchInput.focus();
    searchInput.select();
  } else if (ctrl && e.key.toLowerCase() === "w") {
    e.preventDefault();
    const active = store.getActiveTab();
    if (active) void handleCloseTab(active.doc.docId);
  } else if (ctrl && (e.key === "+" || e.key === "=")) {
    e.preventDefault();
    document.getElementById("btnZoomIn")!.click();
  } else if (ctrl && e.key === "-") {
    e.preventDefault();
    document.getElementById("btnZoomOut")!.click();
  } else if (ctrl && e.key === "0") {
    e.preventDefault();
    document.getElementById("btnFitPage")!.click();
  } else if (!ctrl && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
    if (e.key.toLowerCase() === "v") {
      store.update((d) => {
        d.toolMode = "select";
      });
    } else if (e.key.toLowerCase() === "h") {
      store.update((d) => {
        d.toolMode = "hand";
      });
    } else if (e.key.toLowerCase() === "e" && store.getActiveTab()) {
      store.update((d) => {
        d.toolMode = "edit-text";
      });
    }
  }
});

// Drag & drop PDF files onto window
void getCurrentWebview().onDragDropEvent((event) => {
  if (event.payload.type === "drop") {
    for (const path of event.payload.paths) {
      if (path.toLowerCase().endsWith(".pdf")) {
        void openPdfPath(path);
      }
    }
  }
});
