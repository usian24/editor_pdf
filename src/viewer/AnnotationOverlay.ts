import {
  addInkStroke,
  addMarkupAnnotation,
  addShape,
  addStickyNote,
  deleteAnnotation,
  listAnnotations,
  updateStickyNote,
  type AnnotationDto,
  type DocumentInfo,
  type PageDimension,
  type PointPt,
  type RectPt,
  type ShapeKind,
} from "../ipc/pdfClient";
import { store, type ToolMode } from "../state/appState";
import { icons } from "../ui/icons";

const SVG_NS = "http://www.w3.org/2000/svg";

export type DocMutatedCallback = (updated: DocumentInfo, pageIndex: number) => void;

export function isShapeTool(mode: ToolMode): mode is ShapeKind {
  return (
    mode === "rect" ||
    mode === "ellipse" ||
    mode === "line" ||
    mode === "arrow" ||
    mode === "triangle" ||
    mode === "diamond" ||
    mode === "star"
  );
}

export function isDrawingTool(mode: ToolMode): boolean {
  return (
    mode === "highlight" ||
    mode === "underline" ||
    mode === "strikeout" ||
    mode === "ink" ||
    isShapeTool(mode)
  );
}

export function isAnnotationTool(mode: ToolMode): boolean {
  return isDrawingTool(mode) || mode === "sticky-note";
}

function clientToPdf(
  clientX: number,
  clientY: number,
  slot: HTMLElement,
  pageDim: PageDimension
): { xPt: number; yPt: number; px: number; py: number; scale: number } {
  const rect = slot.getBoundingClientRect();
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const px = Math.max(0, Math.min(w, clientX - rect.left));
  const py = Math.max(0, Math.min(h, clientY - rect.top));
  return {
    xPt: (px / w) * pageDim.widthPt,
    yPt: (1 - py / h) * pageDim.heightPt,
    px,
    py,
    scale: w / Math.max(1, pageDim.widthPt),
  };
}

export function updateAnnotationLayerMode(layer: HTMLElement, mode: ToolMode): void {
  layer.classList.toggle("drawing", isDrawingTool(mode));
  layer.classList.toggle("sticky-mode", mode === "sticky-note");
}

function openStickyPopover(
  pinsContainer: HTMLElement,
  slot: HTMLElement,
  px: number,
  py: number,
  initialText: string,
  onSave: (text: string) => Promise<void>,
  onDelete?: () => Promise<void>
): void {
  pinsContainer.querySelectorAll(".sticky-note-popover").forEach((el) => el.remove());

  const pop = document.createElement("div");
  pop.className = "sticky-note-popover";
  const maxLeft = Math.max(8, slot.clientWidth - 242);
  const maxTop = Math.max(8, slot.clientHeight - 140);
  pop.style.left = `${Math.min(maxLeft, Math.max(8, px))}px`;
  pop.style.top = `${Math.min(maxTop, Math.max(8, py + 8))}px`;

  const ta = document.createElement("textarea");
  ta.value = initialText;
  ta.placeholder = "Escribe tu nota adhesiva...";

  const actions = document.createElement("div");
  actions.className = "sticky-note-actions";

  const leftGroup = document.createElement("div");
  leftGroup.style.display = "flex";
  leftGroup.style.gap = "4px";
  if (onDelete) {
    const btnDel = document.createElement("button");
    btnDel.className = "btn";
    btnDel.textContent = "Eliminar";
    btnDel.title = "Eliminar nota";
    btnDel.addEventListener("click", () => {
      pop.remove();
      void onDelete();
    });
    leftGroup.appendChild(btnDel);
  }

  const rightGroup = document.createElement("div");
  rightGroup.style.display = "flex";
  rightGroup.style.gap = "4px";

  const btnCancel = document.createElement("button");
  btnCancel.className = "btn";
  btnCancel.textContent = "Cerrar";
  btnCancel.addEventListener("click", () => pop.remove());

  const btnSave = document.createElement("button");
  btnSave.className = "btn primary";
  btnSave.textContent = "Guardar";
  const commit = async () => {
    const text = ta.value.trim();
    if (!text) {
      pop.remove();
      return;
    }
    pop.remove();
    await onSave(text);
  };
  btnSave.addEventListener("click", () => void commit());
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      pop.remove();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void commit();
    }
  });

  rightGroup.append(btnCancel, btnSave);
  actions.append(leftGroup, rightGroup);
  pop.append(ta, actions);
  pop.addEventListener("mousedown", (e) => e.stopPropagation());
  pinsContainer.appendChild(pop);
  ta.focus();
}

