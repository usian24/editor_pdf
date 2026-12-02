import {
  addTextBox,
  applyParagraphEdit,
  extractEditableParagraphs,
  getPageTextLayout,
  moveParagraph,
  renderPageExcludingFrame,
  renderPageFrame,
  type DocumentInfo,
  type EditableParagraph,
  type NormalizedRect,
  type PageDimension,
  type RectPt,
  type SearchMatch,
  type TextCharRect,
} from "../ipc/pdfClient";
import { store, type RichCopiedText, type TabSession, type ToolMode } from "../state/appState";
import {
  isAnnotationTool,
  mountAnnotationLayer,
  refreshAnnotationPins,
  updateAnnotationLayerMode,
} from "./AnnotationOverlay";
import { ImageLayerController } from "./ImageLayer";

const PT_TO_PX = 96 / 72;

interface ActiveInlineEdit {
  paraId: string;
  slot: HTMLElement;
  pageIndex: number;
  textarea: HTMLTextAreaElement;
  cancel: () => void;
  commit: () => Promise<void>;
  getSnapshot: () => RichCopiedText;
  applyStyle: (style: RichCopiedText) => void;
}

export interface FloatingDraftOptions {
  pageIndex: number;
  text: string;
  xPt: number;
  yTopPt: number;
  maxWidthPt: number;
  fontSizePt: number;
  fontName: string;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
  align: "left" | "center" | "right";
  lineHeightPt?: number;
  singleLineNoWrap: boolean;
  selectAll?: boolean;
}

export class PdfViewer {
  private container: HTMLElement;
  private ribbonGroup: HTMLElement;
  private observer: IntersectionObserver | null = null;
  private renderedKeys = new Map<number, string>();
  private annotKeys = new Map<number, string>();
  private textLoaded = new Set<number>();
  private charLayoutCache = new Map<number, TextCharRect[]>();
  private selectedPdfState: {
    pageIndex: number;
    text: string;
    normRects: NormalizedRect[];
    rectsPt: RectPt[];
  } | null = null;
  private paraCache = new Map<number, EditableParagraph[]>();
  private historyFrameCache = new Map<
    string,
    { width: number; height: number; imageData: ImageData }
  >();
  private deferredHydrateTimers = new Map<number, number>();
  private activeDocId = "";
  private activePageCount = 0;
  private activeRevision = 0;
  private lastZoom = 0;
  private currentToolMode: ToolMode = "select";
  private lastRenderedToolMode: ToolMode | null = null;
  private activeEdit: ActiveInlineEdit | null = null;
  private isOpeningEditor = false;
  private measureCanvas = document.createElement("canvas");
  private isGrabbing = false;
  private grabStart = { x: 0, y: 0, scrollLeft: 0, scrollTop: 0 };
  private imageLayer: ImageLayerController;
  private onAddBlankAtEnd: (() => void) | null = null;

  constructor(container: HTMLElement, ribbonGroup: HTMLElement) {
    this.container = container;
    this.ribbonGroup = ribbonGroup;
    this.imageLayer = new ImageLayerController(container, this.handleImageMutated);
    this.bindEvents();
  }

  public setOnAddBlankAtEnd(cb: () => void): void {
    this.onAddBlankAtEnd = cb;
  }

