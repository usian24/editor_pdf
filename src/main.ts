import "./styles/main.css";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  appendPdf,
  clearAllRecoveryEntries,
  closeDocument,
  deletePages,
  discardRecoveryByPath,
  discardRecoveryEntry,
  extractPages,
  getBookmarks,
  insertBlankPage,
  insertImage,
  insertImageFile,
  listRecoveryEntries,
  mergeDocuments,
  openDocument,
  openRecoveryEntry,
  readImageDataUrl,
  redoDocument,
  rotatePages,
  saveDocument,
  searchText,
  syncRecoverySnapshot,
  undoDocument,
  type RecoveryEntry,
} from "./ipc/pdfClient";
import { icons } from "./ui/icons";
import { confirmUnsavedCloseModal, showCrashRecoveryModal } from "./ui/recoveryModals";
import { buildWordShellHtml, getRecentFiles, recordRecentFile } from "./ui/wordShell";
import { store, type RibbonSection, type RichCopiedText, type TabSession, type ToolMode } from "./state/appState";
import { applyMarkupToDomSelection, isAnnotationTool, isShapeTool } from "./viewer/AnnotationOverlay";
import { PdfViewer } from "./viewer/PdfViewer";
import {
  ALL_IMAGE_EXTENSIONS,
  openSignaturePadModal,
  rasterizeDataUrlToPngBytes,
} from "./viewer/SignatureModal";
import { SidebarPanel } from "./panels/Sidebar";

const appRoot = document.querySelector<HTMLDivElement>("#app")!;

appRoot.innerHTML = buildWordShellHtml();

const workspace = document.getElementById("workspace")!;
const sidebarContent = document.getElementById("sidebarContent")!;
const viewerContainer = document.getElementById("viewerContainer")!;
const ribbonFontGroup = document.getElementById("ribbonFontGroup")!;
const statusText = document.getElementById("statusText")!;
const statusControls = document.getElementById("statusControls")!;
const pageInput = document.getElementById("pageInput") as HTMLInputElement;
const pageTotal = document.getElementById("pageTotal")!;
const zoomLabel = document.getElementById("zoomLabel")!;
const searchBar = document.getElementById("searchBar")!;
const searchInput = document.getElementById("searchInput") as HTMLInputElement;
const searchCount = document.getElementById("searchCount")!;
const toastEl = document.getElementById("toast")!;
const backstageView = document.getElementById("backstageView")!;
const bsBack = document.getElementById("bsBack") as HTMLButtonElement;
const bsSave = document.getElementById("bsSave") as HTMLButtonElement;
const bsSaveAs = document.getElementById("bsSaveAs") as HTMLButtonElement;
const bsCloseDoc = document.getElementById("bsCloseDoc") as HTMLButtonElement;
const bsRecentList = document.getElementById("bsRecentList")!;
const btnDocTitle = document.getElementById("btnDocTitle")!;
const docTitleName = document.getElementById("docTitleName")!;
const docTitleStatus = document.getElementById("docTitleStatus")!;
const openDocsMenu = document.getElementById("openDocsMenu")!;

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
const sidebar = new SidebarPanel(sidebarContent, {
  onJumpToPage: (pageIdx) => {
    viewer.scrollToPage(pageIdx);
    store.update((draft) => {
      const active = draft.tabs.find((t) => t.doc.docId === draft.activeTabId);
      if (active) active.currentPage = pageIdx;
    });
  },
  onDocUpdated: (updatedTab, jumpToPage) => {
    viewer.render(updatedTab, store.get().toolMode);
    if (typeof jumpToPage === "number") {
      window.setTimeout(() => viewer.scrollToPage(jumpToPage), 30);
    }
  },
  onAppendExternalPdfAt: (atIndex) => {
    void handleAppendExternalPdf(atIndex);
  },
  onToast: (msg) => showToast(msg),
});

