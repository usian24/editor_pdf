import {
  applyParagraphEdit,
  extractEditableParagraphs,
  getPageTextLayout,
  renderPagePng,
  type EditableParagraph,
  type PageDimension,
  type SearchMatch,
  type TextCharRect,
} from "../ipc/pdfClient";
import { store, type TabSession, type ToolMode } from "../state/appState";

const PT_TO_PX = 96 / 72;

export class PdfViewer {
  private container: HTMLElement;
  private observer: IntersectionObserver | null = null;
  private slotUrls = new Map<number, string>();
  private renderedKeys = new Map<number, string>();
  private textLoaded = new Set<number>();
  private paraCache = new Map<number, EditableParagraph[]>();
  private activeDocKey = "";
  private currentToolMode: ToolMode = "select";
  private isGrabbing = false;
  private grabStart = { x: 0, y: 0, scrollLeft: 0, scrollTop: 0 };

  constructor(container: HTMLElement) {
    this.container = container;
    this.bindEvents();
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

    const docKey = `${tab.doc.docId}:${tab.doc.revision}`;
    const firstPage = tab.doc.pages[0];
    const effectiveZoom = firstPage ? this.computeZoom(tab, firstPage) : tab.zoom;
    if (tab.fitMode !== "custom" && Math.abs(effectiveZoom - tab.zoom) > 0.01) {
      tab.zoom = effectiveZoom;
    }

    const needsRebuild =
      this.activeDocKey !== docKey ||
      this.container.querySelectorAll(".pdf-page-slot").length !== tab.doc.pages.length;

    if (needsRebuild) {
      this.clearSlots();
      this.activeDocKey = docKey;
      this.buildSlots(tab, effectiveZoom);
    } else {
      this.updateSlotSizes(tab, effectiveZoom);
    }

    this.updateEditLayersVisibility(tab);
    this.updateSearchHighlights(tab.searchMatches, tab.activeMatchIndex);
  }

  private clearSlots(): void {
    this.observer?.disconnect();
    this.observer = null;
    for (const url of this.slotUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.slotUrls.clear();
    this.renderedKeys.clear();
    this.textLoaded.clear();
    this.paraCache.clear();
    this.activeDocKey = "";
    this.container.innerHTML = "";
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

      const img = document.createElement("img");
      img.className = "pdf-page-img";
      img.alt = `Página ${page.index + 1}`;

      const textLayer = document.createElement("div");
      textLayer.className = "pdf-text-layer";

      const searchLayer = document.createElement("div");
      searchLayer.className = "pdf-search-layer";

      const editLayer = document.createElement("div");
      editLayer.className = "pdf-edit-layer";

      slot.append(img, searchLayer, textLayer, editLayer);
      frag.appendChild(slot);
    }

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

    // Re-trigger visible slots if zoom changed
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

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetWidth = Math.round(page.widthPt * PT_TO_PX * tab.zoom * dpr);
    const key = `${tab.doc.docId}:${tab.doc.revision}:${pageIndex}:${targetWidth}`;

    if (this.renderedKeys.get(pageIndex) !== key) {
      this.renderedKeys.set(pageIndex, key);
      try {
        const blob = await renderPagePng(tab.doc.docId, pageIndex, targetWidth);
        // Check that document & zoom are still relevant
        if (this.renderedKeys.get(pageIndex) !== key) return;
        const prevUrl = this.slotUrls.get(pageIndex);
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        const url = URL.createObjectURL(blob);
        this.slotUrls.set(pageIndex, url);
        const img = slot.querySelector<HTMLImageElement>(".pdf-page-img");
        if (img) img.src = url;
      } catch (err) {
        console.error("Render error page", pageIndex, err);
      }
    }

    if (!this.textLoaded.has(pageIndex)) {
      this.textLoaded.add(pageIndex);
      try {
        const chars = await getPageTextLayout(tab.doc.docId, pageIndex);
        const textLayer = slot.querySelector<HTMLElement>(".pdf-text-layer");
        if (textLayer) {
          this.renderTextLayer(textLayer, chars);
        }
      } catch (err) {
        console.error("Text layout error page", pageIndex, err);
      }
    }

    if (this.currentToolMode === "edit-text") {
      await this.ensureEditableParagraphs(slot, tab, pageIndex);
    }
  }