  private bindEvents(): void {
    this.container.addEventListener("mousedown", (e) => {
      if (store.get().toolMode !== "hand") return;
      this.isGrabbing = true;
      this.container.classList.add("grabbing");
      this.grabStart = {
        x: e.clientX,
        y: e.clientY,
        scrollLeft: this.container.scrollLeft,
        scrollTop: this.container.scrollTop,
      };
    });

    window.addEventListener("mousemove", (e) => {
      if (!this.isGrabbing) return;
      const dx = e.clientX - this.grabStart.x;
      const dy = e.clientY - this.grabStart.y;
      this.container.scrollLeft = this.grabStart.scrollLeft - dx;
      this.container.scrollTop = this.grabStart.scrollTop - dy;
    });

    window.addEventListener("mouseup", () => {
      if (!this.isGrabbing) return;
      this.isGrabbing = false;
      this.container.classList.remove("grabbing");
    });

    this.container.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const tab = store.getActiveTab();
        if (!tab) return;
        const delta = e.deltaY < 0 ? 0.12 : -0.12;
        const nextZoom = Math.min(5, Math.max(0.25, +(tab.zoom + delta).toFixed(2)));
        store.update((draft) => {
          const active = draft.tabs.find((t) => t.doc.docId === draft.activeTabId);
          if (active) {
            active.fitMode = "custom";
            active.zoom = nextZoom;
          }
        });
      },
      { passive: false }
    );

    this.container.addEventListener("scroll", () => {
      this.updateVisibleCurrentPage();
    });
  }

  private updateVisibleCurrentPage(): void {
    const tab = store.getActiveTab();
    if (!tab) return;
    const containerRect = this.container.getBoundingClientRect();
    const centerY = containerRect.top + containerRect.height / 2;
    const slots = this.container.querySelectorAll<HTMLElement>(".pdf-page-slot");

    let closestIdx = tab.currentPage;
    let minDist = Infinity;

    slots.forEach((slot) => {
      const rect = slot.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      const dist = Math.abs(mid - centerY);
      if (dist < minDist) {
        minDist = dist;
        closestIdx = Number(slot.dataset.pageIndex ?? 0);
      }
    });

    if (closestIdx !== tab.currentPage) {
      store.update((draft) => {
        const active = draft.tabs.find((t) => t.doc.docId === draft.activeTabId);
        if (active) active.currentPage = closestIdx;
      });
    }
  }

  public computeZoom(tab: TabSession, page: PageDimension): number {
    if (tab.fitMode === "fit-width") {
      const avail = Math.max(300, this.container.clientWidth - 64);
      return +(avail / (page.widthPt * PT_TO_PX)).toFixed(3);
    }
    if (tab.fitMode === "fit-page") {
      const availW = Math.max(300, this.container.clientWidth - 64);
      const availH = Math.max(300, this.container.clientHeight - 48);
      const zw = availW / (page.widthPt * PT_TO_PX);
      const zh = availH / (page.heightPt * PT_TO_PX);
      return +Math.min(zw, zh).toFixed(3);
    }
    return tab.zoom;
  }

  public render(tab: TabSession | null, toolMode: ToolMode): void {
    this.currentToolMode = toolMode;
    this.container.classList.toggle("hand-mode", toolMode === "hand");

    if (!tab) {
      this.clearSlots();
      return;
    }

    const firstPage = tab.doc.pages[0];
    const effectiveZoom = firstPage ? this.computeZoom(tab, firstPage) : tab.zoom;
    if (tab.fitMode !== "custom" && Math.abs(effectiveZoom - tab.zoom) > 0.01) {
      tab.zoom = effectiveZoom;
    }

    const docChanged =
      this.activeDocId !== tab.doc.docId ||
      this.activePageCount !== tab.doc.pageCount;

    if (docChanged) {
      this.clearSlots();
      this.activeDocId = tab.doc.docId;
      this.activePageCount = tab.doc.pageCount;
      this.activeRevision = tab.doc.revision;
      this.lastZoom = effectiveZoom;
      this.lastRenderedToolMode = null;
      this.buildSlots(tab, effectiveZoom);
    } else if (this.activeRevision !== tab.doc.revision) {
      // In-place page refresh: NEVER wipe DOM or show blank page!
      this.activeRevision = tab.doc.revision;
      this.lastRenderedToolMode = null;
      this.refreshInPlaceAfterEdit(tab, effectiveZoom);
    } else if (Math.abs(effectiveZoom - this.lastZoom) > 0.002) {
      this.lastZoom = effectiveZoom;
      this.updateSlotSizes(tab, effectiveZoom);
    }

    if (this.lastRenderedToolMode !== toolMode || this.activeRevision !== tab.doc.revision) {
      this.lastRenderedToolMode = toolMode;
      this.updateEditLayersVisibility(tab);
    }
    this.updateSearchHighlights(tab.searchMatches, tab.activeMatchIndex);
  }

  private refreshInPlaceAfterEdit(tab: TabSession, zoom: number): void {
    const slots = this.container.querySelectorAll<HTMLElement>(".pdf-page-slot");
    const viewRect = this.container.getBoundingClientRect();

    slots.forEach((slot) => {
      const idx = Number(slot.dataset.pageIndex ?? 0);
      const page = tab.doc.pages[idx];
      if (page) {
        const wPx = Math.round(page.widthPt * PT_TO_PX * zoom);
        const hPx = Math.round(page.heightPt * PT_TO_PX * zoom);
        slot.style.width = `${wPx}px`;
        slot.style.height = `${hPx}px`;
      }
      // Immediately purge stale hitboxes and mask patches so nothing can linger
      const editLayer = slot.querySelector<HTMLElement>(".pdf-edit-layer");
      if (editLayer) editLayer.innerHTML = "";
      const maskLayer = slot.querySelector<HTMLElement>(".pdf-mask-layer");
      if (maskLayer) maskLayer.innerHTML = "";

      this.renderedKeys.delete(idx);
      this.annotKeys.delete(idx);
      this.textLoaded.delete(idx);
      this.charLayoutCache.delete(idx);
      this.paraCache.delete(idx);
      this.imageLayer.invalidatePage(idx);
      this.clearPdfSelection();

      const rect = slot.getBoundingClientRect();
      if (rect.bottom >= viewRect.top - 600 && rect.top <= viewRect.bottom + 600) {
        void this.hydrateSlot(slot, idx);
      }
    });
  }

  private handleImageMutated = (
    updated: DocumentInfo,
    _pageIndex: number,
    message: string
  ): void => {
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === updated.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
        draft.statusMessage = message;
      }
    });
  };

  private handleAnnotationMutated = (updated: DocumentInfo, _pageIndex: number): void => {
    store.update((draft) => {
      const t = draft.tabs.find((x) => x.doc.docId === updated.docId);
      if (t) {
        t.doc = updated;
        t.dirty = true;
      }
      draft.statusMessage = "Anotación guardada (Ctrl+Z para deshacer)";
    });
  };

  public hasActiveEdit(): boolean {
    return this.activeEdit !== null;
  }

  public getActiveRichElement(): RichCopiedText | null {
    return this.activeEdit ? this.activeEdit.getSnapshot() : null;
  }

  public applyRichStyleToActiveEdit(style: RichCopiedText): boolean {
    if (!this.activeEdit) return false;
    this.activeEdit.applyStyle(style);
    return true;
  }

  public async commitActiveEditIfAny(): Promise<void> {
    if (this.activeEdit) {
      await this.activeEdit.commit();
    }
  }

  public clearPdfSelection(): void {
    this.selectedPdfState = null;
    this.container.querySelectorAll<HTMLElement>(".pdf-sel-layer").forEach((el) => {
      el.innerHTML = "";
    });
    window.getSelection()?.removeAllRanges();
  }

  public getSelectedPlainText(): string {
    return this.selectedPdfState?.text ?? "";
  }

  public getSelectedMarkupData(): { pageIndex: number; rectsPt: RectPt[] } | null {
    if (!this.selectedPdfState || this.selectedPdfState.rectsPt.length === 0) {
      return null;
    }
    return {
      pageIndex: this.selectedPdfState.pageIndex,
      rectsPt: this.selectedPdfState.rectsPt,
    };
  }

  public getVisibleInsertionTarget(
    boxWidthPt: number,
    boxHeightPt: number
  ): { pageIndex: number; xPt: number; yTopPt: number } | null {
    const tab = store.getActiveTab();
    if (!tab) return null;
    const viewRect = this.container.getBoundingClientRect();
    const viewCenterY = viewRect.top + viewRect.height * 0.5;
    const viewCenterX = viewRect.left + viewRect.width * 0.5;

    let bestSlot: HTMLElement | null = null;
    let bestOverlap = -1;
    this.container.querySelectorAll<HTMLElement>(".pdf-page-slot").forEach((slot) => {
      const r = slot.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(r.bottom, viewRect.bottom) - Math.max(r.top, viewRect.top));
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestSlot = slot;
      }
    });

    const slot = bestSlot ?? this.container.querySelector<HTMLElement>(`.pdf-page-slot[data-page-index="${tab.currentPage}"]`);
    if (!slot) return null;

    const pageIndex = Number(slot.dataset.pageIndex ?? tab.currentPage);
    const dim = tab.doc.pages[pageIndex];
    if (!dim) return null;

    const sr = slot.getBoundingClientRect();
    const normX = (viewCenterX - sr.left) / Math.max(1, sr.width);
    const normY = (viewCenterY - sr.top) / Math.max(1, sr.height);
    const clampedNormX = Math.max(0.12, Math.min(0.88, Number.isFinite(normX) ? normX : 0.5));
    const clampedNormY = Math.max(0.12, Math.min(0.88, Number.isFinite(normY) ? normY : 0.45));

    const centerPtX = clampedNormX * dim.widthPt;
    const centerPtY = (1 - clampedNormY) * dim.heightPt;
    const xPt = Math.max(28, Math.min(dim.widthPt - boxWidthPt - 28, centerPtX - boxWidthPt * 0.5));
    const yTopPt = Math.max(boxHeightPt + 36, Math.min(dim.heightPt - 36, centerPtY + boxHeightPt * 0.5));
    return { pageIndex, xPt, yTopPt };
  }

  public async getSelectionRichStyle(): Promise<RichCopiedText | null> {
    const tab = store.getActiveTab();
    if (!tab) return null;
    if (!this.selectedPdfState || !this.selectedPdfState.text.trim()) {
      return null;
    }
    const { pageIndex, text, normRects } = this.selectedPdfState;
    const firstRect = normRects[0];
    if (!firstRect) return null;

    let paragraphs = this.paraCache.get(pageIndex);
    if (!paragraphs) {
      paragraphs = await extractEditableParagraphs(tab.doc.docId, pageIndex);
      this.paraCache.set(pageIndex, paragraphs);
    }

    const normX = (firstRect.left + firstRect.right) * 0.5;
    const normY = (firstRect.top + firstRect.bottom) * 0.5;

    const hit =
      paragraphs.find(
        (p) =>
          normX >= p.normBounds.left - 0.015 &&
          normX <= p.normBounds.right + 0.015 &&
          normY >= p.normBounds.top - 0.015 &&
          normY <= p.normBounds.bottom + 0.015
      ) ?? paragraphs.find((p) => p.text.includes(text.trim()));

    if (!hit) return null;
    return {
      text,
      fontName: hit.fontName,
      fontSizePt: hit.fontSizePt,
      lineHeightPt: hit.lineHeightPt,
      isBold: hit.isBold,
      isItalic: hit.isItalic,
      colorHex: hit.colorHex,
      align: "left",
      maxWidthPt: hit.maxWidthPt,
      singleLineNoWrap: !text.includes("\n") && hit.lineNormRects.length <= 1,
    };
  }

  public async openNewestMatchingText(
    pageIndex: number,
    targetText: string,
    selectAll = true,
    expectedXPt?: number,
    expectedYTopPt?: number
  ): Promise<void> {
    const tab = store.getActiveTab();
    if (!tab) return;
    const slot = this.container.querySelector<HTMLElement>(
      `.pdf-page-slot[data-page-index="${pageIndex}"]`
    );
    if (!slot) return;

    this.paraCache.delete(pageIndex);
    const paras = await extractEditableParagraphs(tab.doc.docId, pageIndex);
    this.paraCache.set(pageIndex, paras);

    if (this.currentToolMode !== "edit-text") {
      store.update((draft) => {
        draft.toolMode = "edit-text";
      });
    }

    const editLayer = slot.querySelector<HTMLElement>(".pdf-edit-layer");
    if (!editLayer) return;
    this.mountHitBoxes(slot, tab, pageIndex, paras);

    const firstLine = targetText.split("\n")[0]?.trim() || targetText;
    const candidates = paras.filter((p) => p.text.includes(firstLine));
    let found: EditableParagraph | undefined;
    if (candidates.length > 0 && expectedXPt !== undefined && expectedYTopPt !== undefined) {
      found = [...candidates].sort((a, b) => {
        const da = Math.hypot(a.boundsPt.left - expectedXPt, a.boundsPt.top - expectedYTopPt);
        const db = Math.hypot(b.boundsPt.left - expectedXPt, b.boundsPt.top - expectedYTopPt);
        if (Math.abs(da - db) > 8) return da - db;
        const maxObjA = Math.max(0, ...a.objectIndices);
        const maxObjB = Math.max(0, ...b.objectIndices);
        return maxObjB - maxObjA;
      })[0];
    } else {
      found = [...candidates].reverse()[0];
    }
    if (found) {
      const fakeEvt = {
        clientX: slot.getBoundingClientRect().left + found.normBounds.right * slot.clientWidth,
        clientY: slot.getBoundingClientRect().top + found.normBounds.top * slot.clientHeight,
      } as MouseEvent;
      await this.openInlineEditor(editLayer, slot, tab, pageIndex, found, fakeEvt, false, selectAll);
    }
  }

  public async openFloatingDraftBox(opts: FloatingDraftOptions): Promise<void> {
    const tab = store.getActiveTab();
    if (!tab) return;
    const pageDim = tab.doc.pages[opts.pageIndex];
    if (!pageDim) return;

    if (this.currentToolMode !== "edit-text") {
      store.update((draft) => {
        draft.toolMode = "edit-text";
      });
    }

    const slot = this.container.querySelector<HTMLElement>(
      `.pdf-page-slot[data-page-index="${opts.pageIndex}"]`
    );
    const editLayer = slot?.querySelector<HTMLElement>(".pdf-edit-layer");
    if (!slot || !editLayer) return;

    const lineHeightPt = opts.lineHeightPt ?? opts.fontSizePt * 1.25;
    const lineCount = Math.max(1, opts.text.split("\n").length);
    const totalH = opts.singleLineNoWrap
      ? opts.fontSizePt * 1.15
      : lineCount * lineHeightPt;

    const draftPara: EditableParagraph = {
      id: `__floating_draft_${Date.now()}`,
      text: opts.text,
      inTableCell: false,
      boundsPt: {
        left: opts.xPt,
        right: opts.xPt + opts.maxWidthPt,
        top: opts.yTopPt,
        bottom: opts.yTopPt - totalH,
      },
      normBounds: {
        left: opts.xPt / pageDim.widthPt,
        right: (opts.xPt + opts.maxWidthPt) / pageDim.widthPt,
        top: 1 - opts.yTopPt / pageDim.heightPt,
        bottom: 1 - (opts.yTopPt - totalH) / pageDim.heightPt,
      },
      lineNormRects: [],
      objectIndices: [],
      fontSizePt: opts.fontSizePt,
      lineHeightPt,
      fontName: opts.fontName,
      isBold: opts.isBold,
      isItalic: opts.isItalic,
      colorHex: opts.colorHex,
      maxWidthPt: opts.maxWidthPt,
      baselineYPt: opts.yTopPt - opts.fontSizePt * 0.85,
    };

    const sr = slot.getBoundingClientRect();
    const pxPerPt = slot.clientWidth / pageDim.widthPt;
    const fakeEvt = {
      clientX: sr.left + (opts.xPt + opts.maxWidthPt) * pxPerPt,
      clientY: sr.top + (pageDim.heightPt - opts.yTopPt) * pxPerPt,
    } as MouseEvent;

    await this.openInlineEditor(
      editLayer,
      slot,
      tab,
      opts.pageIndex,
      draftPara,
      fakeEvt,
      false,
      opts.selectAll ?? true,
      undefined,
      {
        isNewDraft: true,
        singleLineNoWrap: opts.singleLineNoWrap,
        align: opts.align,
      }
    );
  }

  private putHistoryFrame(
    key: string,
    width: number,
    height: number,
    imageData: ImageData
  ): void {
    this.historyFrameCache.delete(key);
    this.historyFrameCache.set(key, { width, height, imageData });
    if (this.historyFrameCache.size > 36) {
      const oldest = this.historyFrameCache.keys().next().value;
      if (oldest !== undefined) {
        this.historyFrameCache.delete(oldest);
      }
    }
  }

  private clearCommitHolds(slot: HTMLElement): void {
    slot.querySelectorAll(".pdf-commit-hold").forEach((el) => el.remove());
  }

  private clearDeferredTimers(): void {
    for (const timer of this.deferredHydrateTimers.values()) {
      window.clearTimeout(timer);
    }
    this.deferredHydrateTimers.clear();
  }

  private clearSlots(): void {
    this.dismissActiveEdit();
    this.clearDeferredTimers();
    this.imageLayer.clearAll();
    this.observer?.disconnect();
    this.observer = null;
    this.renderedKeys.clear();
    this.textLoaded.clear();
    this.charLayoutCache.clear();
    this.selectedPdfState = null;
    this.paraCache.clear();
    this.activeDocId = "";
    this.activePageCount = 0;
    this.activeRevision = 0;
    this.lastZoom = 0;
    this.lastRenderedToolMode = null;
    this.container.innerHTML = "";
  }

  public dismissActiveEdit(): void {
    if (!this.activeEdit) return;
    this.activeEdit.cancel();
  }

  private setRibbonControlsEnabled(enabled: boolean): void {
    const controls = this.ribbonGroup.querySelectorAll<
      HTMLButtonElement | HTMLSelectElement | HTMLInputElement
    >("button, select, input");
    controls.forEach((el) => {
      el.disabled = !enabled;
      if (!enabled && el instanceof HTMLButtonElement) {
        el.classList.remove("active");
      }
    });
  }

  private buildSlots(tab: TabSession, zoom: number): void {
    this.container.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const page of tab.doc.pages) {
      const wPx = Math.round(page.widthPt * PT_TO_PX * zoom);
      const hPx = Math.round(page.heightPt * PT_TO_PX * zoom);

      const slot = document.createElement("div");
      slot.className = "pdf-page-slot";
      slot.dataset.pageIndex = String(page.index);
      slot.style.width = `${wPx}px`;
      slot.style.height = `${hPx}px`;

      const canvas = document.createElement("canvas");
      canvas.className = "pdf-page-canvas";

      const maskLayer = document.createElement("div");
      maskLayer.className = "pdf-mask-layer";

      const selLayer = document.createElement("div");
      selLayer.className = "pdf-sel-layer";

      const textLayer = document.createElement("div");
      textLayer.className = "pdf-text-layer";
      this.bindTextLayerSelection(slot, textLayer, page.index);
      textLayer.addEventListener("contextmenu", (e) => {
        if (this.currentToolMode !== "select") return;
        const activeTab = store.getActiveTab();
        if (!activeTab) return;
        this.imageLayer.tryHandlePoint(slot, activeTab, page.index, e, "contextmenu");
      });

      const searchLayer = document.createElement("div");
      searchLayer.className = "pdf-search-layer";

      const imageLayer = document.createElement("div");
      imageLayer.className = "pdf-image-layer";

      const editLayer = document.createElement("div");
      editLayer.className = "pdf-edit-layer";

      const annotLayer = mountAnnotationLayer(slot, page.index, this.handleAnnotationMutated);
      updateAnnotationLayerMode(annotLayer, this.currentToolMode);

      // Instant double-click anywhere on the page to edit inline
      slot.addEventListener("dblclick", (e) => {
        if (this.currentToolMode === "hand" || isAnnotationTool(this.currentToolMode)) return;
        const t = e.target as HTMLElement;
        if (t.closest(".sticky-note-pin") || t.closest(".sticky-note-popover")) return;
        const activeTab = store.getActiveTab();
        if (!activeTab) return;
        void this.handleDirectDoubleClick(slot, activeTab, page.index, e);
      });

      slot.append(canvas, maskLayer, selLayer, searchLayer, imageLayer, textLayer, editLayer, annotLayer);
      frag.appendChild(slot);
    }

    const addEndBtn = document.createElement("button");
    addEndBtn.type = "button";
    addEndBtn.className = "viewer-add-page-card";
    addEndBtn.title = "Agregar una hoja en blanco al final del documento";
    addEndBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg><span>Agregar hoja en blanco</span>`;
    addEndBtn.addEventListener("click", () => {
      this.onAddBlankAtEnd?.();
    });
    frag.appendChild(addEndBtn);

    this.container.appendChild(frag);
    this.setupObserver();
  }

  private updateSlotSizes(tab: TabSession, zoom: number): void {
    const slots = this.container.querySelectorAll<HTMLElement>(".pdf-page-slot");
    slots.forEach((slot) => {
      const idx = Number(slot.dataset.pageIndex ?? 0);
      const page = tab.doc.pages[idx];
      if (!page) return;
      const wPx = Math.round(page.widthPt * PT_TO_PX * zoom);
      const hPx = Math.round(page.heightPt * PT_TO_PX * zoom);
      slot.style.width = `${wPx}px`;
      slot.style.height = `${hPx}px`;
    });

    this.observer?.disconnect();
    this.setupObserver();
  }

  private setupObserver(): void {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const slot = entry.target as HTMLElement;
          const idx = Number(slot.dataset.pageIndex ?? 0);
          void this.hydrateSlot(slot, idx);
        }
      },
      {
        root: this.container,
        rootMargin: "650px 0px",
        threshold: 0.01,
      }
    );

    const slots = this.container.querySelectorAll<HTMLElement>(".pdf-page-slot");
    slots.forEach((s) => this.observer?.observe(s));
  }

  private async hydrateSlot(slot: HTMLElement, pageIndex: number): Promise<void> {
    const tab = store.getActiveTab();
    if (!tab) return;

    const page = tab.doc.pages[pageIndex];
    if (!page) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const targetWidth = Math.min(
      2200,
      Math.round(page.widthPt * PT_TO_PX * tab.zoom * dpr)
    );
    const key = `${tab.doc.docId}:${tab.doc.revision}:${pageIndex}:${targetWidth}`;

    let cacheHit = false;
    if (this.renderedKeys.get(pageIndex) !== key) {
      this.renderedKeys.set(pageIndex, key);
      const cached = this.historyFrameCache.get(key);
      if (cached) {
        cacheHit = true;
        // Refresh MRU position and paint synchronously in <1ms (0ms Ctrl+Z / Ctrl+Y)
        this.historyFrameCache.delete(key);
        this.historyFrameCache.set(key, cached);
        const canvas = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
        if (canvas) {
          canvas.width = cached.width;
          canvas.height = cached.height;
          canvas.getContext("2d")?.putImageData(cached.imageData, 0, 0);
        }
        this.clearCommitHolds(slot);
      } else {
        try {
          const frame = await renderPageFrame(tab.doc.docId, pageIndex, targetWidth);
          if (this.renderedKeys.get(pageIndex) !== key) return;
          const imgData = new ImageData(
            new Uint8ClampedArray(frame.rgba),
            frame.width,
            frame.height
          );
          this.putHistoryFrame(key, frame.width, frame.height, imgData);
          const canvas = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
          if (canvas) {
            canvas.width = frame.width;
            canvas.height = frame.height;
            canvas.getContext("2d")?.putImageData(imgData, 0, 0);
          }
          this.clearCommitHolds(slot);
        } catch (err) {
          console.error("Render error page", pageIndex, err);
        }
      }
    }

    const prevTimer = this.deferredHydrateTimers.get(pageIndex);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }

    const docIdSnap = tab.doc.docId;
    const revSnap = tab.doc.revision;
    const delayMs = cacheHit ? 140 : 40;

    // Defer secondary parsing (annotations, images, char rects, paragraphs) so rapid Ctrl+Z/Y stays 0ms instant
    const timerId = window.setTimeout(() => {
      this.deferredHydrateTimers.delete(pageIndex);
      const curTab = store.getActiveTab();
      if (
        !curTab ||
        curTab.doc.docId !== docIdSnap ||
        curTab.doc.revision !== revSnap ||
        this.renderedKeys.get(pageIndex) !== key
      ) {
        return;
      }

      const annotKey = `${docIdSnap}:${revSnap}`;
      if (this.annotKeys.get(pageIndex) !== annotKey) {
        this.annotKeys.set(pageIndex, annotKey);
        void refreshAnnotationPins(
          slot,
          docIdSnap,
          pageIndex,
          this.handleAnnotationMutated
        );
      }

      void this.imageLayer.ensurePageImages(slot, curTab, pageIndex);

      if (!this.textLoaded.has(pageIndex)) {
        this.textLoaded.add(pageIndex);
        void getPageTextLayout(docIdSnap, pageIndex)
          .then((chars) => {
            if (this.renderedKeys.get(pageIndex) !== key) return;
            const textLayer = slot.querySelector<HTMLElement>(".pdf-text-layer");
            if (textLayer) {
              this.renderTextLayer(textLayer, chars, pageIndex);
            }
          })
          .catch((err) => {
            console.error("Text layout error page", pageIndex, err);
          });
      }

      if (!this.paraCache.has(pageIndex)) {
        void extractEditableParagraphs(docIdSnap, pageIndex)
          .then((paras) => {
            if (this.activeDocId === docIdSnap && this.renderedKeys.get(pageIndex) === key) {
              this.paraCache.set(pageIndex, paras);
              if (this.currentToolMode === "edit-text") {
                this.mountHitBoxes(slot, curTab, pageIndex, paras);
              }
            }
          })
          .catch(() => undefined);
      } else if (this.currentToolMode === "edit-text") {
        const paras = this.paraCache.get(pageIndex);
        if (paras) this.mountHitBoxes(slot, curTab, pageIndex, paras);
      }
    }, delayMs);

    this.deferredHydrateTimers.set(pageIndex, timerId);
  }

  private updateEditLayersVisibility(tab: TabSession): void {
    const isEdit = this.currentToolMode === "edit-text";
    const isAnnot = isAnnotationTool(this.currentToolMode);
    if (!isEdit) {
      this.dismissActiveEdit();
    }
    this.imageLayer.setToolMode(this.currentToolMode);
    const slots = this.container.querySelectorAll<HTMLElement>(".pdf-page-slot");
    slots.forEach((slot) => {
      const editLayer = slot.querySelector<HTMLElement>(".pdf-edit-layer");
      const textLayer = slot.querySelector<HTMLElement>(".pdf-text-layer");
      const annotLayer = slot.querySelector<HTMLElement>(".pdf-annot-layer");
      if (annotLayer) {
        updateAnnotationLayerMode(annotLayer, this.currentToolMode);
      }
      if (!editLayer) return;
      editLayer.classList.toggle("active", isEdit);
      if (textLayer) {
        textLayer.classList.toggle("disabled", isEdit || isAnnot);
      }
      if (isEdit || isAnnot) {
        this.clearPdfSelection();
      }
      if (!isEdit) {
        editLayer.innerHTML = "";
      } else {
        const idx = Number(slot.dataset.pageIndex ?? 0);
        const cached = this.paraCache.get(idx);
        if (cached) {
          this.mountHitBoxes(slot, tab, idx, cached);
        } else {
          const rect = slot.getBoundingClientRect();
          const viewRect = this.container.getBoundingClientRect();
          if (rect.bottom >= viewRect.top - 500 && rect.top <= viewRect.bottom + 500) {
            void this.ensureEditableParagraphs(slot, tab, idx);
          }
        }
      }
    });
  }

  private async handleDirectDoubleClick(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    event: MouseEvent
  ): Promise<void> {
    window.getSelection()?.removeAllRanges();
    const rect = slot.getBoundingClientRect();
    const normX = (event.clientX - rect.left) / Math.max(1, rect.width);
    const normY = (event.clientY - rect.top) / Math.max(1, rect.height);

    let paragraphs = this.paraCache.get(pageIndex);
    if (!paragraphs) {
      paragraphs = await extractEditableParagraphs(tab.doc.docId, pageIndex);
      this.paraCache.set(pageIndex, paragraphs);
    }

    const hit = paragraphs.find(
      (p) =>
        normX >= p.normBounds.left - 0.01 &&
        normX <= p.normBounds.right + 0.01 &&
        normY >= p.normBounds.top - 0.01 &&
        normY <= p.normBounds.bottom + 0.01
    );
    if (!hit) return;

    if (this.currentToolMode !== "edit-text") {
      store.update((draft) => {
        draft.toolMode = "edit-text";
        draft.activeRibbon = "home";
        draft.statusMessage =
          "Edición directa: escribe ahí mismo (Enter aplica · Esc cancela)";
      });
    } else if (store.get().activeRibbon !== "home") {
      store.update((draft) => {
        draft.activeRibbon = "home";
      });
    }

    const editLayer = slot.querySelector<HTMLElement>(".pdf-edit-layer");
    if (editLayer) {
      await this.openInlineEditor(editLayer, slot, tab, pageIndex, hit, event, false);
    }
  }

  private async ensureEditableParagraphs(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number
  ): Promise<void> {
    let paragraphs = this.paraCache.get(pageIndex);
    if (!paragraphs) {
      try {
        paragraphs = await extractEditableParagraphs(tab.doc.docId, pageIndex);
        this.paraCache.set(pageIndex, paragraphs);
      } catch (err) {
        console.error("Extract paragraphs error:", err);
        return;
      }
    }
    this.mountHitBoxes(slot, tab, pageIndex, paragraphs);
  }

  private mountHitBoxes(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    paragraphs: EditableParagraph[]
  ): void {
    const editLayer = slot.querySelector<HTMLElement>(".pdf-edit-layer");
    if (!editLayer || this.currentToolMode !== "edit-text") return;
    if (editLayer.querySelector(".inline-pdf-editor")) return;

    editLayer.innerHTML = "";

    for (const para of paragraphs) {
      const hit = document.createElement("div");
      hit.className = "edit-para-hit";
      hit.dataset.paraId = para.id;
      hit.style.left = `${(para.normBounds.left * 100).toFixed(3)}%`;
      hit.style.top = `${(para.normBounds.top * 100).toFixed(3)}%`;
      hit.style.width = `${Math.max(1.5, (para.normBounds.right - para.normBounds.left) * 100).toFixed(3)}%`;
      hit.style.height = `${Math.max(1.2, (para.normBounds.bottom - para.normBounds.top) * 100).toFixed(3)}%`;

      let justDraggedAt = 0;

      hit.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        let didDrag = false;
        const previewRects: HTMLElement[] = [];
        const slotRect = slot.getBoundingClientRect();
        const slotH = Math.max(1, slotRect.height);
        const lines = para.lineNormRects.length > 0 ? para.lineNormRects : [para.normBounds];

        const lineIndexAtClientY = (cy: number): number => {
          const normY = (cy - slotRect.top) / slotH;
          let bestIdx = 0;
          let bestDist = Infinity;
          for (let i = 0; i < lines.length; i++) {
            const lr = lines[i];
            if (normY >= lr.top && normY <= lr.bottom) return i;
            const mid = (lr.top + lr.bottom) * 0.5;
            const d = Math.abs(normY - mid);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = i;
            }
          }
          return bestIdx;
        };

        const startLineIdx = lineIndexAtClientY(startY);

        const clearPreviews = () => {
          while (previewRects.length > 0) {
            previewRects.pop()?.remove();
          }
        };

        const onMove = (me: MouseEvent) => {
          if (!didDrag && Math.hypot(me.clientX - startX, me.clientY - startY) < 4) return;
          didDrag = true;
          clearPreviews();

          const curLineIdx = lineIndexAtClientY(me.clientY);
          const minL = Math.min(startLineIdx, curLineIdx);
          const maxL = Math.max(startLineIdx, curLineIdx);
          const forward = curLineIdx > startLineIdx || (curLineIdx === startLineIdx && me.clientX >= startX);
          const firstPtX = (forward ? startX : me.clientX) - slotRect.left;
          const lastPtX = (forward ? me.clientX : startX) - slotRect.left;
          const slotW = Math.max(1, slotRect.width);

          for (let li = minL; li <= maxL; li++) {
            const lr = lines[li];
            const lrLeft = lr.left * slotW;
            const lrRight = lr.right * slotW;
            const segLeft = li === minL ? Math.max(lrLeft, Math.min(lrRight, firstPtX)) : lrLeft;
            const segRight = li === maxL ? Math.max(lrLeft, Math.min(lrRight, lastPtX)) : lrRight;
            const box = document.createElement("div");
            box.className = "edit-drag-preview";
            box.style.left = `${Math.min(segLeft, segRight).toFixed(1)}px`;
            box.style.top = `${(lr.top * slotH).toFixed(1)}px`;
            box.style.width = `${Math.max(4, Math.abs(segRight - segLeft)).toFixed(1)}px`;
            box.style.height = `${Math.max(8, (lr.bottom - lr.top) * slotH).toFixed(1)}px`;
            editLayer.appendChild(box);
            previewRects.push(box);
          }
        };

        const onUp = (me: MouseEvent) => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          clearPreviews();
          if (didDrag) {
            justDraggedAt = Date.now();
            void this.openInlineEditor(
              editLayer,
              slot,
              tab,
              pageIndex,
              para,
              me,
              false,
              false,
              { clientX: startX, clientY: startY }
            );
          }
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      hit.addEventListener("click", (e) => {
        e.stopPropagation();
        if (Date.now() - justDraggedAt < 80) {
          justDraggedAt = 0;
          return;
        }
        void this.openInlineEditor(editLayer, slot, tab, pageIndex, para, e, false);
      });
      hit.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        void this.openInlineEditor(editLayer, slot, tab, pageIndex, para, e, false);
      });
      editLayer.appendChild(hit);
    }
  }

  private sampleBackgroundRgb(
    slot: HTMLElement,
    normRect: { left: number; top: number; bottom: number }
  ): string {
    const canvas = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
    if (!canvas || canvas.width === 0 || canvas.height === 0) return "#ffffff";
    const ctx = canvas.getContext("2d");
    if (!ctx) return "#ffffff";

    // Sample a couple of pixels just outside the text glyph left edge
    const sx = Math.max(0, Math.min(canvas.width - 1, Math.round(normRect.left * canvas.width) - 2));
    const sy = Math.max(
      0,
      Math.min(canvas.height - 1, Math.round(((normRect.top + normRect.bottom) * 0.5) * canvas.height))
    );
    const data = ctx.getImageData(sx, sy, 1, 1).data;
    // Only use non-dark background color so we never accidentally sample a black border line
    if (data[0] > 180 && data[1] > 180 && data[2] > 180) {
      return `rgb(${data[0]}, ${data[1]}, ${data[2]})`;
    }
    return "#ffffff";
  }

  private normalizeFontChoice(fontName: string): string {
    const lower = fontName.toLowerCase();
    if (lower.includes("arial narrow") || lower.includes("arialnarrow") || lower.includes("arialn")) {
      return "Arial Narrow";
    }
    if (lower.includes("calibri")) return "Calibri";
    if (lower.includes("verdana")) return "Verdana";
    if (lower.includes("tahoma")) return "Tahoma";
    if (lower.includes("segoe")) return "Segoe UI";
    if (lower.includes("trebuchet") || lower.includes("trebuc")) return "Trebuchet MS";
    if (lower.includes("times") || lower.includes("serif") || lower.includes("garamond")) {
      return "Times New Roman";
    }
    if (lower.includes("georgia")) return "Georgia";
    if (lower.includes("courier") || lower.includes("consolas") || lower.includes("mono")) {
      return "Courier New";
    }
    return "Arial";
  }

  private mapCssFontFamily(fontName: string): string {
    const choice = this.normalizeFontChoice(fontName);
    const stacks: Record<string, string> = {
      "Arial Narrow": '"Arial Narrow", Arial, sans-serif',
      Calibri: 'Calibri, Arial, "Segoe UI", sans-serif',
      Verdana: "Verdana, Geneva, sans-serif",
      Tahoma: "Tahoma, Geneva, sans-serif",
      "Segoe UI": '"Segoe UI", Arial, sans-serif',
      "Trebuchet MS": '"Trebuchet MS", Arial, sans-serif',
      Georgia: "Georgia, serif",
      "Times New Roman": '"Times New Roman", Georgia, serif',
      "Courier New": '"Courier New", Consolas, monospace',
      Arial: 'Arial, "Segoe UI", sans-serif',
    };
    return stacks[choice] ?? stacks.Arial;
  }

  private findCharOffsetAtPoint(
    text: string,
    clickOffsetX: number,
    fontCss: string,
    isDragEnd = false
  ): number {
    const ctx = this.measureCanvas.getContext("2d");
    if (!ctx || clickOffsetX <= 0) return 0;
    ctx.font = fontCss;
    if (isDragEnd) {
      let idx = 0;
      for (let i = 1; i <= text.length; i++) {
        const prevW = ctx.measureText(text.slice(0, i - 1)).width;
        const curW = ctx.measureText(text.slice(0, i)).width;
        const thresh = prevW + (curW - prevW) * 0.24;
        if (clickOffsetX >= thresh) {
          idx = i;
        } else {
          break;
        }
      }
      return idx;
    }
    let bestIdx = text.length;
    let bestDiff = Infinity;
    for (let i = 0; i <= text.length; i++) {
      const w = ctx.measureText(text.slice(0, i)).width;
      const diff = Math.abs(w - clickOffsetX);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private getWordRangeAt(text: string, index: number): [number, number] {
    if (!text) return [0, 0];
    const clamped = Math.min(Math.max(0, index), text.length - 1);
    const isWordChar = (ch: string) => /[\p{L}\p{N}_-]/u.test(ch);
    let start = clamped;
    let end = clamped + 1;
    if (isWordChar(text[clamped])) {
      while (start > 0 && isWordChar(text[start - 1])) start--;
      while (end < text.length && isWordChar(text[end])) end++;
    } else {
      while (start > 0 && !/\s/.test(text[start - 1])) start--;
      while (end < text.length && !/\s/.test(text[end])) end++;
    }
    return [start, end];
  }

  private buildVisualLines(
    text: string,
    maxWidthPx: number,
    fontCss: string
  ): { startIdx: number; text: string }[] {
    const ctx = this.measureCanvas.getContext("2d");
    const result: { startIdx: number; text: string }[] = [];
    if (!ctx || maxWidthPx <= 0) {
      let pos = 0;
      for (const ln of text.split("\n")) {
        result.push({ startIdx: pos, text: ln });
        pos += ln.length + 1;
      }
      return result;
    }

    ctx.font = fontCss;
    let offset = 0;
    const hardLines = text.split("\n");
    for (const hard of hardLines) {
      if (!hard) {
        result.push({ startIdx: offset, text: "" });
        offset += 1;
        continue;
      }
      let curStart = 0;
      let i = 0;
      while (i < hard.length) {
        const nextSpace = hard.indexOf(" ", i);
        const tokenEnd = nextSpace === -1 ? hard.length : nextSpace + 1;
        const candidate = hard.slice(curStart, tokenEnd);
        if (ctx.measureText(candidate).width > maxWidthPx && i > curStart) {
          result.push({ startIdx: offset + curStart, text: hard.slice(curStart, i) });
          curStart = i;
        } else {
          i = tokenEnd;
        }
      }
      result.push({ startIdx: offset + curStart, text: hard.slice(curStart) });
      offset += hard.length + 1;
    }
    return result;
  }

  private async openInlineEditor(
    editLayer: HTMLElement,
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    para: EditableParagraph,
    clickEvent: MouseEvent,
    selectWord: boolean,
    selectAll = false,
    dragStartEvent?: { clientX: number; clientY: number },
    draftOptions?: {
      isNewDraft: true;
      singleLineNoWrap: boolean;
      align: "left" | "center" | "right";
    }
  ): Promise<void> {
    this.imageLayer.clearSelection();
    this.imageLayer.closeContextMenu();
    this.clearPdfSelection();
    window.setTimeout(() => this.clearPdfSelection(), 0);
    const pageDim = tab.doc.pages[pageIndex];
    if (!pageDim) return;

    const isNewDraft = Boolean(draftOptions?.isNewDraft);
    const pxPerPt = slot.clientWidth / pageDim.widthPt;
    const isSingleLine = draftOptions
      ? draftOptions.singleLineNoWrap
      : !para.text.includes("\n") &&
        para.boundsPt.top - para.boundsPt.bottom < para.fontSizePt * 1.9;
    const initialLeftPx = para.boundsPt.left * pxPerPt;
    const baselineAdjustPt = isSingleLine
      ? para.fontSizePt * 0.09
      : Math.max(0, (para.lineHeightPt - para.fontSizePt) * 0.42);
    const initialTopPx = (pageDim.heightPt - para.boundsPt.top - baselineAdjustPt) * pxPerPt;

    // If interacting with the paragraph already open, update selection range accurately
    if (
      !isNewDraft &&
      this.activeEdit &&
      this.activeEdit.paraId === para.id &&
      this.activeEdit.pageIndex === pageIndex
    ) {
      const ta = this.activeEdit.textarea;
      const slotRect = slot.getBoundingClientRect();
      const taLeft = Number(ta.dataset.textLeftPx ?? parseFloat(ta.style.left || String(initialLeftPx)));
      const taTop = Number(ta.dataset.textTopPx ?? parseFloat(ta.style.top || String(initialTopPx)));
      const taW = Number(ta.dataset.textWidthPx ?? parseFloat(ta.style.width || "0"));
      const fontCss = `${ta.style.fontStyle} ${ta.style.fontWeight} ${ta.style.fontSize} ${ta.style.fontFamily}`;
      const linePx = parseFloat(ta.style.lineHeight) || parseFloat(ta.style.fontSize || "14") * 1.15;
      const vLines = ta.style.whiteSpace === "pre"
        ? [{ startIdx: 0, text: ta.value }]
        : this.buildVisualLines(ta.value, taW, fontCss);
      const getOff = (cx: number, cy: number) => {
        const row = Math.max(0, Math.min(vLines.length - 1, Math.floor((cy - (slotRect.top + taTop)) / Math.max(1, linePx))));
        return vLines[row].startIdx + this.findCharOffsetAtPoint(vLines[row].text, cx - (slotRect.left + taLeft), fontCss);
      };
      const charOffset = getOff(clickEvent.clientX, clickEvent.clientY);
      ta.focus();
      if (dragStartEvent) {
        const sOff = getOff(dragStartEvent.clientX, dragStartEvent.clientY);
        ta.setSelectionRange(Math.min(sOff, charOffset), Math.max(sOff, charOffset));
      } else if (selectWord) {
        const [ws, we] = this.getWordRangeAt(ta.value, charOffset);
        ta.setSelectionRange(ws, we);
      } else {
        ta.setSelectionRange(charOffset, charOffset);
      }
      return;
    }

    if (this.isOpeningEditor) return;
    this.isOpeningEditor = true;

    try {
      if (this.activeEdit) {
        await this.activeEdit.commit();
        if (!isNewDraft) {
          const freshList =
            this.paraCache.get(pageIndex) ??
            (await extractEditableParagraphs(tab.doc.docId, pageIndex));
          this.paraCache.set(pageIndex, freshList);
          para =
            freshList.find((p) => p.id === para.id) ??
            freshList.find((p) => p.text === para.text) ??
            para;
        }
      }

      let rawFontName = para.fontName;
      let fontName = this.normalizeFontChoice(para.fontName);
      let fontSizePt = para.fontSizePt;
      let lineHeightRatio = Math.max(1.05, para.lineHeightPt / Math.max(1, para.fontSizePt));
      let isBold = para.isBold;
      let isItalic = para.isItalic;
      let colorHex = para.colorHex;
      let align: "left" | "center" | "right" = draftOptions?.align ?? "left";
      let dirty = false;
      let closed = false;

      const pageCanvas = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
      let preEditSnapshot: ImageData | null = null;
      let cleanBgApplied = isNewDraft;
      if (!isNewDraft && pageCanvas && pageCanvas.width > 0 && pageCanvas.height > 0) {
        try {
          preEditSnapshot =
            pageCanvas.getContext("2d")?.getImageData(0, 0, pageCanvas.width, pageCanvas.height) ??
            null;
        } catch {
          preEditSnapshot = null;
        }
      }

      // Brief fallback mask ONLY while renderPageExcludingFrame removes the edited glyphs (~15ms).
      // New floating boxes (Título / Subtítulo / Párrafo) NEVER create a background box.
      const maskLayer = slot.querySelector<HTMLElement>(".pdf-mask-layer");
      if (!isNewDraft && maskLayer) {
        const bgSample = this.sampleBackgroundRgb(slot, para.normBounds);
        maskLayer.innerHTML = "";
        const rectsToMask =
          para.lineNormRects.length > 0 ? para.lineNormRects : [para.normBounds];
        for (const r of rectsToMask) {
          const patch = document.createElement("div");
          patch.style.position = "absolute";
          patch.style.left = `calc(${(r.left * 100).toFixed(3)}% - 0.5px)`;
          patch.style.top = `calc(${(r.top * 100).toFixed(3)}% - 0.5px)`;
          patch.style.width = `calc(${((r.right - r.left) * 100).toFixed(3)}% + 1.5px)`;
          patch.style.height = `calc(${((r.bottom - r.top) * 100).toFixed(3)}% + 1px)`;
          patch.style.background = bgSample;
          maskLayer.appendChild(patch);
        }
      } else if (maskLayer) {
        maskLayer.innerHTML = "";
      }

      const clearMask = () => {
        if (maskLayer) maskLayer.innerHTML = "";
      };

      if (!isNewDraft && para.objectIndices.length > 0 && pageCanvas && pageCanvas.width > 0) {
        const reqWidth = pageCanvas.width;
        void renderPageExcludingFrame(tab.doc.docId, pageIndex, reqWidth, para.objectIndices)
          .then((cleanFrame) => {
            if (closed) return;
            const c = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
            if (c && c.width === cleanFrame.width && c.height === cleanFrame.height) {
              const ctx = c.getContext("2d");
              if (ctx) {
                ctx.putImageData(
                  new ImageData(
                    new Uint8ClampedArray(cleanFrame.rgba),
                    cleanFrame.width,
                    cleanFrame.height
                  ),
                  0,
                  0
                );
                cleanBgApplied = true;
                clearMask();
              }
            }
          })
          .catch(() => undefined);
      }

      const textarea = document.createElement("textarea");
      textarea.className = "inline-pdf-editor";
      textarea.rows = 1;
      textarea.value = para.text;
      textarea.spellcheck = false;

      let singleLineNoWrap = draftOptions ? draftOptions.singleLineNoWrap : isSingleLine;
      let widthManuallyResized = false;
      let wrapWidthPt = para.maxWidthPt;
      let curLeftPx = initialLeftPx;
      let curTopPx = initialTopPx;
      let curWidthPx = isSingleLine
        ? isNewDraft
          ? 48
          : Math.max(36, (para.boundsPt.right - para.boundsPt.left) * pxPerPt + 8)
        : Math.max(48, para.maxWidthPt * pxPerPt);

      // Canva-style continuous thicker rounded frame with move-edges, corner font-scalers, and side wrap-handles
      const boxFrame = document.createElement("div");
      boxFrame.className = "inline-box-frame";
      boxFrame.tabIndex = -1;

      let boxSelected = false;

      const selectBoxFrame = () => {
        boxSelected = true;
        boxFrame.classList.add("box-selected");
        boxFrame.focus({ preventScroll: true });
      };

      const focusTextareaForTyping = () => {
        boxSelected = false;
        boxFrame.classList.remove("box-selected");
        textarea.focus({ preventScroll: true });
      };

      const edgeClasses = ["box-edge-n", "box-edge-s", "box-edge-w", "box-edge-e"] as const;
      const cornerNames = ["nw", "ne", "sw", "se"] as const;
      const sideNames = ["w", "e"] as const;

      for (const ec of edgeClasses) {
        const edge = document.createElement("div");
        edge.className = `box-edge ${ec}`;
        edge.title = "Clic para seleccionar (Supr borra) · Arrastra para mover";
        edge.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const startX = e.clientX;
          const startY = e.clientY;
          const startLeft = curLeftPx;
          const startTop = curTopPx;

          const onMove = (me: MouseEvent) => {
            curLeftPx = startLeft + (me.clientX - startX);
            curTopPx = startTop + (me.clientY - startY);
            syncStyle();
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            selectBoxFrame();
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
        boxFrame.appendChild(edge);
      }

      const fontFamilySel = this.ribbonGroup.querySelector<HTMLSelectElement>("#fmtFontFamily")!;
      const fontSizeSel = this.ribbonGroup.querySelector<HTMLSelectElement>("#fmtFontSize")!;
      const btnSizeUp = this.ribbonGroup.querySelector<HTMLButtonElement>("#fmtSizeUp")!;
      const btnSizeDown = this.ribbonGroup.querySelector<HTMLButtonElement>("#fmtSizeDown")!;
      const btnBold = this.ribbonGroup.querySelector<HTMLButtonElement>("#fmtBold")!;
      const btnItalic = this.ribbonGroup.querySelector<HTMLButtonElement>("#fmtItalic")!;
      const colorInput = this.ribbonGroup.querySelector<HTMLInputElement>("#fmtColor")!;
      const btnAlignL = this.ribbonGroup.querySelector<HTMLButtonElement>("#fmtAlignLeft")!;
      const btnAlignC = this.ribbonGroup.querySelector<HTMLButtonElement>("#fmtAlignCenter")!;
      const btnAlignR = this.ribbonGroup.querySelector<HTMLButtonElement>("#fmtAlignRight")!;

      const syncRibbonUI = () => {
        if (!Array.from(fontFamilySel.options).some((o) => o.value === fontName)) {
          fontFamilySel.add(new Option(fontName, fontName));
        }
        fontFamilySel.value = fontName;
        const sizeLabel = String(Number(fontSizePt.toFixed(1)));
        if (!Array.from(fontSizeSel.options).some((o) => o.value === sizeLabel)) {
          fontSizeSel.add(new Option(sizeLabel, sizeLabel));
        }
        fontSizeSel.value = sizeLabel;
        btnBold.classList.toggle("active", isBold);
        btnItalic.classList.toggle("active", isItalic);
        colorInput.value = colorHex;
        btnAlignL.classList.toggle("active", align === "left");
        btnAlignC.classList.toggle("active", align === "center");
        btnAlignR.classList.toggle("active", align === "right");
      };

      const PAD_X = 2;
      const PAD_Y = 1;

      const measureMaxLinePx = (): number => {
        const ctx = this.measureCanvas.getContext("2d");
        if (!ctx) return curWidthPx;
        const fontPx = fontSizePt * pxPerPt;
        ctx.font = `${isItalic ? "italic " : ""}${isBold ? "700 " : "400 "}${fontPx.toFixed(2)}px ${this.mapCssFontFamily(fontName)}`;
        let maxW = 28;
        for (const ln of textarea.value.split("\n")) {
          maxW = Math.max(maxW, ctx.measureText(ln || " ").width);
        }
        return maxW + 14;
      };

      const syncStyle = () => {
        const fontPx = fontSizePt * pxPerPt;
        const singleTight = isSingleLine && !textarea.value.includes("\n") && !widthManuallyResized;
        const effectiveLinePt = singleTight ? fontSizePt * 1.06 : fontSizePt * lineHeightRatio;
        textarea.style.left = `${(curLeftPx - PAD_X).toFixed(1)}px`;
        textarea.style.top = `${(curTopPx - PAD_Y).toFixed(1)}px`;
        textarea.style.fontSize = `${fontPx.toFixed(2)}px`;
        textarea.style.lineHeight = `${(effectiveLinePt * pxPerPt).toFixed(2)}px`;
        textarea.style.fontFamily = this.mapCssFontFamily(fontName);
        textarea.style.fontWeight = isBold ? "700" : "400";
        textarea.style.fontStyle = isItalic ? "italic" : "normal";
        textarea.style.color = colorHex;
        textarea.style.textAlign = align;
        textarea.style.whiteSpace = singleLineNoWrap ? "pre" : "pre-wrap";

        if (!widthManuallyResized && isSingleLine && !textarea.value.includes("\n") && align === "left") {
          const origSpanPx =
            !isNewDraft && !dirty && textarea.value === para.text
              ? (para.boundsPt.right - para.boundsPt.left) * pxPerPt + 6
              : 0;
          curWidthPx = Math.max(28, measureMaxLinePx(), origSpanPx);
          if (!isNewDraft && !dirty && textarea.value === para.text && textarea.value.length > 1) {
            const pdfTextPx = (para.boundsPt.right - para.boundsPt.left) * pxPerPt;
            const cssTextPx = Math.max(1, measureMaxLinePx() - 14);
            const perChar = (pdfTextPx - cssTextPx) / (textarea.value.length - 1);
            if (Math.abs(perChar) <= 0.9 && pdfTextPx > 12) {
              textarea.style.letterSpacing = `${perChar.toFixed(3)}px`;
            } else {
              textarea.style.letterSpacing = "normal";
            }
          } else {
            textarea.style.letterSpacing = "normal";
          }
        } else if (!widthManuallyResized) {
          textarea.style.letterSpacing = "normal";
          curWidthPx = Math.max(48, wrapWidthPt * pxPerPt * 1.03);
        } else {
          textarea.style.letterSpacing = "normal";
        }

        const totalW = curWidthPx + PAD_X * 2;
        textarea.style.width = `${totalW.toFixed(1)}px`;
        textarea.style.height = "1px";
        const contentH = singleTight
          ? isNewDraft
            ? fontPx * 1.12
            : Math.max(fontPx * 1.08, (para.boundsPt.top - para.boundsPt.bottom) * pxPerPt * (fontSizePt / Math.max(1, para.fontSizePt)) + 2)
          : Math.max(textarea.scrollHeight - PAD_Y * 2, fontPx * 1.08);
        const totalH = contentH + PAD_Y * 2;
        textarea.style.height = `${totalH.toFixed(1)}px`;

        textarea.dataset.textLeftPx = curLeftPx.toFixed(1);
        textarea.dataset.textTopPx = curTopPx.toFixed(1);
        textarea.dataset.textWidthPx = curWidthPx.toFixed(1);

        boxFrame.style.left = `${(curLeftPx - PAD_X).toFixed(1)}px`;
        boxFrame.style.top = `${(curTopPx - PAD_Y).toFixed(1)}px`;
        boxFrame.style.width = `${totalW.toFixed(1)}px`;
        boxFrame.style.height = `${totalH.toFixed(1)}px`;
        syncRibbonUI();
      };

      // Corner handles scale both the box AND the font size proportionally (Canva behavior)
      for (const corner of cornerNames) {
        const handle = document.createElement("div");
        handle.className = `box-corner box-corner-${corner}`;
        handle.title = "Arrastra una esquina para agrandar o achicar la caja y su letra";
        handle.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const startX = e.clientX;
          const startY = e.clientY;
          const startLeft = curLeftPx;
          const startTop = curTopPx;
          const startW = Math.max(24, curWidthPx);
          const startH = Math.max(
            14,
            boxFrame.offsetHeight ? boxFrame.offsetHeight - PAD_Y * 2 : fontSizePt * pxPerPt
          );
          const startFontPt = fontSizePt;
          const startWrapPt = wrapWidthPt;

          const onMove = (me: MouseEvent) => {
            const dx = me.clientX - startX;
            const dy = me.clientY - startY;
            const deltaW = corner.includes("e") ? dx : -dx;
            const deltaH = corner.includes("s") ? dy : -dy;
            const denom = startW * startW + startH * startH;
            const rawScale = 1 + (deltaW * startW + deltaH * startH) / Math.max(1, denom);
            const nextFontPt = Math.max(5, Math.min(144, startFontPt * rawScale));
            const appliedScale = nextFontPt / Math.max(1, startFontPt);

            const nextW = Math.max(24, startW * appliedScale);
            const nextH = Math.max(12, startH * appliedScale);
            curLeftPx = corner.includes("w") ? startLeft + (startW - nextW) : startLeft;
            curTopPx = corner.includes("n") ? startTop + (startH - nextH) : startTop;
            fontSizePt = Number(nextFontPt.toFixed(2));
            wrapWidthPt = Math.max(20, startWrapPt * appliedScale);
            if (widthManuallyResized || !isSingleLine || align !== "left") {
              curWidthPx = nextW;
            }
            dirty = true;
            syncStyle();
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            textarea.focus();
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
        boxFrame.appendChild(handle);
      }

      // Side handles change wrapping width only without altering font size
      for (const side of sideNames) {
        const handle = document.createElement("div");
        handle.className = `box-side box-side-${side}`;
        handle.title = "Arrastra lateralmente para ajustar el ancho de la caja";
        handle.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const startX = e.clientX;
          const startLeft = curLeftPx;
          const startW = Math.max(28, curWidthPx);

          const onMove = (me: MouseEvent) => {
            const mx = me.clientX - startX;
            const nextW = Math.max(28, side === "e" ? startW + mx : startW - mx);
            curLeftPx = side === "w" ? startLeft + (startW - nextW) : startLeft;
            widthManuallyResized = true;
            singleLineNoWrap = false;
            curWidthPx = nextW;
            wrapWidthPt = nextW / pxPerPt;
            dirty = true;
            syncStyle();
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            textarea.focus();
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
        boxFrame.appendChild(handle);
      }

      const activeHits: HTMLElement[] = [];
      editLayer.querySelectorAll<HTMLElement>(".edit-para-hit").forEach((el) => {
        if (el.dataset.paraId === para.id) {
          el.style.pointerEvents = "none";
          activeHits.push(el);
        }
      });

      const isInsideKeepAliveTarget = (target: HTMLElement | null): boolean => {
        if (!target) return false;
        return Boolean(
          target === textarea ||
            textarea.contains(target) ||
            target === boxFrame ||
            boxFrame.contains(target) ||
            target.closest(".ribbon-bar") ||
            target.closest(".ribbon-tabs") ||
            target.closest(".word-header") ||
            target.closest(".scarlet-context-menu")
        );
      };

      const onDocMouseDown = (e: MouseEvent) => {
        if (closed) return;
        const target = e.target as HTMLElement | null;
        const br = boxFrame.getBoundingClientRect();
        const insideRect =
          br.width > 0 &&
          br.height > 0 &&
          e.clientX >= br.left - 3 &&
          e.clientX <= br.right + 3 &&
          e.clientY >= br.top - 3 &&
          e.clientY <= br.bottom + 3;

        if (insideRect || isInsideKeepAliveTarget(target)) {
          if (
            target &&
            !target.closest(".box-edge") &&
            !target.closest(".box-corner") &&
            !target.closest(".box-side") &&
            !target.closest(".ribbon-bar") &&
            !target.closest(".ribbon-tabs") &&
            !target.closest(".word-header") &&
            !target.closest(".scarlet-context-menu")
          ) {
            boxSelected = false;
            boxFrame.classList.remove("box-selected");
            if (target !== textarea && !textarea.contains(target)) {
              window.setTimeout(() => {
                if (!closed && document.activeElement !== textarea) {
                  textarea.focus({ preventScroll: true });
                }
              }, 0);
            }
          }
          return;
        }

        // Ignore clicks on the main viewport scrollbar track itself
        if (target === this.container && e.clientX > this.container.clientWidth) {
          return;
        }

        // Only close the red box when the user genuinely clicks OUTSIDE it
        const dxPt = (curLeftPx - initialLeftPx) / pxPerPt;
        const dyPt = -(curTopPx - initialTopPx) / pxPerPt;
        const moved = Math.abs(dxPt) > 0.25 || Math.abs(dyPt) > 0.25;
        if (isNewDraft) {
          if (textarea.value.trim().length > 0) {
            void commit();
          } else {
            cancel();
          }
        } else if (dirty || moved || textarea.value !== para.text) {
          void commit();
        } else {
          cancel();
        }
      };

      document.addEventListener("mousedown", onDocMouseDown, true);

      const createCommitHold = (includeMaskFallback: boolean): HTMLElement => {
        const hold = document.createElement("div");
        hold.className = "pdf-commit-hold";
        if (includeMaskFallback && maskLayer && maskLayer.childNodes.length > 0) {
          while (maskLayer.firstChild) {
            const child = maskLayer.firstChild as HTMLElement;
            child.style.zIndex = "1";
            hold.appendChild(child);
          }
        }
        if (textarea.value.length > 0) {
          const mirror = document.createElement("div");
          mirror.className = "pdf-commit-hold-text";
          mirror.style.left = textarea.style.left;
          mirror.style.top = textarea.style.top;
          mirror.style.width = textarea.style.width;
          mirror.style.height = textarea.style.height;
          mirror.style.fontSize = textarea.style.fontSize;
          mirror.style.lineHeight = textarea.style.lineHeight;
          mirror.style.fontFamily = textarea.style.fontFamily;
          mirror.style.fontWeight = textarea.style.fontWeight;
          mirror.style.fontStyle = textarea.style.fontStyle;
          mirror.style.color = textarea.style.color;
          mirror.style.textAlign = textarea.style.textAlign;
          mirror.style.whiteSpace = textarea.style.whiteSpace;
          mirror.style.letterSpacing = textarea.style.letterSpacing;
          mirror.style.zIndex = "2";
          mirror.textContent = textarea.value;
          hold.appendChild(mirror);
        }
        slot.appendChild(hold);
        window.setTimeout(() => hold.remove(), 2500);
        return hold;
      };

      const cleanupEditor = (restoreCanvas = false) => {
        document.removeEventListener("mousedown", onDocMouseDown, true);
        for (const el of activeHits) {
          el.style.pointerEvents = "";
        }
        clearMask();
        boxFrame.remove();
        textarea.remove();
        this.activeEdit = null;
        this.setRibbonControlsEnabled(false);
        if (restoreCanvas && preEditSnapshot) {
          const c = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
          if (c && c.width === preEditSnapshot.width && c.height === preEditSnapshot.height) {
            c.getContext("2d")?.putImageData(preEditSnapshot, 0, 0);
          }
        }
      };

      const cancel = () => {
        if (closed) return;
        closed = true;
        cleanupEditor(true);
      };

      const getSnapshot = (): RichCopiedText => {
        const s0 = textarea.selectionStart ?? 0;
        const s1 = textarea.selectionEnd ?? 0;
        const text =
          s1 > s0 ? textarea.value.slice(s0, s1) : textarea.value;
        return {
          text,
          fontName: rawFontName,
          fontSizePt,
          lineHeightPt: fontSizePt * lineHeightRatio,
          isBold,
          isItalic,
          colorHex,
          align,
          maxWidthPt: Math.max(wrapWidthPt, curWidthPx / pxPerPt),
          singleLineNoWrap: singleLineNoWrap && !text.includes("\n"),
        };
      };

      const applyStyle = (style: RichCopiedText) => {
        rawFontName = style.fontName;
        fontName = this.normalizeFontChoice(style.fontName);
        fontSizePt = style.fontSizePt;
        lineHeightRatio = Math.max(1.05, style.lineHeightPt / Math.max(1, style.fontSizePt));
        isBold = style.isBold;
        isItalic = style.isItalic;
        colorHex = style.colorHex;
        align = style.align;
        dirty = true;
        syncStyle();
        textarea.focus();
      };

      let commitPromise: Promise<void> | null = null;
      const commit = async () => {
        if (commitPromise) return commitPromise;
        if (closed) return;
        closed = true;
        commitPromise = (async () => {
          const newText = textarea.value;

          if (isNewDraft) {
            if (!newText.trim()) {
              cleanupEditor(false);
              return;
            }
            const hold = createCommitHold(false);
            const singleTight =
              isSingleLine && !newText.includes("\n") && !widthManuallyResized;
            const effectiveLinePt = singleTight
              ? fontSizePt * 1.06
              : fontSizePt * lineHeightRatio;
            const finalXPt = Math.max(0, curLeftPx / pxPerPt);
            const finalYTopPt =
              pageDim.heightPt -
              curTopPx / pxPerPt -
              Math.max(0, (effectiveLinePt - fontSizePt) * 0.5);
            const finalMaxW = Math.max(24, curWidthPx / pxPerPt);
            const finalLineHeightPt = fontSizePt * lineHeightRatio;
            const finalSingleNoWrap = singleLineNoWrap && !newText.includes("\n");
            cleanupEditor(false);
            try {
              const updatedDoc = await addTextBox(tab.doc.docId, pageIndex, {
                text: newText,
                xPt: finalXPt,
                yTopPt: finalYTopPt,
                maxWidthPt: finalMaxW,
                fontSizePt,
                fontName: rawFontName,
                isBold,
                isItalic,
                colorHex,
                align,
                lineHeightPt: finalLineHeightPt,
                singleLineNoWrap: finalSingleNoWrap,
              });
              store.update((draft) => {
                const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
                if (target) {
                  target.doc = updatedDoc;
                  target.dirty = true;
                  draft.statusMessage = "Texto agregado (Ctrl+Z para deshacer)";
                }
              });
            } catch (err) {
              hold.remove();
              console.error("Failed to add floating text:", err);
              store.update((draft) => {
                draft.statusMessage = `Error al agregar texto: ${String(err)}`;
              });
            }
            return;
          }

          const dxPt = (curLeftPx - initialLeftPx) / pxPerPt;
          const dyPt = -(curTopPx - initialTopPx) / pxPerPt;
          const moved = Math.abs(dxPt) > 0.25 || Math.abs(dyPt) > 0.25;
          const sizeChanged = Math.abs(fontSizePt - para.fontSizePt) > 0.05;
          const styleOrWrapChanged =
            dirty ||
            sizeChanged ||
            isBold !== para.isBold ||
            isItalic !== para.isItalic ||
            colorHex !== para.colorHex ||
            align !== "left" ||
            widthManuallyResized;

          if (!moved && !styleOrWrapChanged && newText === para.text) {
            cleanupEditor(true);
            return;
          }

          const hold = createCommitHold(!cleanBgApplied);
          cleanupEditor(false);
          try {
            let updatedDoc: DocumentInfo;
            if (moved && !styleOrWrapChanged && newText === para.text) {
              updatedDoc = await moveParagraph(tab.doc.docId, pageIndex, {
                objectIndices: para.objectIndices,
                dxPt,
                dyPt,
              });
            } else {
              const movedBounds = {
                left: para.boundsPt.left + dxPt,
                right: para.boundsPt.right + dxPt,
                top: para.boundsPt.top + dyPt,
                bottom: para.boundsPt.bottom + dyPt,
              };
              updatedDoc = await applyParagraphEdit(tab.doc.docId, pageIndex, {
                objectIndices: para.objectIndices,
                newText,
                boundsPt: movedBounds,
                baselineYPt: sizeChanged ? -1.0 : para.baselineYPt + dyPt,
                singleLineNoWrap,
                maxWidthPt: wrapWidthPt,
                fontSizePt,
                lineHeightPt: fontSizePt * lineHeightRatio,
                fontName: rawFontName,
                isBold,
                isItalic,
                colorHex,
                align,
              });
            }
            store.update((draft) => {
              const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
              if (target) {
                target.doc = updatedDoc;
                target.dirty = true;
                draft.statusMessage = "Texto actualizado (Ctrl+Z para deshacer)";
              }
            });
          } catch (err) {
            hold.remove();
            if (preEditSnapshot) {
              const c = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
              c?.getContext("2d")?.putImageData(preEditSnapshot, 0, 0);
            }
            console.error("Failed to apply paragraph edit:", err);
            store.update((draft) => {
              draft.statusMessage = `Error al editar texto: ${String(err)}`;
            });
          }
        })();
        return commitPromise;
      };

      this.setRibbonControlsEnabled(true);

      this.ribbonGroup.onmousedown = (e) => {
        const t = e.target as HTMLElement;
        if (t.tagName !== "SELECT" && t.tagName !== "INPUT") {
          e.preventDefault();
        }
      };

      fontFamilySel.onchange = () => {
        fontName = fontFamilySel.value;
        rawFontName = fontName;
        dirty = true;
        syncStyle();
        textarea.focus({ preventScroll: true });
      };
      fontSizeSel.onchange = () => {
        fontSizePt = Number(fontSizeSel.value) || fontSizePt;
        dirty = true;
        syncStyle();
        textarea.focus({ preventScroll: true });
      };
      btnSizeUp.onclick = () => {
        fontSizePt = Math.min(144, Number((fontSizePt + 1).toFixed(2)));
        dirty = true;
        syncStyle();
      };
      btnSizeDown.onclick = () => {
        fontSizePt = Math.max(5, Number((fontSizePt - 1).toFixed(2)));
        dirty = true;
        syncStyle();
      };
      btnBold.onclick = () => {
        isBold = !isBold;
        dirty = true;
        syncStyle();
      };
      btnItalic.onclick = () => {
        isItalic = !isItalic;
        dirty = true;
        syncStyle();
      };
      colorInput.oninput = () => {
        colorHex = colorInput.value;
        dirty = true;
        syncStyle();
      };
      colorInput.onchange = () => {
        textarea.focus({ preventScroll: true });
      };
      btnAlignL.onclick = () => {
        align = "left";
        dirty = true;
        syncStyle();
      };
      btnAlignC.onclick = () => {
        align = "center";
        dirty = true;
        syncStyle();
      };
      btnAlignR.onclick = () => {
        align = "right";
        dirty = true;
        syncStyle();
      };

      boxFrame.addEventListener("keydown", (e) => {
        if (!boxSelected) return;
        const ctrl = e.ctrlKey || e.metaKey;
        if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          e.stopPropagation();
          textarea.value = "";
          dirty = true;
          void commit();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          focusTextareaForTyping();
          return;
        }
        if (e.key.startsWith("Arrow")) {
          e.preventDefault();
          e.stopPropagation();
          const step = e.shiftKey ? 10 : 1;
          if (e.key === "ArrowLeft") curLeftPx -= step;
          if (e.key === "ArrowRight") curLeftPx += step;
          if (e.key === "ArrowUp") curTopPx -= step;
          if (e.key === "ArrowDown") curTopPx += step;
          dirty = true;
          syncStyle();
          return;
        }
        if (ctrl && e.key.toLowerCase() === "c") {
          const snap = getSnapshot();
          store.update((d) => {
            d.copiedStyle = snap;
            d.statusMessage = `Modelo y estilo copiado (${snap.fontName} ${Number(snap.fontSizePt.toFixed(1))}pt)`;
          });
          void navigator.clipboard?.writeText(textarea.value).catch(() => undefined);
        }
      });

      boxFrame.addEventListener("blur", () => {
        // Closing is governed explicitly by clicking outside the box, Enter/Escape, or tool switch.
      });

      const findLiveOffsetAtClient = (cx: number, cy: number, isDragEnd = false): number => {
        const sr = slot.getBoundingClientRect();
        const fCss = `${isItalic ? "italic " : ""}${isBold ? "700 " : "400 "}${(fontSizePt * pxPerPt).toFixed(2)}px ${this.mapCssFontFamily(fontName)}`;
        const lPx = parseFloat(textarea.style.lineHeight) || fontSizePt * pxPerPt * 1.15;
        const vLines =
          singleLineNoWrap && !textarea.value.includes("\n")
            ? [{ startIdx: 0, text: textarea.value }]
            : this.buildVisualLines(textarea.value, curWidthPx, fCss);
        const relY = cy - (sr.top + curTopPx);
        const relX = cx - (sr.left + curLeftPx);
        const row = Math.max(0, Math.min(vLines.length - 1, Math.floor(relY / Math.max(1, lPx))));
        const vLine = vLines[row];
        return vLine.startIdx + this.findCharOffsetAtPoint(vLine.text, relX, fCss, isDragEnd);
      };

      const openedAtMs = Date.now();
      let taDragStart: { x: number; y: number } | null = null;
      let taDragged = false;

      textarea.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        boxSelected = false;
        boxFrame.classList.remove("box-selected");
        taDragStart = { x: e.clientX, y: e.clientY };
        taDragged = false;
        const onTaMove = (me: MouseEvent) => {
          if (taDragStart && Math.hypot(me.clientX - taDragStart.x, me.clientY - taDragStart.y) >= 3) {
            taDragged = true;
          }
        };
        const onTaUp = () => {
          window.removeEventListener("mousemove", onTaMove);
          window.removeEventListener("mouseup", onTaUp);
        };
        window.addEventListener("mousemove", onTaMove);
        window.addEventListener("mouseup", onTaUp);
      });

      textarea.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!taDragged && (e.detail >= 3 || (e.detail === 2 && Date.now() - openedAtMs < 450))) {
          const off = findLiveOffsetAtClient(e.clientX, e.clientY, false);
          textarea.setSelectionRange(off, off);
        }
      });

      textarea.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        if (Date.now() - openedAtMs < 450) {
          e.preventDefault();
          const off = findLiveOffsetAtClient(e.clientX, e.clientY, false);
          textarea.setSelectionRange(off, off);
        }
      });

      textarea.addEventListener("focus", () => {
        boxSelected = false;
        boxFrame.classList.remove("box-selected");
      });

      textarea.addEventListener("input", () => {
        boxSelected = false;
        boxFrame.classList.remove("box-selected");
        dirty = true;
        syncStyle();
      });

      textarea.addEventListener("copy", () => {
        const snap = getSnapshot();
        store.update((d) => {
          d.copiedStyle = snap;
          d.statusMessage = `Modelo y estilo copiado (${snap.fontName} ${Number(snap.fontSizePt.toFixed(1))}pt)`;
        });
      });

      textarea.addEventListener("paste", (e) => {
        const copied = store.get().copiedStyle;
        if (!copied) return;
        const clipText = e.clipboardData?.getData("text/plain") ?? "";
        if (!clipText || clipText.trim() !== copied.text.trim()) return;
        const allSelected =
          textarea.selectionStart === 0 && textarea.selectionEnd === textarea.value.length;
        const isEmptyOrPreset =
          !textarea.value.trim() ||
          textarea.value === "Título" ||
          textarea.value === "Subtítulo" ||
          textarea.value === "Escribe tu párrafo aquí...";
        if (allSelected || isEmptyOrPreset) {
          window.setTimeout(() => applyStyle(copied), 0);
        }
      });

      textarea.addEventListener("keydown", (e) => {
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl && e.key.toLowerCase() === "c") {
          const snap = getSnapshot();
          store.update((d) => {
            d.copiedStyle = snap;
            d.statusMessage = `Modelo y estilo copiado (${snap.fontName} ${Number(snap.fontSizePt.toFixed(1))}pt)`;
          });
          if (textarea.selectionStart === textarea.selectionEnd) {
            void navigator.clipboard?.writeText(textarea.value).catch(() => undefined);
          }
          return;
        }
        if (ctrl && e.key.toLowerCase() === "d") {
          return; // Let window Ctrl+D handler duplicate this box cleanly
        }
        const dxPt = (curLeftPx - initialLeftPx) / pxPerPt;
        const dyPt = -(curTopPx - initialTopPx) / pxPerPt;
        const untouched =
          !dirty &&
          textarea.value === para.text &&
          Math.abs(dxPt) < 0.25 &&
          Math.abs(dyPt) < 0.25;
        if (
          untouched &&
          ctrl &&
          (e.key.toLowerCase() === "z" ||
            e.code === "KeyZ" ||
            e.key.toLowerCase() === "y" ||
            e.code === "KeyY")
        ) {
          cancel();
          return; // Let window Ctrl+Z / Ctrl+Y undo or redo PDF history
        }
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        } else if (ctrl && e.key === "Enter") {
          e.preventDefault();
          void commit();
        } else if (e.key === "Enter" && isSingleLine && !e.shiftKey) {
          e.preventDefault();
          void commit();
        }
      });

      textarea.addEventListener("blur", () => {
        // Do NOT auto-close on blur; clicking inside the box must keep editing uninterrupted.
        // Closing occurs explicitly when clicking outside boxFrame, pressing Enter/Esc, or switching tools.
      });

      editLayer.append(boxFrame, textarea);
      syncStyle();
      this.activeEdit = {
        paraId: para.id,
        slot,
        pageIndex,
        textarea,
        cancel,
        commit,
        getSnapshot,
        applyStyle,
      };

      const charOffset = findLiveOffsetAtClient(clickEvent.clientX, clickEvent.clientY, false);

      textarea.focus();
      if (dragStartEvent) {
        const startOff = findLiveOffsetAtClient(dragStartEvent.clientX, dragStartEvent.clientY, false);
        const endOff = findLiveOffsetAtClient(clickEvent.clientX, clickEvent.clientY, true);
        textarea.setSelectionRange(Math.min(startOff, endOff), Math.max(startOff, endOff));
      } else if (selectAll) {
        textarea.select();
      } else if (selectWord) {
        const [ws, we] = this.getWordRangeAt(para.text, charOffset);
        textarea.setSelectionRange(ws, we);
      } else {
        textarea.setSelectionRange(charOffset, charOffset);
      }
    } finally {
      this.isOpeningEditor = false;
    }
  }

  private findCharAtNormPoint(
    chars: TextCharRect[],
    normX: number,
    normY: number,
    strictOnly: boolean,
    anchorIdx?: number
  ): number {
    if (chars.length === 0) return -1;

    if (strictOnly) {
      let best = -1;
      let bestDist = Infinity;
      for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        if (
          normX >= c.left - 0.005 &&
          normX <= c.right + 0.005 &&
          normY >= c.top - 0.005 &&
          normY <= c.bottom + 0.005
        ) {
          const cx = (c.left + c.right) * 0.5;
          const cy = (c.top + c.bottom) * 0.5;
          const d = Math.hypot(normX - cx, normY - cy);
          if (d < bestDist) {
            bestDist = d;
            best = i;
          }
        }
      }
      return best;
    }

    // Collect chars on the vertical row closest to normY
    let rowIndices: number[] = [];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      if (normY >= c.top - 0.006 && normY <= c.bottom + 0.006) {
        rowIndices.push(i);
      }
    }
    if (rowIndices.length === 0) {
      let nearestIdx = 0;
      let nearestDy = Infinity;
      for (let i = 0; i < chars.length; i++) {
        const midY = (chars[i].top + chars[i].bottom) * 0.5;
        const dy = Math.abs(normY - midY);
        if (dy < nearestDy) {
          nearestDy = dy;
          nearestIdx = i;
        }
      }
      const refMidY = (chars[nearestIdx].top + chars[nearestIdx].bottom) * 0.5;
      const refH = Math.max(0.01, chars[nearestIdx].bottom - chars[nearestIdx].top);
      rowIndices = [];
      for (let i = 0; i < chars.length; i++) {
        const midY = (chars[i].top + chars[i].bottom) * 0.5;
        if (Math.abs(midY - refMidY) <= refH * 0.7) {
          rowIndices.push(i);
        }
      }
    }

    if (rowIndices.length === 0) return anchorIdx ?? 0;

    // Sort row chars left-to-right geometrically so end-of-word detection is exact
    rowIndices.sort((a, b) => chars[a].left - chars[b].left);

    const anchor = anchorIdx !== undefined ? chars[anchorIdx] : null;
    const draggingBackward =
      anchor !== null &&
      (normY < anchor.top - 0.006 ||
        (normY <= anchor.bottom + 0.006 && normX < anchor.left));

    if (!draggingBackward) {
      let chosen = rowIndices[0];
      for (const idx of rowIndices) {
        const c = chars[idx];
        const w = Math.max(0.002, c.right - c.left);
        // 22% penetration into a glyph includes trailing chars like 'r' in "hacer"
        if (normX >= c.left + w * 0.22) {
          chosen = idx;
        }
      }
      return chosen;
    } else {
      let chosen = rowIndices[rowIndices.length - 1];
      for (let j = rowIndices.length - 1; j >= 0; j--) {
        const idx = rowIndices[j];
        const c = chars[idx];
        const w = Math.max(0.002, c.right - c.left);
        if (normX <= c.right - w * 0.22) {
          chosen = idx;
        }
      }
      return chosen;
    }
  }

  private renderSelectionSpan(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    chars: TextCharRect[],
    idxA: number,
    idxB: number
  ): void {
    const selLayer = slot.querySelector<HTMLElement>(".pdf-sel-layer");
    const dim = tab.doc.pages[pageIndex];
    if (!selLayer || !dim) return;
    selLayer.innerHTML = "";

    const lo = Math.max(0, Math.min(idxA, idxB));
    const hi = Math.min(chars.length - 1, Math.max(idxA, idxB));
    if (lo > hi) {
      this.selectedPdfState = null;
      return;
    }

    const lineRects: NormalizedRect[] = [];
    let text = "";
    let prevChar: TextCharRect | null = null;

    for (let i = lo; i <= hi; i++) {
      const c = chars[i];
      if (!c.ch) continue;
      if (prevChar) {
        const prevMidY = (prevChar.top + prevChar.bottom) * 0.5;
        const curMidY = (c.top + c.bottom) * 0.5;
        const lineTol = Math.max(0.008, (prevChar.bottom - prevChar.top) * 0.7);
        if (Math.abs(curMidY - prevMidY) > lineTol || c.left < prevChar.left - 0.02) {
          if (!text.endsWith("\n")) text += "\n";
        } else {
          const gap = c.left - prevChar.right;
          const charW = Math.max(0.003, prevChar.right - prevChar.left);
          if (gap > charW * 0.35 && !text.endsWith(" ") && !text.endsWith("\n") && c.ch !== " ") {
            text += " ";
          }
        }
      }
      text += c.ch;

      const curBox: NormalizedRect = {
        left: c.left,
        top: c.top,
        right: Math.max(c.left + 0.003, c.right),
        bottom: Math.max(c.top + 0.008, c.bottom),
      };

      const lastLine = lineRects[lineRects.length - 1];
      if (lastLine) {
        const lastMidY = (lastLine.top + lastLine.bottom) * 0.5;
        const curMidY = (curBox.top + curBox.bottom) * 0.5;
        const sameRow =
          Math.abs(curMidY - lastMidY) <= Math.max(lastLine.bottom - lastLine.top, curBox.bottom - curBox.top) * 0.75 &&
          curBox.left >= lastLine.left - 0.02 &&
          curBox.left <= lastLine.right + 0.05;
        if (sameRow) {
          lastLine.left = Math.min(lastLine.left, curBox.left);
          lastLine.top = Math.min(lastLine.top, curBox.top);
          lastLine.right = Math.max(lastLine.right, curBox.right);
          lastLine.bottom = Math.max(lastLine.bottom, curBox.bottom);
        } else {
          lineRects.push(curBox);
        }
      } else {
        lineRects.push(curBox);
      }

      prevChar = c;
    }

    const frag = document.createDocumentFragment();
    const rectsPt: RectPt[] = [];
    for (const r of lineRects) {
      const div = document.createElement("div");
      div.className = "pdf-sel-rect";
      div.style.left = `${(r.left * 100).toFixed(3)}%`;
      div.style.top = `${(r.top * 100).toFixed(3)}%`;
      div.style.width = `${Math.max(0.3, (r.right - r.left) * 100).toFixed(3)}%`;
      div.style.height = `${Math.max(0.8, (r.bottom - r.top) * 100).toFixed(3)}%`;
      frag.appendChild(div);

      rectsPt.push({
        left: r.left * dim.widthPt,
        right: r.right * dim.widthPt,
        top: (1 - r.top) * dim.heightPt,
        bottom: (1 - r.bottom) * dim.heightPt,
      });
    }
    selLayer.appendChild(frag);
    this.selectedPdfState = {
      pageIndex,
      text,
      normRects: lineRects,
      rectsPt,
    };
  }

  private bindTextLayerSelection(
    slot: HTMLElement,
    textLayer: HTMLElement,
    pageIndex: number
  ): void {
    textLayer.addEventListener("mousedown", (e) => {
      if (this.currentToolMode !== "select" || e.button !== 0) return;
      const activeTab = store.getActiveTab();
      if (!activeTab) return;

      const chars = this.charLayoutCache.get(pageIndex) ?? [];
      const slotRect = slot.getBoundingClientRect();
      const normX = (e.clientX - slotRect.left) / Math.max(1, slotRect.width);
      const normY = (e.clientY - slotRect.top) / Math.max(1, slotRect.height);

      let anchorIdx = this.findCharAtNormPoint(chars, normX, normY, true);
      if (anchorIdx === -1) {
        if (this.imageLayer.tryHandlePoint(slot, activeTab, pageIndex, e, "mousedown")) {
          this.clearPdfSelection();
          return;
        }
      }

      e.preventDefault();
      this.clearPdfSelection();

      const startX = e.clientX;
      const startY = e.clientY;
      let didDrag = false;

      const onMove = (me: MouseEvent) => {
        if (!didDrag && Math.hypot(me.clientX - startX, me.clientY - startY) < 3) return;
        didDrag = true;
        const sr = slot.getBoundingClientRect();
        const nx = (me.clientX - sr.left) / Math.max(1, sr.width);
        const ny = (me.clientY - sr.top) / Math.max(1, sr.height);
        if (anchorIdx === -1) {
          anchorIdx = this.findCharAtNormPoint(chars, nx, ny, true);
          if (anchorIdx === -1) return;
        }
        const focusIdx = this.findCharAtNormPoint(chars, nx, ny, false, anchorIdx);
        if (focusIdx !== -1) {
          this.renderSelectionSpan(slot, activeTab, pageIndex, chars, anchorIdx, focusIdx);
        }
      };

      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  private renderTextLayer(
    layer: HTMLElement,
    chars: TextCharRect[],
    pageIndex: number
  ): void {
    this.charLayoutCache.set(pageIndex, chars);
    layer.innerHTML = "";
  }

  private updateSearchHighlights(
    matches: SearchMatch[],
    activeMatchIndex: number
  ): void {
    const slots = this.container.querySelectorAll<HTMLElement>(".pdf-page-slot");
    slots.forEach((slot) => {
      const idx = Number(slot.dataset.pageIndex ?? 0);
      const layer = slot.querySelector<HTMLElement>(".pdf-search-layer");
      if (!layer) return;
      layer.innerHTML = "";

      matches.forEach((m, matchIdx) => {
        if (m.pageIndex !== idx) return;
        for (const r of m.rects) {
          const box = document.createElement("div");
          box.className =
            matchIdx === activeMatchIndex ? "search-rect current" : "search-rect";
          box.style.left = `${(r.left * 100).toFixed(3)}%`;
          box.style.top = `${(r.top * 100).toFixed(3)}%`;
          box.style.width = `${Math.max(0.2, (r.right - r.left) * 100).toFixed(3)}%`;
          box.style.height = `${Math.max(0.5, (r.bottom - r.top) * 100).toFixed(3)}%`;
          layer.appendChild(box);
        }
      });
    });
  }

  public scrollToPage(pageIndex: number): void {
    const slot = this.container.querySelector<HTMLElement>(
      `.pdf-page-slot[data-page-index="${pageIndex}"]`
    );
    slot?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}