viewer.setOnAddBlankAtEnd(() => {
  const tab = store.getActiveTab();
  if (!tab) return;
  void sidebar.insertBlankAt(tab.doc.pageCount);
});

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
    recordRecentFile(doc.path, doc.fileName);
    store.update((draft) => {
      draft.tabs.push(session);
      draft.activeTabId = doc.docId;
      draft.backstageOpen = false;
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
          recordRecentFile(doc.path, doc.fileName);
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
            draft.backstageOpen = false;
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

const syncedRecoveryRev = new Map<string, number>();
let recoveryDebounceTimer: number | null = null;
let allowWindowClose = false;
let closePromptActive = false;

async function syncDirtyTabsToRecoveryCache(): Promise<void> {
  const dirtyTabs = store.get().tabs.filter(
    (t) => t.dirty && syncedRecoveryRev.get(t.doc.docId) !== t.doc.revision
  );
  for (const t of dirtyTabs) {
    try {
      await syncRecoverySnapshot(t.doc.docId);
      syncedRecoveryRev.set(t.doc.docId, t.doc.revision);
    } catch (err) {
      console.warn("Recovery sync error:", err);
    }
  }
}

function scheduleRecoverySync(): void {
  const hasUnsynced = store
    .get()
    .tabs.some((t) => t.dirty && syncedRecoveryRev.get(t.doc.docId) !== t.doc.revision);
  if (!hasUnsynced) return;
  if (recoveryDebounceTimer !== null) {
    window.clearTimeout(recoveryDebounceTimer);
  }
  recoveryDebounceTimer = window.setTimeout(() => {
    recoveryDebounceTimer = null;
    void syncDirtyTabsToRecoveryCache();
  }, 1800);
}

window.setInterval(() => {
  void syncDirtyTabsToRecoveryCache();
}, 15000);

async function openRecoveredDocument(entry: RecoveryEntry): Promise<void> {
  try {
    const doc = await openRecoveryEntry(entry.recoveryId);
    const bookmarks = await getBookmarks(doc.docId).catch(() => []);
    syncedRecoveryRev.set(doc.docId, doc.revision);
    store.update((draft) => {
      draft.tabs.push({
        doc,
        dirty: true,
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
      draft.backstageOpen = false;
      draft.statusMessage = `${doc.fileName} recuperado desde caché (pulsa Ctrl+S para guardar)`;
    });
    showToast(`${doc.fileName} recuperado (Ctrl+S para guardar cambios)`);
  } catch (err) {
    showToast(`No se pudo recuperar ${entry.fileName}: ${String(err)}`);
  }
}

async function checkStartupRecovery(): Promise<void> {
  const entries = await listRecoveryEntries().catch(() => []);
  if (entries.length === 0) return;

  showCrashRecoveryModal(entries, {
    onRecoverOne: async (entry) => {
      await openRecoveredDocument(entry);
    },
    onRecoverAll: async (allEntries) => {
      for (const entry of allEntries) {
        await openRecoveredDocument(entry);
      }
    },
    onDiscardOne: async (entry) => {
      await discardRecoveryEntry(entry.recoveryId).catch(() => undefined);
    },
    onDiscardAll: async () => {
      await clearAllRecoveryEntries().catch(() => undefined);
    },
  });
}

async function handleSaveTab(tab: TabSession, saveAs = false): Promise<boolean> {
  let targetPath: string | undefined;
  if (saveAs) {
    const picked = await save({
      defaultPath: tab.doc.path,
      filters: [{ name: "Documento PDF", extensions: ["pdf"] }],
    });
    if (!picked) return false;
    targetPath = picked;
  }
  const prevPath = tab.doc.path;
  try {
    await viewer.commitActiveEditIfAny();
    const updated = await saveDocument(tab.doc.docId, targetPath);
    syncedRecoveryRev.delete(tab.doc.docId);
    await discardRecoveryByPath(prevPath).catch(() => undefined);
    await discardRecoveryByPath(updated.path).catch(() => undefined);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = false;
      }
      draft.statusMessage = `Guardado: ${updated.fileName}`;
    });
    showToast("Documento guardado correctamente");
    return true;
  } catch (err) {
    showToast(`Error al guardar: ${String(err)}`);
    return false;
  }
}

async function handleSave(saveAs = false): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  await handleSaveTab(tab, saveAs);
}