  private updateEditLayersVisibility(tab: TabSession): void {
    const isEdit = this.currentToolMode === "edit-text";
    const slots = this.container.querySelectorAll<HTMLElement>(".pdf-page-slot");
    slots.forEach((slot) => {
      const editLayer = slot.querySelector<HTMLElement>(".pdf-edit-layer");
      const textLayer = slot.querySelector<HTMLElement>(".pdf-text-layer");
      if (!editLayer) return;
      editLayer.classList.toggle("active", isEdit);
      if (textLayer) {
        textLayer.style.pointerEvents = isEdit ? "none" : "auto";
      }
      if (!isEdit) {
        editLayer.innerHTML = "";
      } else {
        const idx = Number(slot.dataset.pageIndex ?? 0);
        const rect = slot.getBoundingClientRect();
        const viewRect = this.container.getBoundingClientRect();
        if (rect.bottom >= viewRect.top - 500 && rect.top <= viewRect.bottom + 500) {
          void this.ensureEditableParagraphs(slot, tab, idx);
        }
      }
    });
  }

  private async ensureEditableParagraphs(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number
  ): Promise<void> {
    const editLayer = slot.querySelector<HTMLElement>(".pdf-edit-layer");
    if (!editLayer || this.currentToolMode !== "edit-text") return;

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

    if (this.currentToolMode !== "edit-text") return;
    if (editLayer.querySelector(".fluid-editor-wrap")) return;

    editLayer.innerHTML = "";
    for (const para of paragraphs) {
      const hit = document.createElement("div");
      hit.className = "edit-para-hit";
      hit.style.left = `${(para.normBounds.left * 100).toFixed(3)}%`;
      hit.style.top = `${(para.normBounds.top * 100).toFixed(3)}%`;
      hit.style.width = `${Math.max(1.5, (para.normBounds.right - para.normBounds.left) * 100).toFixed(3)}%`;
      hit.style.height = `${Math.max(1.2, (para.normBounds.bottom - para.normBounds.top) * 100).toFixed(3)}%`;
      hit.title = "Haz clic para editar este párrafo de corrido";
      hit.addEventListener("click", (e) => {
        e.stopPropagation();
        this.openFluidParagraphEditor(editLayer, slot, tab, pageIndex, para);
      });
      editLayer.appendChild(hit);
    }
  }

  private mapCssFontFamily(fontName: string): string {
    const lower = fontName.toLowerCase();
    if (lower.includes("times") || lower.includes("serif") || lower.includes("georgia")) {
      return '"Times New Roman", Georgia, serif';
    }
    if (lower.includes("courier") || lower.includes("consolas") || lower.includes("mono")) {
      return '"Courier New", Consolas, monospace';
    }
    return 'Arial, "Segoe UI", sans-serif';
  }