export function mountAnnotationLayer(
  slot: HTMLElement,
  pageIndex: number,
  onDocMutated: DocMutatedCallback
): HTMLElement {
  const layer = document.createElement("div");
  layer.className = "pdf-annot-layer";

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "pdf-annot-svg");

  const pins = document.createElement("div");
  pins.className = "annot-pins-container";

  layer.append(svg, pins);

  layer.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".sticky-note-pin") || target.closest(".sticky-note-popover")) {
      return;
    }
    const state = store.get();
    const tab = store.getActiveTab();
    if (!tab) return;
    const pageDim = tab.doc.pages[pageIndex];
    if (!pageDim) return;

    const mode = state.toolMode;
    if (mode === "sticky-note") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clientToPdf(e.clientX, e.clientY, slot, pageDim);
      openStickyPopover(pins, slot, pt.px, pt.py, "", async (text) => {
        const updated = await addStickyNote(tab.doc.docId, pageIndex, {
          xPt: pt.xPt,
          yPt: pt.yPt,
          contents: text,
          colorHex: "#f59e0b",
        });
        onDocMutated(updated, pageIndex);
      });
      return;
    }

    if (!isDrawingTool(mode)) return;
    e.preventDefault();
    e.stopPropagation();

    const start = clientToPdf(e.clientX, e.clientY, slot, pageDim);
    const strokePx = Math.max(1.5, state.annotStrokeWidth * start.scale);
    const color =
      mode === "highlight" || mode === "underline" || mode === "strikeout"
        ? state.highlightColor
        : state.annotColor;

    if (mode === "ink") {
      const ptsPt: PointPt[] = [{ x: start.xPt, y: start.yPt }];
      const ptsPx: Array<[number, number]> = [[start.px, start.py]];
      const poly = document.createElementNS(SVG_NS, "polyline");
      poly.setAttribute("fill", "none");
      poly.setAttribute("stroke", color);
      poly.setAttribute("stroke-width", strokePx.toFixed(2));
      poly.setAttribute("stroke-linecap", "round");
      poly.setAttribute("stroke-linejoin", "round");
      poly.setAttribute("points", `${start.px},${start.py}`);
      svg.appendChild(poly);

      const onMove = (ev: MouseEvent) => {
        const cur = clientToPdf(ev.clientX, ev.clientY, slot, pageDim);
        const last = ptsPx[ptsPx.length - 1];
        if (Math.hypot(cur.px - last[0], cur.py - last[1]) < 2) return;
        ptsPx.push([cur.px, cur.py]);
        ptsPt.push({ x: cur.xPt, y: cur.yPt });
        poly.setAttribute("points", ptsPx.map(([x, y]) => `${x},${y}`).join(" "));
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        poly.remove();
        if (ptsPt.length >= 2) {
          void addInkStroke(tab.doc.docId, pageIndex, {
            pointsPt: ptsPt,
            colorHex: color,
            strokeWidthPt: state.annotStrokeWidth,
            opacity: 1.0,
          })
            .then((updated) => onDocMutated(updated, pageIndex))
            .catch((err) => {
              store.update((d) => {
                d.statusMessage = `Error al guardar trazo: ${String(err)}`;
              });
            });
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return;
    }

    // Shape or Markup drag box (supports both drag-to-size AND 1-click default placement)
    let lastPt = { xPt: start.xPt, yPt: start.yPt, px: start.px, py: start.py };
    const isPolyShape = mode === "triangle" || mode === "diamond" || mode === "star";
    const preview = document.createElementNS(
      SVG_NS,
      mode === "ellipse"
        ? "ellipse"
        : mode === "line" || mode === "arrow"
          ? "line"
          : isPolyShape
            ? "polygon"
            : "rect"
    );
    preview.setAttribute("stroke", color);
    preview.setAttribute("stroke-width", mode === "highlight" ? "1" : strokePx.toFixed(2));
    preview.setAttribute(
      "fill",
      mode === "highlight"
        ? color
        : state.annotFillColor !== "none" && mode !== "line" && mode !== "arrow"
          ? state.annotFillColor
          : "none"
    );
    if (mode === "highlight") {
      preview.setAttribute("fill-opacity", "0.35");
    }
    svg.appendChild(preview);

    const updatePreview = (cur: { px: number; py: number }) => {
      const l = Math.min(start.px, cur.px);
      const r = Math.max(start.px, cur.px);
      const t = Math.min(start.py, cur.py);
      const b = Math.max(start.py, cur.py);
      const mx = (l + r) * 0.5;
      const my = (t + b) * 0.5;
      if (mode === "line" || mode === "arrow") {
        preview.setAttribute("x1", String(start.px));
        preview.setAttribute("y1", String(start.py));
        preview.setAttribute("x2", String(cur.px));
        preview.setAttribute("y2", String(cur.py));
      } else if (mode === "ellipse") {
        preview.setAttribute("cx", String(mx));
        preview.setAttribute("cy", String(my));
        preview.setAttribute("rx", String(Math.abs(r - l) * 0.5));
        preview.setAttribute("ry", String(Math.abs(b - t) * 0.5));
      } else if (mode === "triangle") {
        preview.setAttribute("points", `${mx},${t} ${r},${b} ${l},${b}`);
      } else if (mode === "diamond") {
        preview.setAttribute("points", `${mx},${t} ${r},${my} ${mx},${b} ${l},${my}`);
      } else if (mode === "star") {
        const rx = (r - l) * 0.5;
        const ry = (b - t) * 0.5;
        const pts: string[] = [];
        for (let i = 0; i < 10; i++) {
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const k = i % 2 === 0 ? 1 : 0.42;
          pts.push(`${(mx + rx * k * Math.cos(a)).toFixed(1)},${(my + ry * k * Math.sin(a)).toFixed(1)}`);
        }
        preview.setAttribute("points", pts.join(" "));
      } else {
        preview.setAttribute("x", String(l));
        preview.setAttribute("y", String(t));
        preview.setAttribute("width", String(r - l));
        preview.setAttribute("height", String(b - t));
      }
    };
    updatePreview(start);

    const onMove = (ev: MouseEvent) => {
      const cur = clientToPdf(ev.clientX, ev.clientY, slot, pageDim);
      lastPt = cur;
      updatePreview(cur);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      preview.remove();
      const draggedDist = Math.hypot(lastPt.px - start.px, lastPt.py - start.py);

      if (mode === "highlight" || mode === "underline" || mode === "strikeout") {
        if (draggedDist < 4) return;
        const rectPt: RectPt = {
          left: Math.min(start.xPt, lastPt.xPt),
          right: Math.max(start.xPt, lastPt.xPt),
          bottom: Math.min(start.yPt, lastPt.yPt),
          top: Math.max(start.yPt, lastPt.yPt),
        };
        void addMarkupAnnotation(tab.doc.docId, pageIndex, {
          kind: mode,
          rectsPt: [rectPt],
          colorHex: color,
        })
          .then((updated) => onDocMutated(updated, pageIndex))
          .catch((err) => {
            store.update((d) => {
              d.statusMessage = `Error al marcar: ${String(err)}`;
            });
          });
      } else if (isShapeTool(mode)) {
        let startPt: PointPt = { x: start.xPt, y: start.yPt };
        let endPt: PointPt = { x: lastPt.xPt, y: lastPt.yPt };
        if (draggedDist < 5) {
          // 1-click placement: insert neat default-sized shape centered at click
          if (mode === "line" || mode === "arrow") {
            startPt = {
              x: Math.max(16, start.xPt - 45),
              y: start.yPt,
            };
            endPt = {
              x: Math.min(pageDim.widthPt - 16, start.xPt + 45),
              y: start.yPt,
            };
          } else {
            startPt = {
              x: Math.max(16, start.xPt - 45),
              y: Math.min(pageDim.heightPt - 16, start.yPt + 28),
            };
            endPt = {
              x: Math.min(pageDim.widthPt - 16, start.xPt + 45),
              y: Math.max(16, start.yPt - 28),
            };
          }
        }
        void addShape(tab.doc.docId, pageIndex, {
          shape: mode,
          startPt,
          endPt,
          strokeColor: state.annotColor,
          fillColor: state.annotFillColor === "none" ? null : state.annotFillColor,
          strokeWidthPt: state.annotStrokeWidth,
          opacity: 1.0,
        })
          .then((updated) => onDocMutated(updated, pageIndex))
          .catch((err) => {
            store.update((d) => {
              d.statusMessage = `Error al dibujar figura: ${String(err)}`;
            });
          });
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  return layer;
}

export async function refreshAnnotationPins(
  slot: HTMLElement,
  docId: string,
  pageIndex: number,
  onDocMutated: DocMutatedCallback
): Promise<void> {
  const pins = slot.querySelector(".annot-pins-container") as HTMLElement | null;
  if (!pins) return;
  let annots: AnnotationDto[] = [];
  try {
    annots = await listAnnotations(docId, pageIndex);
  } catch {
    return;
  }
  if (!slot.isConnected) return;
  pins.innerHTML = "";

  for (const annot of annots) {
    if (annot.kind !== "text") continue;
    const pin = document.createElement("div");
    pin.className = "sticky-note-pin";
    pin.style.left = `${annot.normBounds.left * 100}%`;
    pin.style.top = `${annot.normBounds.top * 100}%`;
    pin.style.background = annot.colorHex || "#f59e0b";
    pin.style.color = "#162019";
    pin.innerHTML = icons.note(13);
    pin.title = annot.contents || "Nota adhesiva";

    pin.addEventListener("click", (e) => {
      e.stopPropagation();
      const px = annot.normBounds.left * slot.clientWidth;
      const py = annot.normBounds.top * slot.clientHeight;
      openStickyPopover(
        pins,
        slot,
        px,
        py,
        annot.contents,
        async (text) => {
          const updated = await updateStickyNote(docId, pageIndex, annot.index, text);
          onDocMutated(updated, pageIndex);
        },
        async () => {
          const updated = await deleteAnnotation(docId, pageIndex, annot.index);
          onDocMutated(updated, pageIndex);
        }
      );
    });
    pins.appendChild(pin);
  }
}

export async function applyMarkupToDomSelection(
  kind: "highlight" | "underline" | "strikeout",
  colorHex: string,
  customSelection?: { pageIndex: number; rectsPt: RectPt[] } | null
): Promise<{ updated: DocumentInfo; pageIndex: number } | null> {
  const tab = store.getActiveTab();
  if (!tab) return null;

  if (customSelection && customSelection.rectsPt.length > 0) {
    const updated = await addMarkupAnnotation(tab.doc.docId, customSelection.pageIndex, {
      kind,
      rectsPt: customSelection.rectsPt,
      colorHex,
    });
    return { updated, pageIndex: customSelection.pageIndex };
  }

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

  const range = sel.getRangeAt(0);
  const startNode =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  const slot = startNode?.closest(".pdf-page-slot") as HTMLElement | null;
  if (!slot) return null;

  const pageIndex = Number(slot.dataset.pageIndex ?? "-1");
  const pageDim = tab.doc.pages[pageIndex];
  if (!pageDim) return null;

  const slotRect = slot.getBoundingClientRect();
  const rectsPt: RectPt[] = [];
  for (const r of Array.from(range.getClientRects())) {
    if (r.width < 1 || r.height < 1) continue;
    const leftPt = ((r.left - slotRect.left) / Math.max(1, slotRect.width)) * pageDim.widthPt;
    const rightPt = ((r.right - slotRect.left) / Math.max(1, slotRect.width)) * pageDim.widthPt;
    const topPt = (1 - (r.top - slotRect.top) / Math.max(1, slotRect.height)) * pageDim.heightPt;
    const bottomPt =
      (1 - (r.bottom - slotRect.top) / Math.max(1, slotRect.height)) * pageDim.heightPt;
    rectsPt.push({
      left: Math.max(0, leftPt),
      right: Math.min(pageDim.widthPt, rightPt),
      bottom: Math.max(0, Math.min(topPt, bottomPt)),
      top: Math.min(pageDim.heightPt, Math.max(topPt, bottomPt)),
    });
  }
  if (rectsPt.length === 0) return null;

  sel.removeAllRanges();
  const updated = await addMarkupAnnotation(tab.doc.docId, pageIndex, {
    kind,
    rectsPt,
    colorHex,
  });
  return { updated, pageIndex };
}