async function handleCloseTab(docId: string): Promise<void> {
  await viewer.commitActiveEditIfAny();
  const tab = store.get().tabs.find((t) => t.doc.docId === docId);
  if (tab?.dirty) {
    const decision = await confirmUnsavedCloseModal({
      title: "Los datos modificados no se guardaron",
      message: `"${tab.doc.fileName}" tiene cambios sin guardar. Si cierras ahora, se perderán las modificaciones no guardadas.`,
      files: [tab.doc.fileName],
      saveLabel: "Guardar y cerrar",
      discardLabel: "Cerrar sin guardar",
    });
    if (decision === "cancel") return;
    if (decision === "save") {
      const saved = await handleSaveTab(tab, false);
      if (!saved) return;
    } else {
      await discardRecoveryByPath(tab.doc.path).catch(() => undefined);
    }
  }
  syncedRecoveryRev.delete(docId);
  await closeDocument(docId).catch(() => undefined);
  store.update((draft) => {
    const idx = draft.tabs.findIndex((t) => t.doc.docId === docId);
    if (idx !== -1) draft.tabs.splice(idx, 1);
    if (draft.activeTabId === docId) {
      draft.activeTabId = draft.tabs[Math.max(0, idx - 1)]?.doc.docId ?? null;
    }
    if (draft.tabs.length === 0) {
      draft.backstageOpen = true;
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

async function handleAppendExternalPdf(atIndex?: number): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  const picked = await open({
    multiple: true,
    title: "Selecciona uno o más PDFs para integrar dentro de este documento",
    filters: [{ name: "Documentos PDF", extensions: ["pdf"] }],
  });
  if (!picked) return;
  const paths = Array.isArray(picked) ? picked : [picked];
  if (paths.length === 0) return;

  const insertAt = atIndex ?? tab.doc.pageCount;
  const oldCount = tab.doc.pageCount;
  try {
    const updated = await appendPdf(tab.doc.docId, paths, insertAt);
    const addedCount = Math.max(0, updated.pageCount - oldCount);
    const firstNewPage = Math.min(insertAt, Math.max(0, updated.pageCount - 1));
    const bookmarks = await getBookmarks(tab.doc.docId).catch(() => tab.bookmarks);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
        t.bookmarks = bookmarks;
        t.currentPage = firstNewPage;
      }
      draft.statusMessage = `PDF integrado (+${addedCount} hojas editables · Ctrl+Z para deshacer)`;
    });
    window.setTimeout(() => viewer.scrollToPage(firstNewPage), 40);
    showToast(`Se integraron ${addedCount} página(s) listas para editar`);
  } catch (err) {
    showToast(`Error al insertar PDF: ${String(err)}`);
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

function renderRecentAndOpenList(state: ReturnType<typeof store.get>): void {
  bsRecentList.innerHTML = "";
  const seen = new Set<string>();

  for (const tab of state.tabs) {
    seen.add(tab.doc.path);
    const row = document.createElement("div");
    row.className = "recent-row";
    row.innerHTML = `
      <span class="recent-row-name">${icons.open(14)}<span>${tab.doc.fileName}</span></span>
      <span class="recent-row-path">${tab.dirty ? "Abierto · Sin guardar" : "Abierto"}</span>
    `;
    row.addEventListener("click", () => {
      store.update((d) => {
        d.activeTabId = tab.doc.docId;
        d.backstageOpen = false;
      });
    });
    bsRecentList.appendChild(row);
  }

  for (const rec of getRecentFiles()) {
    if (seen.has(rec.path)) continue;
    seen.add(rec.path);
    const row = document.createElement("div");
    row.className = "recent-row";
    row.innerHTML = `
      <span class="recent-row-name">${icons.open(14)}<span>${rec.fileName}</span></span>
      <span class="recent-row-path" title="${rec.path}">${rec.path}</span>
    `;
    row.addEventListener("click", () => {
      void openPdfPath(rec.path);
    });
    bsRecentList.appendChild(row);
  }

  if (bsRecentList.children.length === 0) {
    bsRecentList.innerHTML = `<div style="color:var(--text-secondary);font-size:12.5px;">Aún no has abierto ningún archivo PDF en este equipo.</div>`;
  }
}

function renderOpenDocsDropdown(state: ReturnType<typeof store.get>): void {
  openDocsMenu.innerHTML = "";
  if (state.tabs.length <= 1) {
    openDocsMenu.style.display = "none";
    return;
  }
  for (const tab of state.tabs) {
    const item = document.createElement("div");
    item.className = `open-doc-item ${tab.doc.docId === state.activeTabId ? "active" : ""}`;
    const nameSpan = document.createElement("span");
    nameSpan.textContent = `${tab.doc.fileName}${tab.dirty ? " · Sin guardar" : ""}`;
    const closeBtn = document.createElement("button");
    closeBtn.className = "btn icon-only";
    closeBtn.innerHTML = icons.closeX(12);
    closeBtn.title = "Cerrar archivo";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void handleCloseTab(tab.doc.docId);
    });
    item.append(nameSpan, closeBtn);
    item.addEventListener("click", () => {
      openDocsMenu.style.display = "none";
      store.update((d) => {
        d.activeTabId = tab.doc.docId;
        d.backstageOpen = false;
      });
    });
    openDocsMenu.appendChild(item);
  }
}

