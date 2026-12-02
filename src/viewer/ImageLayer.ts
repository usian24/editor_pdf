import {
  deletePageObject,
  listPageImages,
  removeImageWhiteBg,
  renderPageExcludingFrame,
  renderPageImageBitmap,
  setImageZOrder,
  updateImageTransform,
  type DocumentInfo,
  type PageImageDto,
} from "../ipc/pdfClient";
import { store, type TabSession, type ToolMode } from "../state/appState";

interface ActiveImageSelection {
  docId: string;
  pageIndex: number;
  image: PageImageDto;
  slot: HTMLElement;
  frameEl: HTMLElement;
  restoreCanvas?: () => void;
}

export type ImageMutatedCallback = (updated: DocumentInfo, pageIndex: number, msg: string) => void;

export class ImageLayerController {
  private container: HTMLElement;
  private onMutated: ImageMutatedCallback;
  private cache = new Map<number, PageImageDto[]>();
  private pageKeys = new Map<number, string>();
  private active: ActiveImageSelection | null = null;
  private contextMenu: HTMLElement | null = null;
  private toolMode: ToolMode = "select";

  constructor(container: HTMLElement, onMutated: ImageMutatedCallback) {
    this.container = container;
    this.onMutated = onMutated;
    this.bindGlobalEvents();
  }

  public clearAll(): void {
    this.clearSelection();
    this.closeContextMenu();
    this.cache.clear();
    this.pageKeys.clear();
  }

  public invalidatePage(pageIndex: number): void {
    this.cache.delete(pageIndex);
    this.pageKeys.delete(pageIndex);
    if (this.active && this.active.pageIndex === pageIndex) {
      this.clearSelection(false);
    }
  }

  public setToolMode(mode: ToolMode): void {
    this.toolMode = mode;
    const interactive = mode === "select" || mode === "edit-text";
    if (!interactive) {
      this.clearSelection();
      this.closeContextMenu();
    }
    const layers = this.container.querySelectorAll<HTMLElement>(".pdf-image-layer");
    layers.forEach((layer) => {
      layer.classList.toggle("active", interactive);
    });
  }

  public async ensurePageImages(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number
  ): Promise<void> {
    const key = `${tab.doc.docId}:${tab.doc.revision}`;
    if (this.pageKeys.get(pageIndex) === key && this.cache.has(pageIndex)) {
      this.mountHitBoxes(slot, tab, pageIndex, this.cache.get(pageIndex)!);
      return;
    }

    try {
      const images = await listPageImages(tab.doc.docId, pageIndex);
      this.pageKeys.set(pageIndex, key);
      this.cache.set(pageIndex, images);
      this.mountHitBoxes(slot, tab, pageIndex, images);
    } catch (err) {
      console.error("List page images error:", err);
    }
  }

  public clearSelection(restoreCanvas = true): void {
    if (!this.active) return;
    if (restoreCanvas) {
      this.active.restoreCanvas?.();
    }
    const layer = this.active.slot.querySelector<HTMLElement>(".pdf-image-layer");
    layer?.querySelectorAll(".image-drag-origin-mask").forEach((el) => el.remove());
    this.active.frameEl.remove();
    this.active = null;
  }

  public closeContextMenu(): void {
    if (!this.contextMenu) return;
    this.contextMenu.remove();
    this.contextMenu = null;
  }

  public tryHandlePoint(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    event: MouseEvent,
    action: "mousedown" | "contextmenu"
  ): boolean {
    if (this.toolMode !== "select" && this.toolMode !== "edit-text") return false;
    const images = this.cache.get(pageIndex);
    if (!images || images.length === 0) return false;
    const slotRect = slot.getBoundingClientRect();
    const normX = (event.clientX - slotRect.left) / Math.max(1, slotRect.width);
    const normY = (event.clientY - slotRect.top) / Math.max(1, slotRect.height);

    const hit = [...images]
      .reverse()
      .find(
        (img) =>
          normX >= img.normBounds.left &&
          normX <= img.normBounds.right &&
          normY >= img.normBounds.top &&
          normY <= img.normBounds.bottom
      );
    if (!hit) return false;

    if (action === "mousedown" && event.button === 0) {
      event.preventDefault();
      event.stopPropagation();
      this.closeContextMenu();
      this.selectImage(slot, tab, pageIndex, hit, event);
      return true;
    }
    if (action === "contextmenu") {
      event.preventDefault();
      event.stopPropagation();
      this.selectImage(slot, tab, pageIndex, hit);
      this.openContextMenu(event.clientX, event.clientY, tab, pageIndex, hit);
      return true;
    }
    return false;
  }