  private openFluidParagraphEditor(
    editLayer: HTMLElement,
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    para: EditableParagraph
  ): void {
    // Remove any existing open editor first
    editLayer.querySelectorAll(".fluid-editor-wrap").forEach((el) => el.remove());

    const pageDim = tab.doc.pages[pageIndex];
    if (!pageDim) return;

    const pxPerPt = slot.clientWidth / pageDim.widthPt;
    let fontSizePt = para.fontSizePt;
    let isBold = para.isBold;
    let isItalic = para.isItalic;
    let colorHex = para.colorHex;

    const wrap = document.createElement("div");
    wrap.className = "fluid-editor-wrap";
    wrap.style.left = `${(para.boundsPt.left * pxPerPt - 4).toFixed(1)}px`;
    wrap.style.top = `${((pageDim.heightPt - para.boundsPt.top) * pxPerPt - 4).toFixed(1)}px`;
    wrap.style.width = `${Math.max(120, para.maxWidthPt * pxPerPt + 12).toFixed(1)}px`;

    const bar = document.createElement("div");
    bar.className = "fluid-editor-bar";
    bar.innerHTML = `
      <button type="button" data-act="smaller" title="Reducir tamaño">A-</button>
      <span data-act="sizeLabel" style="font-size:11px;color:var(--text-secondary);min-width:34px;text-align:center;">${Math.round(fontSizePt)}pt</span>
      <button type="button" data-act="larger" title="Aumentar tamaño">A+</button>
      <button type="button" data-act="bold" class="${isBold ? "active" : ""}" title="Negrita"><b>B</b></button>
      <button type="button" data-act="italic" class="${isItalic ? "active" : ""}" title="Cursiva"><i>I</i></button>
      <input type="color" data-act="color" value="${colorHex}" style="width:24px;height:22px;border:none;background:none;cursor:pointer;" title="Color del texto" />
      <button type="button" data-act="confirm" class="confirm" title="Aplicar cambios (Ctrl+Enter)">✓ Aplicar</button>
      <button type="button" data-act="cancel" title="Cancelar (Esc)">✕</button>
    `;

    const textarea = document.createElement("textarea");
    textarea.className = "fluid-editor-textarea";
    textarea.value = para.text;

    const syncStyle = () => {
      textarea.style.fontSize = `${(fontSizePt * pxPerPt).toFixed(2)}px`;
      textarea.style.lineHeight = `${(para.lineHeightPt * pxPerPt).toFixed(2)}px`;
      textarea.style.fontFamily = this.mapCssFontFamily(para.fontName);
      textarea.style.fontWeight = isBold ? "700" : "400";
      textarea.style.fontStyle = isItalic ? "italic" : "normal";
      textarea.style.color = colorHex;
      textarea.style.height = "auto";
      textarea.style.height = `${Math.max(textarea.scrollHeight, fontSizePt * pxPerPt * 1.3)}px`;
    };

    const commit = async () => {
      const boxWidthPt = Math.max(40, (wrap.clientWidth - 12) / pxPerPt);
      try {
        const updatedDoc = await applyParagraphEdit(tab.doc.docId, pageIndex, {
          objectIndices: para.objectIndices,
          newText: textarea.value,
          boundsPt: para.boundsPt,
          maxWidthPt: boxWidthPt,
          fontSizePt,
          lineHeightPt: para.lineHeightPt * (fontSizePt / para.fontSizePt),
          fontName: para.fontName,
          isBold,
          isItalic,
          colorHex,
        });
        wrap.remove();
        store.update((draft) => {
          const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
          if (target) {
            target.doc = updatedDoc;
            target.dirty = true;
            draft.statusMessage = "Texto actualizado correctamente";
          }
        });
      } catch (err) {
        console.error("Failed to apply paragraph edit:", err);
        store.update((draft) => {
          draft.statusMessage = `Error al editar texto: ${String(err)}`;
        });
      }
    };

    bar.addEventListener("mousedown", (e) => e.stopPropagation());
    bar.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest("[data-act]") as HTMLElement | null;
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "smaller") {
        fontSizePt = Math.max(6, fontSizePt - 1);
        bar.querySelector("[data-act='sizeLabel']")!.textContent = `${Math.round(fontSizePt)}pt`;
        syncStyle();
      } else if (act === "larger") {
        fontSizePt = Math.min(96, fontSizePt + 1);
        bar.querySelector("[data-act='sizeLabel']")!.textContent = `${Math.round(fontSizePt)}pt`;
        syncStyle();
      } else if (act === "bold") {
        isBold = !isBold;
        btn.classList.toggle("active", isBold);
        syncStyle();
      } else if (act === "italic") {
        isItalic = !isItalic;
        btn.classList.toggle("active", isItalic);
        syncStyle();
      } else if (act === "confirm") {
        void commit();
      } else if (act === "cancel") {
        wrap.remove();
      }
    });

    const colorInput = bar.querySelector<HTMLInputElement>("[data-act='color']")!;
    colorInput.addEventListener("input", () => {
      colorHex = colorInput.value;
      syncStyle();
    });

    textarea.addEventListener("input", syncStyle);
    textarea.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void commit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        wrap.remove();
      }
    });

    wrap.append(bar, textarea);
    editLayer.appendChild(wrap);
    syncStyle();
    textarea.focus();
  }

  private renderTextLayer(layer: HTMLElement, chars: TextCharRect[]): void {
    layer.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const c of chars) {
      const span = document.createElement("span");
      span.className = "pdf-text-char";
      span.textContent = c.ch;
      const w = Math.max(0.002, c.right - c.left);
      const h = Math.max(0.005, c.bottom - c.top);
      span.style.left = `${(c.left * 100).toFixed(3)}%`;
      span.style.top = `${(c.top * 100).toFixed(3)}%`;
      span.style.width = `${(w * 100).toFixed(3)}%`;
      span.style.height = `${(h * 100).toFixed(3)}%`;
      span.style.fontSize = `${Math.max(6, Math.round(h * layer.clientHeight * 0.9))}px`;
      frag.appendChild(span);
    }
    layer.appendChild(frag);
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