function renderUI(): void {
  const state = store.get();
  const activeTab = store.getActiveTab();
  const hasDoc = activeTab !== null;

  // Word Top Header (Document Name + Saved Status)
  if (activeTab) {
    docTitleName.textContent = activeTab.doc.fileName;
    docTitleStatus.textContent = activeTab.dirty ? "· Sin guardar" : "· Guardado";
    docTitleStatus.classList.toggle("unsaved", activeTab.dirty);
    btnDocTitle.classList.toggle("clickable", state.tabs.length > 1);
    btnDocTitle.title =
      state.tabs.length > 1
        ? `${activeTab.doc.path} (clic para cambiar entre ${state.tabs.length} documentos)`
        : activeTab.doc.path;
  } else {
    docTitleName.textContent = "Scarlet PDF";
    docTitleStatus.textContent = "· Inicio";
    docTitleStatus.classList.remove("unsaved");
    btnDocTitle.classList.remove("clickable");
  }
  renderOpenDocsDropdown(state);

  // Ribbon Section Tabs
  document.querySelectorAll<HTMLElement>(".ribbon-tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.activeRibbon);
  });
  document.querySelectorAll<HTMLElement>(".ribbon-section").forEach((sec) => {
    sec.classList.toggle("active", sec.dataset.section === state.activeRibbon);
  });

  // Word Backstage Start / Archivo Panel
  const showBackstage = state.backstageOpen || !hasDoc;
  backstageView.style.display = showBackstage ? "grid" : "none";
  bsBack.style.display = hasDoc ? "flex" : "none";
  bsSave.disabled = !hasDoc;
  bsSaveAs.disabled = !hasDoc;
  bsCloseDoc.disabled = !hasDoc;
  if (showBackstage) {
    renderRecentAndOpenList(state);
  }

  // Toolbar states
  const docBtns = [
    "btnSave",
    "btnRotateLeft",
    "btnRotateRight",
    "btnInsertBlank",
    "btnDuplicatePage",
    "btnDeletePage",
    "btnAppendPdf",
    "btnInsertPdf",
    "btnExtract",
    "btnSearch",
    "btnEditText",
    "btnAddTitle",
    "btnAddSubtitle",
    "btnAddParagraph",
    "btnCopyRich",
    "btnHighlight",
    "btnUnderline",
    "btnStrikeout",
    "btnInk",
    "btnStickyNote",
    "btnShapesInsert",
    "btnShapesDraw",
    "annotColor",
    "annotWidth",
    "btnSignature",
    "btnInsertImage",
  ];
  for (const id of docBtns) {
    (
      document.getElementById(id) as
        | HTMLButtonElement
        | HTMLInputElement
        | HTMLSelectElement
    ).disabled = !hasDoc;
  }

  (document.getElementById("btnUndo") as HTMLButtonElement).disabled = !activeTab?.doc.canUndo;
  (document.getElementById("btnRedo") as HTMLButtonElement).disabled = !activeTab?.doc.canRedo;
  (document.getElementById("btnPasteRich") as HTMLButtonElement).disabled = !hasDoc;

  const toolButtons: Array<[string, ToolMode]> = [
    ["btnSelect", "select"],
    ["btnHand", "hand"],
    ["btnEditText", "edit-text"],
    ["btnHighlight", "highlight"],
    ["btnUnderline", "underline"],
    ["btnStrikeout", "strikeout"],
    ["btnInk", "ink"],
    ["btnStickyNote", "sticky-note"],
  ];
  for (const [id, mode] of toolButtons) {
    document.getElementById(id)!.classList.toggle("active", state.toolMode === mode);
  }
  const shapeActive = isShapeTool(state.toolMode);
  document.getElementById("btnShapesInsert")!.classList.toggle("active", shapeActive);
  document.getElementById("btnShapesDraw")!.classList.toggle("active", shapeActive);
  document.querySelectorAll<HTMLElement>(".shape-tile").forEach((tile) => {
    tile.classList.toggle("active", tile.dataset.shape === state.toolMode);
  });

  const annotColorInput = document.getElementById("annotColor") as HTMLInputElement;
  const isMarkupMode =
    state.toolMode === "highlight" ||
    state.toolMode === "underline" ||
    state.toolMode === "strikeout";
  annotColorInput.value = isMarkupMode ? state.highlightColor : state.annotColor;
  (document.getElementById("annotWidth") as HTMLSelectElement).value = String(
    state.annotStrokeWidth
  );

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

  scheduleRecoverySync();
}

store.subscribe(renderUI);
renderUI();

const appWindow = getCurrentWindow();

async function handleWindowCloseConfirm(): Promise<void> {
  if (closePromptActive) return;
  closePromptActive = true;
  try {
    await viewer.commitActiveEditIfAny();
    const dirtyTabs = store.get().tabs.filter((t) => t.dirty);
    if (dirtyTabs.length === 0) {
      allowWindowClose = true;
      await appWindow.close();
      return;
    }

    const decision = await confirmUnsavedCloseModal({
      title: "Los datos modificados no se guardaron",
      message:
        dirtyTabs.length === 1
          ? `"${dirtyTabs[0].doc.fileName}" tiene cambios sin guardar. Si cierras ahora, se perderán los datos modificados.`
          : `Hay ${dirtyTabs.length} documentos con cambios sin guardar. Si cierras ahora, se perderán los datos modificados.`,
      files: dirtyTabs.map((t) => t.doc.fileName),
      saveLabel: dirtyTabs.length > 1 ? "Guardar todo y cerrar" : "Guardar y cerrar",
      discardLabel: "Cerrar sin guardar",
    });

    if (decision === "cancel") return;

    if (decision === "save") {
      for (const tab of dirtyTabs) {
        const ok = await handleSaveTab(tab, false);
        if (!ok) return;
      }
    } else {
      await clearAllRecoveryEntries().catch(() => undefined);
    }

    allowWindowClose = true;
    await appWindow.close();
  } finally {
    closePromptActive = false;
  }
}

void appWindow.onCloseRequested((event) => {
  if (allowWindowClose) return;
  const hasUnsaved = store.get().tabs.some((t) => t.dirty) || viewer.hasActiveEdit();
  if (!hasUnsaved) return;
  event.preventDefault();
  void handleWindowCloseConfirm();
});

document.getElementById("btnWinMin")!.addEventListener("click", () => {
  void appWindow.minimize();
});
document.getElementById("btnWinMax")!.addEventListener("click", () => {
  void appWindow.toggleMaximize();
});
document.getElementById("btnWinClose")!.addEventListener("click", () => {
  void appWindow.close();
});

window.setTimeout(() => {
  void checkStartupRecovery();
}, 180);

const wordHeader = document.querySelector<HTMLElement>(".word-header")!;
wordHeader.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || e.detail > 1) return;
  const btn = (e.target as HTMLElement).closest("button");
  if (btn && (btn.id !== "btnDocTitle" || store.get().tabs.length > 1)) return;
  void appWindow.startDragging();
});
wordHeader.addEventListener("dblclick", (e) => {
  const btn = (e.target as HTMLElement).closest("button");
  if (btn && (btn.id !== "btnDocTitle" || store.get().tabs.length > 1)) return;
  void appWindow.toggleMaximize();
});

// Word Header, Ribbon Tabs & Backstage bindings
document.getElementById("tabFile")!.addEventListener("click", () => {
  store.update((d) => {
    d.backstageOpen = d.tabs.length === 0 ? true : !d.backstageOpen;
  });
});