  private bindGlobalEvents(): void {
    window.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement | null;
      if (this.contextMenu && target && !this.contextMenu.contains(target)) {
        this.closeContextMenu();
      }
      if (
        this.active &&
        target &&
        !this.active.frameEl.contains(target) &&
        !target.classList.contains("image-hit-box") &&
        (!this.contextMenu || !this.contextMenu.contains(target))
      ) {
        this.clearSelection();
      }
    });

    window.addEventListener("blur", () => this.closeContextMenu());
  }

  private mountHitBoxes(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    images: PageImageDto[]
  ): void {
    const layer = slot.querySelector<HTMLElement>(".pdf-image-layer");
    if (!layer) return;

    const interactive = this.toolMode === "select" || this.toolMode === "edit-text";
    layer.classList.toggle("active", interactive);
    layer.innerHTML = "";

    for (const img of images) {
      const box = document.createElement("div");
      box.className = "image-hit-box";
      box.style.left = `${(img.normBounds.left * 100).toFixed(3)}%`;
      box.style.top = `${(img.normBounds.top * 100).toFixed(3)}%`;
      box.style.width = `${Math.max(1.2, (img.normBounds.right - img.normBounds.left) * 100).toFixed(3)}%`;
      box.style.height = `${Math.max(1.2, (img.normBounds.bottom - img.normBounds.top) * 100).toFixed(3)}%`;
      box.title = "Arrastra para mover · Clic derecho para opciones";

      box.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this.closeContextMenu();
        this.selectImage(slot, tab, pageIndex, img, e);
      });

      box.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.selectImage(slot, tab, pageIndex, img);
        this.openContextMenu(e.clientX, e.clientY, tab, pageIndex, img);
      });

      layer.appendChild(box);
    }
  }

  private selectImage(
    slot: HTMLElement,
    tab: TabSession,
    pageIndex: number,
    img: PageImageDto,
    initialDragEvent?: MouseEvent
  ): void {
    this.clearSelection();
    const layer = slot.querySelector<HTMLElement>(".pdf-image-layer");
    if (!layer) return;

    const slotW = Math.max(1, slot.clientWidth);
    const slotH = Math.max(1, slot.clientHeight);
    let curLeft = img.normBounds.left * slotW;
    let curTop = img.normBounds.top * slotH;
    let curW = Math.max(16, (img.normBounds.right - img.normBounds.left) * slotW);
    let curH = Math.max(16, (img.normBounds.bottom - img.normBounds.top) * slotH);
    const origLeft = curLeft;
    const origTop = curTop;
    const origW = curW;
    const origH = curH;
    const aspect = origW / Math.max(1, origH);

    const frame = document.createElement("div");
    frame.className = "inline-box-frame box-selected image-box-frame";
    frame.tabIndex = -1;

    const dragBody = document.createElement("div");
    dragBody.className = "image-drag-body";
    dragBody.title = "Arrastra para mover · Clic derecho para opciones · Supr para eliminar";
    frame.appendChild(dragBody);

    // Transparent RGBA drag ghost + background-preserving canvas exclusion (zero white boxes over tables)
    let ghostCanvas: HTMLCanvasElement | null = null;
    let preDragSnapshot: ImageData | null = null;
    let ghostRequested = false;
    let committed = false;

    const restorePreDragCanvas = () => {
      if (!preDragSnapshot) return;
      const pc = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
      if (pc && pc.width === preDragSnapshot.width && pc.height === preDragSnapshot.height) {
        pc.getContext("2d")?.putImageData(preDragSnapshot, 0, 0);
      }
      preDragSnapshot = null;
    };

    const ensureDragGhost = () => {
      if (ghostCanvas) return;
      const pageCanvas = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
      if (pageCanvas && pageCanvas.width > 0 && pageCanvas.height > 0) {
        try {
          preDragSnapshot =
            pageCanvas.getContext("2d")?.getImageData(0, 0, pageCanvas.width, pageCanvas.height) ??
            null;
        } catch {
          preDragSnapshot = null;
        }

        const sx = Math.max(0, Math.round(img.normBounds.left * pageCanvas.width));
        const sy = Math.max(0, Math.round(img.normBounds.top * pageCanvas.height));
        const sw = Math.max(4, Math.round((img.normBounds.right - img.normBounds.left) * pageCanvas.width));
        const sh = Math.max(4, Math.round((img.normBounds.bottom - img.normBounds.top) * pageCanvas.height));

        const c = document.createElement("canvas");
        c.width = sw;
        c.height = sh;
        c.className = "image-drag-ghost";
        const ctx = c.getContext("2d");
        ctx?.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        dragBody.appendChild(c);
        ghostCanvas = c;

        if (!ghostRequested) {
          ghostRequested = true;
          const reqWidth = pageCanvas.width;
          void renderPageImageBitmap(tab.doc.docId, pageIndex, img.objectIndex)
            .then((imgFrame) => {
              if (committed || ghostCanvas !== c) return;
              c.width = imgFrame.width;
              c.height = imgFrame.height;
              c.getContext("2d")?.putImageData(
                new ImageData(
                  new Uint8ClampedArray(imgFrame.rgba),
                  imgFrame.width,
                  imgFrame.height
                ),
                0,
                0
              );
            })
            .catch(() => undefined);

          void renderPageExcludingFrame(tab.doc.docId, pageIndex, reqWidth, [img.objectIndex])
            .then((cleanFrame) => {
              if (committed || ghostCanvas !== c) return;
              const pc = slot.querySelector<HTMLCanvasElement>(".pdf-page-canvas");
              if (pc && pc.width === cleanFrame.width && pc.height === cleanFrame.height) {
                pc.getContext("2d")?.putImageData(
                  new ImageData(
                    new Uint8ClampedArray(cleanFrame.rgba),
                    cleanFrame.width,
                    cleanFrame.height
                  ),
                  0,
                  0
                );
              }
            })
            .catch(() => undefined);
        }
      }
    };

    const cleanupGhost = (restoreCanvas = false) => {
      ghostCanvas?.remove();
      ghostCanvas = null;
      if (restoreCanvas) {
        restorePreDragCanvas();
      } else {
        preDragSnapshot = null;
      }
    };

    const syncFrame = () => {
      frame.style.left = `${curLeft}px`;
      frame.style.top = `${curTop}px`;
      frame.style.width = `${curW}px`;
      frame.style.height = `${curH}px`;
    };
    syncFrame();

    let committing = false;

    const commitTransform = async () => {
      if (committing) return;
      const page = tab.doc.pages[pageIndex];
      if (!page) return;
      const changed =
        Math.abs(curLeft - origLeft) > 1.5 ||
        Math.abs(curTop - origTop) > 1.5 ||
        Math.abs(curW - origW) > 1.5 ||
        Math.abs(curH - origH) > 1.5;
      if (!changed) {
        cleanupGhost(true);
        return;
      }

      committing = true;
      committed = true;
      ensureDragGhost();
      let holdEl: HTMLElement | null = null;
      if (ghostCanvas) {
        const hold = document.createElement("div");
        hold.className = "pdf-commit-hold";
        const wrap = document.createElement("div");
        wrap.style.position = "absolute";
        wrap.style.left = `${curLeft}px`;
        wrap.style.top = `${curTop}px`;
        wrap.style.width = `${curW}px`;
        wrap.style.height = `${curH}px`;
        wrap.style.zIndex = "2";
        wrap.style.pointerEvents = "none";
        wrap.appendChild(ghostCanvas);
        ghostCanvas = null;
        hold.appendChild(wrap);
        slot.appendChild(hold);
        holdEl = hold;
        frame.style.display = "none";
        window.setTimeout(() => hold.remove(), 2500);
      }

      const ptPerPxX = page.widthPt / slotW;
      const ptPerPxY = page.heightPt / slotH;
      const xPt = curLeft * ptPerPxX;
      const widthPt = curW * ptPerPxX;
      const heightPt = curH * ptPerPxY;
      const yBottomPt = page.heightPt - (curTop + curH) * ptPerPxY;

      try {
        const updated = await updateImageTransform(tab.doc.docId, pageIndex, {
          objectIndex: img.objectIndex,
          xPt,
          yBottomPt,
          widthPt,
          heightPt,
        });
        cleanupGhost(false);
        this.onMutated(updated, pageIndex, "Imagen actualizada (Ctrl+Z para deshacer)");
      } catch (err) {
        holdEl?.remove();
        committed = false;
        frame.style.display = "";
        cleanupGhost(true);
        curLeft = origLeft;
        curTop = origTop;
        curW = origW;
        curH = origH;
        syncFrame();
        console.error("Update image transform error:", err);
      } finally {
        committing = false;
      }
    };

    const startMoveDrag = (e: MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeContextMenu();
      const startX = e.clientX;
      const startY = e.clientY;
      const startL = curLeft;
      const startT = curTop;
      let dragging = false;

      const onMove = (me: MouseEvent) => {
        const dx = me.clientX - startX;
        const dy = me.clientY - startY;
        if (!dragging && Math.hypot(dx, dy) >= 3) {
          dragging = true;
          ensureDragGhost();
        }
        if (!dragging) return;
        curLeft = startL + dx;
        curTop = startT + dy;
        syncFrame();
      };

      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (dragging) {
          void commitTransform();
        } else {
          frame.focus({ preventScroll: true });
        }
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    };

    dragBody.addEventListener("mousedown", startMoveDrag);
    dragBody.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openContextMenu(e.clientX, e.clientY, tab, pageIndex, img);
    });

    // Rounded proportional corner resize handles (same Canva/Scarlet look)
    const corners = ["nw", "ne", "sw", "se"] as const;
    for (const corner of corners) {
      const handle = document.createElement("div");
      handle.className = `box-corner box-corner-${corner}`;
      handle.title = "Arrastra la esquina para agrandar o achicar";
      handle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.closeContextMenu();
        ensureDragGhost();
        const startX = e.clientX;
        const startY = e.clientY;
        const startL = curLeft;
        const startT = curTop;
        const startW = curW;
        const startH = curH;

        const onMove = (me: MouseEvent) => {
          const dx = me.clientX - startX;
          const dy = me.clientY - startY;
          const rawW =
            corner === "ne" || corner === "se"
              ? Math.abs(dx) >= Math.abs(dy * aspect)
                ? startW + dx
                : (startH + (corner === "se" ? dy : -dy)) * aspect
              : Math.abs(dx) >= Math.abs(dy * aspect)
              ? startW - dx
              : (startH + (corner === "sw" ? dy : -dy)) * aspect;

          const nextW = Math.max(18, rawW);
          const nextH = Math.max(18, nextW / Math.max(0.05, aspect));

          curW = nextW;
          curH = nextH;
          if (corner === "nw" || corner === "sw") {
            curLeft = startL + (startW - nextW);
          } else {
            curLeft = startL;
          }
          if (corner === "nw" || corner === "ne") {
            curTop = startT + (startH - nextH);
          } else {
            curTop = startT;
          }
          syncFrame();
        };

        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          void commitTransform();
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      frame.appendChild(handle);
    }

    frame.addEventListener("keydown", (e) => {
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        e.stopPropagation();
        void this.handleDeleteImage(tab.doc.docId, pageIndex, img.objectIndex);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.clearSelection();
        return;
      }
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 10 : 2;
        if (e.key === "ArrowLeft") curLeft -= step;
        if (e.key === "ArrowRight") curLeft += step;
        if (e.key === "ArrowUp") curTop -= step;
        if (e.key === "ArrowDown") curTop += step;
        syncFrame();
        void commitTransform();
      }
    });

    layer.appendChild(frame);
    frame.focus({ preventScroll: true });
    this.active = {
      docId: tab.doc.docId,
      pageIndex,
      image: img,
      slot,
      frameEl: frame,
      restoreCanvas: restorePreDragCanvas,
    };

    store.update((d) => {
      d.statusMessage =
        "Imagen seleccionada: arrastra para mover, esquinas para escalar, clic derecho para capas, Supr para borrar";
    });

    if (initialDragEvent) {
      startMoveDrag(initialDragEvent);
    }
  }

  private async handleDeleteImage(
    docId: string,
    pageIndex: number,
    objectIndex: number
  ): Promise<void> {
    this.closeContextMenu();
    this.clearSelection();
    try {
      const updated = await deletePageObject(docId, pageIndex, objectIndex);
      this.onMutated(updated, pageIndex, "Imagen eliminada (Ctrl+Z para deshacer)");
    } catch (err) {
      console.error("Delete image error:", err);
    }
  }

  private async handleZOrder(
    docId: string,
    pageIndex: number,
    objectIndex: number,
    toFront: boolean
  ): Promise<void> {
    this.closeContextMenu();
    this.clearSelection();
    try {
      const updated = await setImageZOrder(docId, pageIndex, objectIndex, toFront);
      this.onMutated(
        updated,
        pageIndex,
        toFront
          ? "Imagen traída al frente (Ctrl+Z para deshacer)"
          : "Imagen enviada al fondo (Ctrl+Z para deshacer)"
      );
    } catch (err) {
      console.error("Z-order error:", err);
    }
  }

  private async handleRemoveBg(
    docId: string,
    pageIndex: number,
    objectIndex: number
  ): Promise<void> {
    this.closeContextMenu();
    this.clearSelection();
    try {
      const updated = await removeImageWhiteBg(docId, pageIndex, objectIndex);
      this.onMutated(
        updated,
        pageIndex,
        "Fondo blanco eliminado de la imagen (Ctrl+Z para deshacer)"
      );
    } catch (err) {
      console.error("Remove bg error:", err);
    }
  }

  private openContextMenu(
    clientX: number,
    clientY: number,
    tab: TabSession,
    pageIndex: number,
    img: PageImageDto
  ): void {
    this.closeContextMenu();

    const menu = document.createElement("div");
    menu.className = "scarlet-context-menu";
    menu.setAttribute("role", "menu");

    const addItem = (label: string, iconSvg: string, danger: boolean, action: () => void) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ctx-menu-item${danger ? " danger" : ""}`;
      btn.innerHTML = `<span class="ctx-menu-ico">${iconSvg}</span><span>${label}</span>`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        action();
      });
      menu.appendChild(btn);
    };

    const frontIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="8" y="8" width="12" height="12" rx="2" fill="currentColor" fill-opacity="0.18"/><rect x="4" y="4" width="12" height="12" rx="2"/></svg>`;
    const backIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="12" height="12" rx="2"/><rect x="8" y="8" width="12" height="12" rx="2" fill="currentColor" fill-opacity="0.22"/></svg>`;
    const bgIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 15l5-5 4 4 3-3 6 6"/></svg>`;
    const delIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg>`;

    addItem("Traer al frente", frontIco, false, () => {
      void this.handleZOrder(tab.doc.docId, pageIndex, img.objectIndex, true);
    });
    addItem("Enviar al fondo", backIco, false, () => {
      void this.handleZOrder(tab.doc.docId, pageIndex, img.objectIndex, false);
    });
    addItem("Quitar fondo blanco", bgIco, false, () => {
      void this.handleRemoveBg(tab.doc.docId, pageIndex, img.objectIndex);
    });

    const div = document.createElement("div");
    div.className = "ctx-menu-divider";
    menu.appendChild(div);

    addItem("Eliminar imagen (Supr)", delIco, true, () => {
      void this.handleDeleteImage(tab.doc.docId, pageIndex, img.objectIndex);
    });

    document.body.appendChild(menu);
    const mw = menu.offsetWidth || 196;
    const mh = menu.offsetHeight || 160;
    const left = Math.min(clientX, window.innerWidth - mw - 10);
    const top = Math.min(clientY, window.innerHeight - mh - 10);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;

    this.contextMenu = menu;
  }
}