document.querySelectorAll<HTMLElement>(".ribbon-tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sec = (btn.dataset.tab ?? "home") as RibbonSection;
    store.update((d) => {
      d.activeRibbon = sec;
      if (d.tabs.length > 0) d.backstageOpen = false;
    });
  });
});

btnDocTitle.addEventListener("click", (e) => {
  e.stopPropagation();
  if (store.get().tabs.length <= 1) return;
  openDocsMenu.style.display = openDocsMenu.style.display === "none" ? "block" : "none";
});

window.addEventListener("click", (e) => {
  if (!openDocsMenu.contains(e.target as Node) && e.target !== btnDocTitle) {
    openDocsMenu.style.display = "none";
  }
});

bsBack.addEventListener("click", () => {
  store.update((d) => {
    d.backstageOpen = false;
  });
});
document.getElementById("bsOpen")!.addEventListener("click", () => void handleOpenDialog());
document.getElementById("bsCardOpen")!.addEventListener("click", () => void handleOpenDialog());
bsSave.addEventListener("click", () => {
  void handleSave(false).then(() => {
    store.update((d) => {
      d.backstageOpen = false;
    });
  });
});
bsSaveAs.addEventListener("click", () => {
  void handleSave(true).then(() => {
    store.update((d) => {
      d.backstageOpen = false;
    });
  });
});
document.getElementById("bsMerge")!.addEventListener("click", () => void handleMergePdfs());
document.getElementById("bsCardMerge")!.addEventListener("click", () => void handleMergePdfs());
bsCloseDoc.addEventListener("click", () => {
  const active = store.getActiveTab();
  if (active) void handleCloseTab(active.doc.docId);
});

// Button bindings
document.getElementById("btnSave")!.addEventListener("click", () => void handleSave(false));
document.getElementById("btnRotateLeft")!.addEventListener("click", () => void handleRotate(-90));
document.getElementById("btnRotateRight")!.addEventListener("click", () => void handleRotate(90));
document.getElementById("btnInsertBlank")!.addEventListener("click", () => void handleInsertBlank());
document.getElementById("btnDuplicatePage")!.addEventListener("click", () => {
  const t = store.getActiveTab();
  if (t) void sidebar.duplicateAt(t.currentPage);
});
document.getElementById("btnDeletePage")!.addEventListener("click", () => void handleDeleteCurrentPage());
document.getElementById("btnExtract")!.addEventListener("click", () => void handleExtractCurrentPage());
document.getElementById("btnAppendPdf")!.addEventListener("click", () => void handleAppendExternalPdf());
document.getElementById("btnInsertPdf")!.addEventListener("click", () => void handleAppendExternalPdf());
document.getElementById("btnMerge")!.addEventListener("click", () => void handleMergePdfs());

async function handleUndo(): Promise<void> {
  viewer.dismissActiveEdit();
  const tab = store.getActiveTab();
  if (!tab || !tab.doc.canUndo) return;
  try {
    const updated = await undoDocument(tab.doc.docId);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
      }
      draft.statusMessage = "Deshecho (Ctrl+Z)";
    });
  } catch (err) {
    showToast(String(err));
  }
}

async function handleRedo(): Promise<void> {
  viewer.dismissActiveEdit();
  const tab = store.getActiveTab();
  if (!tab || !tab.doc.canRedo) return;
  try {
    const updated = await redoDocument(tab.doc.docId);
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
      }
      draft.statusMessage = "Rehecho (Ctrl+Y)";
    });
  } catch (err) {
    showToast(String(err));
  }
}

async function handleAddPreset(kind: "title" | "subtitle" | "paragraph"): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  const fallbackPageIdx = tab.currentPage;

  const boxW = kind === "paragraph" ? 300 : kind === "subtitle" ? 220 : 200;
  const text =
    kind === "title"
      ? "Título"
      : kind === "subtitle"
      ? "Subtítulo"
      : "Escribe tu párrafo aquí...";
  const fontSizePt = kind === "title" ? 24 : kind === "subtitle" ? 16 : 11;
  const isBold = kind === "title" || kind === "subtitle";
  const estHeightPt = fontSizePt * 1.4;

  const target = viewer.getVisibleInsertionTarget(boxW, estHeightPt);
  const pageIdx = target?.pageIndex ?? fallbackPageIdx;
  const dim = tab.doc.pages[pageIdx];
  if (!dim) return;

  const xPt =
    target?.xPt ?? Math.max(48, (dim.widthPt - boxW) * 0.5);
  const yTopPt =
    target?.yTopPt ?? Math.min(dim.heightPt - 48, dim.heightPt * 0.55);

  try {
    store.update((draft) => {
      draft.toolMode = "edit-text";
      draft.statusMessage =
        "Caja flotante sin fondo: escribe o arrastra el borde rojo y haz clic fuera para fijar";
    });
    await viewer.openFloatingDraftBox({
      pageIndex: pageIdx,
      text,
      xPt,
      yTopPt,
      maxWidthPt: boxW,
      fontSizePt,
      fontName: "Arial",
      isBold,
      isItalic: false,
      colorHex: "#111827",
      align: "left",
      singleLineNoWrap: kind !== "paragraph",
      selectAll: true,
    });
  } catch (err) {
    showToast(`Error al insertar texto: ${String(err)}`);
  }
}

async function handleCopyRichStyle(): Promise<RichCopiedText | null> {
  const activeSnap = viewer.getActiveRichElement();
  if (activeSnap) {
    store.update((d) => {
      d.copiedStyle = activeSnap;
      d.statusMessage = `Modelo copiado: ${activeSnap.fontName} ${Number(activeSnap.fontSizePt.toFixed(1))}pt`;
    });
    void navigator.clipboard?.writeText(activeSnap.text).catch(() => undefined);
    return activeSnap;
  }

  const selSnap = await viewer.getSelectionRichStyle();
  if (selSnap) {
    store.update((d) => {
      d.copiedStyle = selSnap;
      d.statusMessage = `Modelo copiado: ${selSnap.fontName} ${Number(selSnap.fontSizePt.toFixed(1))}pt`;
    });
    void navigator.clipboard?.writeText(selSnap.text).catch(() => undefined);
    return selSnap;
  }

  showToast("Selecciona un texto o haz doble clic en un cuadro para copiar su estilo");
  return null;
}

async function pasteRichClone(source?: RichCopiedText): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  const pageIdx = tab.currentPage;
  const dim = tab.doc.pages[pageIdx];
  if (!dim) return;

  // If currently editing another box and user clicks Paste/Apply Style directly with a copied model
  let model = source ?? store.get().copiedStyle;
  if (!model && viewer.hasActiveEdit()) {
    model = viewer.getActiveRichElement();
  }
  if (!model) {
    showToast("Primero copia un título o texto con Ctrl+C o 📋 Copiar estilo");
    return;
  }

  if (viewer.hasActiveEdit()) {
    await viewer.commitActiveEditIfAny();
  }

  const boxW = Math.min(dim.widthPt - 48, Math.max(80, model.maxWidthPt));
  const estHeightPt = Math.max(model.fontSizePt * 1.4, model.lineHeightPt);
  const visibleTarget = viewer.getVisibleInsertionTarget(boxW, estHeightPt);
  const targetPageIdx = visibleTarget?.pageIndex ?? pageIdx;
  const targetDim = tab.doc.pages[targetPageIdx] ?? dim;
  const xPt = visibleTarget?.xPt ?? Math.max(24, (targetDim.widthPt - boxW) * 0.5);
  const yTopPt = visibleTarget?.yTopPt ?? targetDim.heightPt * 0.62;

  try {
    store.update((draft) => {
      draft.toolMode = "edit-text";
      draft.statusMessage = `Copia lista sin fondo (${model.fontName} ${Number(model.fontSizePt.toFixed(1))}pt) — arrastra el borde para ubicarla`;
    });
    await viewer.openFloatingDraftBox({
      pageIndex: targetPageIdx,
      text: model.text,
      xPt,
      yTopPt,
      maxWidthPt: boxW,
      fontSizePt: model.fontSizePt,
      fontName: model.fontName,
      isBold: model.isBold,
      isItalic: model.isItalic,
      colorHex: model.colorHex,
      align: model.align,
      lineHeightPt: model.lineHeightPt,
      singleLineNoWrap: model.singleLineNoWrap,
      selectAll: false,
    });
  } catch (err) {
    showToast(`Error al pegar copia: ${String(err)}`);
  }
}

document.getElementById("btnUndo")!.addEventListener("click", () => void handleUndo());
document.getElementById("btnRedo")!.addEventListener("click", () => void handleRedo());
document.getElementById("btnAddTitle")!.addEventListener("click", () => void handleAddPreset("title"));
document.getElementById("btnAddSubtitle")!.addEventListener("click", () => void handleAddPreset("subtitle"));
document.getElementById("btnAddParagraph")!.addEventListener("click", () => void handleAddPreset("paragraph"));
const btnCopyRich = document.getElementById("btnCopyRich")!;
const btnPasteRich = document.getElementById("btnPasteRich")!;
btnCopyRich.addEventListener("mousedown", (e) => e.preventDefault());
btnPasteRich.addEventListener("mousedown", (e) => e.preventDefault());
btnCopyRich.addEventListener("click", () => void handleCopyRichStyle());
btnPasteRich.addEventListener("click", () => {
  const active = viewer.getActiveRichElement();
  const copied = store.get().copiedStyle;
  if (active && copied && copied.text !== active.text) {
    viewer.applyRichStyleToActiveEdit(copied);
    showToast("Estilo exacto aplicado al texto actual");
    return;
  }
  void pasteRichClone(copied ?? active ?? undefined);
});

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

function toggleDrawingTool(mode: ToolMode, label: string): void {
  store.update((d) => {
    if (d.toolMode === mode) {
      d.toolMode = "select";
      d.statusMessage = "Modo selección";
    } else {
      d.toolMode = mode;
      d.statusMessage = `${label} (Esc para salir)`;
    }
  });
}

async function handleMarkupClick(
  kind: "highlight" | "underline" | "strikeout",
  label: string
): Promise<void> {
  try {
    const res = await applyMarkupToDomSelection(
      kind,
      store.get().highlightColor,
      viewer.getSelectedMarkupData()
    );
    if (res) {
      viewer.clearPdfSelection();
      store.update((draft) => {
        const t = draft.tabs.find((x) => x.doc.docId === res.updated.docId);
        if (t) {
          t.doc = res.updated;
          t.dirty = true;
        }
        draft.statusMessage = `${label} aplicado`;
      });
      return;
    }
  } catch (err) {
    showToast(`Error al marcar texto: ${String(err)}`);
    return;
  }
  toggleDrawingTool(kind, `Arrastra sobre la página para ${label.toLowerCase()}`);
}

document.getElementById("btnHighlight")!.addEventListener("click", () => {
  void handleMarkupClick("highlight", "Resaltado");
});
document.getElementById("btnUnderline")!.addEventListener("click", () => {
  void handleMarkupClick("underline", "Subrayado");
});
document.getElementById("btnStrikeout")!.addEventListener("click", () => {
  void handleMarkupClick("strikeout", "Tachado");
});
document.getElementById("btnInk")!.addEventListener("click", () => {
  toggleDrawingTool("ink", "Dibuja libremente sobre la página");
});
document.getElementById("btnStickyNote")!.addEventListener("click", () => {
  toggleDrawingTool("sticky-note", "Haz clic en la página para colocar una nota");
});
const shapesPopover = document.getElementById("shapesGalleryPopover")!;

function openShapesGallery(anchorBtn: HTMLElement): void {
  const isOpen = shapesPopover.style.display === "block";
  if (isOpen) {
    shapesPopover.style.display = "none";
    return;
  }
  const rect = anchorBtn.getBoundingClientRect();
  shapesPopover.style.left = `${Math.max(8, Math.min(window.innerWidth - 260, rect.left))}px`;
  shapesPopover.style.top = `${rect.bottom + 4}px`;
  shapesPopover.style.display = "block";
}

document.getElementById("btnShapesInsert")!.addEventListener("click", (e) => {
  e.stopPropagation();
  openShapesGallery(e.currentTarget as HTMLElement);
});

document.getElementById("btnShapesDraw")!.addEventListener("click", (e) => {
  e.stopPropagation();
  openShapesGallery(e.currentTarget as HTMLElement);
});

document.querySelectorAll<HTMLElement>(".shape-tile").forEach((tile) => {
  tile.addEventListener("click", () => {
    const shape = tile.dataset.shape as ToolMode;
    shapesPopover.style.display = "none";
    toggleDrawingTool(shape, "Haz clic o arrastra en la página para colocar la figura");
  });
});

window.addEventListener("click", (e) => {
  if (!shapesPopover.contains(e.target as Node)) {
    shapesPopover.style.display = "none";
  }
});

document.getElementById("annotColor")!.addEventListener("input", (e) => {
  const val = (e.target as HTMLInputElement).value;
  store.update((d) => {
    if (
      d.toolMode === "highlight" ||
      d.toolMode === "underline" ||
      d.toolMode === "strikeout"
    ) {
      d.highlightColor = val;
    } else {
      d.annotColor = val;
    }
  });
});

document.getElementById("annotWidth")!.addEventListener("change", (e) => {
  const w = Number((e.target as HTMLSelectElement).value) || 2;
  store.update((d) => {
    d.annotStrokeWidth = w;
  });
});

async function insertImageFileWithFallback(
  docId: string,
  pageIdx: number,
  filePath: string,
  removeWhiteBg: boolean,
  widthPt?: number,
  xPt?: number,
  yBottomPt?: number
): Promise<void> {
  let updated;
  try {
    updated = await insertImageFile(docId, pageIdx, {
      path: filePath,
      xPt,
      yBottomPt,
      widthPt,
      removeWhiteBg,
    });
  } catch {
    const dataUrl = await readImageDataUrl(filePath);
    const pngBytes = await rasterizeDataUrlToPngBytes(dataUrl);
    updated = await insertImage(docId, pageIdx, {
      xPt: xPt ?? -1,
      yBottomPt: yBottomPt ?? -1,
      widthPt: widthPt ?? -1,
      heightPt: null,
      imageBytes: pngBytes,
      removeWhiteBg,
    });
  }
  store.update((draft) => {
    const t = draft.tabs.find((x) => x.doc.docId === docId);
    if (t) {
      t.doc = updated;
      t.dirty = true;
    }
    draft.statusMessage = "Imagen insertada en la página (Ctrl+Z para deshacer)";
  });
}

async function handleDirectInsertImage(): Promise<void> {
  const tab = store.getActiveTab();
  if (!tab) return;
  const pageIdx = tab.currentPage;
  const picked = await open({
    multiple: false,
    title: "Seleccionar imagen para insertar",
    filters: [
      { name: "Todas las imágenes", extensions: ALL_IMAGE_EXTENSIONS },
      { name: "Todos los archivos", extensions: ["*"] },
    ],
  });
  if (!picked || Array.isArray(picked)) return;
  try {
    await insertImageFileWithFallback(tab.doc.docId, pageIdx, picked, false);
    showToast("Imagen insertada en la página");
  } catch (err) {
    showToast(`No se pudo insertar la imagen: ${String(err)}`);
  }
}

function handleOpenSignatureModal(): void {
  const tab = store.getActiveTab();
  if (!tab) return;
  const pageIdx = tab.currentPage;
  const dim = tab.doc.pages[pageIdx];
  if (!dim) return;

  openSignaturePadModal(async ({ imageBytes, filePath, removeWhiteBg }) => {
    const sigWidth = Math.min(165, dim.widthPt * 0.35);
    const xPt = Math.max(24, (dim.widthPt - sigWidth) / 2);
    const yBottomPt = dim.heightPt * 0.2;
    try {
      if (filePath) {
        await insertImageFileWithFallback(
          tab.doc.docId,
          pageIdx,
          filePath,
          removeWhiteBg,
          sigWidth,
          xPt,
          yBottomPt
        );
      } else if (imageBytes) {
        const updated = await insertImage(tab.doc.docId, pageIdx, {
          xPt,
          yBottomPt,
          widthPt: sigWidth,
          heightPt: null,
          imageBytes,
          removeWhiteBg,
        });
        store.update((draft) => {
          const t = draft.tabs.find((x) => x.doc.docId === tab.doc.docId);
          if (t) {
            t.doc = updated;
            t.dirty = true;
          }
          draft.statusMessage = "Firma insertada en la página (Ctrl+Z para deshacer)";
        });
      }
      showToast("Firma insertada correctamente");
    } catch (err) {
      showToast(`Error al insertar firma: ${String(err)}`);
    }
  });
}

document
  .getElementById("btnSignature")!
  .addEventListener("click", () => handleOpenSignatureModal());
document
  .getElementById("btnInsertImage")!
  .addEventListener("click", () => void handleDirectInsertImage());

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
  } else if (ctrl && e.shiftKey && (e.key.toLowerCase() === "z" || e.code === "KeyZ")) {
    if (!viewer.hasActiveEdit()) {
      e.preventDefault();
      void handleRedo();
    }
  } else if (ctrl && (e.key.toLowerCase() === "z" || e.code === "KeyZ")) {
    if (!viewer.hasActiveEdit()) {
      e.preventDefault();
      void handleUndo();
    }
  } else if (ctrl && (e.key.toLowerCase() === "y" || e.code === "KeyY")) {
    if (!viewer.hasActiveEdit()) {
      e.preventDefault();
      void handleRedo();
    }
  } else if (ctrl && e.key.toLowerCase() === "d") {
    if (store.getActiveTab()) {
      e.preventDefault();
      const snap = viewer.getActiveRichElement();
      if (snap) {
        store.update((d) => {
          d.copiedStyle = snap;
        });
        void pasteRichClone(snap);
      } else if (store.get().copiedStyle) {
        void pasteRichClone(store.get().copiedStyle!);
      }
    }
  } else if (ctrl && e.key.toLowerCase() === "c") {
    if (!viewer.hasActiveEdit() && !sidebar.isFocused()) {
      const selText = viewer.getSelectedPlainText();
      if (selText) {
        e.preventDefault();
        void navigator.clipboard?.writeText(selText).catch(() => undefined);
        void viewer.getSelectionRichStyle().then((snap) => {
          if (snap) {
            store.update((d) => {
              d.copiedStyle = snap;
              d.statusMessage = `Copiado (${snap.fontName} ${Number(snap.fontSizePt.toFixed(1))}pt)`;
            });
          } else {
            store.update((d) => {
              d.statusMessage = "Texto copiado al portapapeles";
            });
          }
        });
      }
    }
  } else if (ctrl && e.key.toLowerCase() === "v") {
    if (sidebar.isFocused() && store.get().copiedPage) return;
    const tag = document.activeElement?.tagName;
    if (!viewer.hasActiveEdit() && tag !== "INPUT" && tag !== "TEXTAREA" && store.getActiveTab()) {
      const copied = store.get().copiedStyle;
      if (copied) {
        e.preventDefault();
        void (async () => {
          const clipText = await navigator.clipboard?.readText().catch(() => "") ?? "";
          if (!clipText || clipText.trim() === copied.text.trim()) {
            await pasteRichClone(copied);
          } else {
            await pasteRichClone({ ...copied, text: clipText, singleLineNoWrap: !clipText.includes("\n") });
          }
        })();
      }
    }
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
  } else if (e.key === "Escape") {
    shapesPopover.style.display = "none";
    openDocsMenu.style.display = "none";
    if (store.get().backstageOpen && store.getActiveTab()) {
      store.update((d) => {
        d.backstageOpen = false;
      });
    } else if (isAnnotationTool(store.get().toolMode)) {
      store.update((d) => {
        d.toolMode = "select";
        d.statusMessage = "Modo selección";
      });
    }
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

// Rich copy capture from PDF text selection (Select mode Ctrl+C)
window.addEventListener("copy", (e) => {
  if (viewer.hasActiveEdit()) return;
  const selText = viewer.getSelectedPlainText();
  if (selText && e.clipboardData) {
    e.preventDefault();
    e.clipboardData.setData("text/plain", selText);
  }
  void viewer.getSelectionRichStyle().then((snap) => {
    if (snap) {
      store.update((d) => {
        d.copiedStyle = snap;
        d.statusMessage = `Copiado con estilo exacto (${snap.fontName} ${Number(snap.fontSizePt.toFixed(1))}pt)`;
      });
    }
  });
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
