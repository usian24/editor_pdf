import {
  deletePages,
  duplicatePage,
  insertBlankPage,
  renderThumbnailPng,
  reorderPages,
  type BookmarkNode,
} from "../ipc/pdfClient";
import { store, type SidebarTab, type TabSession } from "../state/appState";

export interface SidebarActions {
  onJumpToPage: (pageIndex: number) => void;
  onDocUpdated: (tab: TabSession, jumpToPage?: number) => void;
  onAppendExternalPdfAt: (atIndex: number) => void;
  onToast: (msg: string) => void;
}

export class SidebarPanel {
  private contentEl: HTMLElement;
  private observer: IntersectionObserver | null = null;
  private thumbUrls = new Map<number, string>();
  private lastKey = "";
  private lastRev = 0;
  private revisionRefreshTimer: number | null = null;
  private actions: SidebarActions;
  private contextMenu: HTMLElement | null = null;

  constructor(contentEl: HTMLElement, actions: SidebarActions) {
    this.contentEl = contentEl;
    this.actions = actions;
    this.contentEl.tabIndex = -1;
    this.contentEl.style.outline = "none";
    this.bindEvents();
  }

  public isFocused(): boolean {
    return (
      document.activeElement === this.contentEl ||
      this.contentEl.contains(document.activeElement)
    );
  }

  public async copyCurrentPage(): Promise<void> {
    const tab = store.getActiveTab();
    if (!tab) return;
    const pageIndex = tab.currentPage;
    store.update((d) => {
      d.copiedPage = { docId: tab.doc.docId, pageIndex };
      d.statusMessage = `Página ${pageIndex + 1} copiada (pulsa Ctrl+V para pegar una copia editable)`;
    });
    this.actions.onToast(`Página ${pageIndex + 1} copiada (Ctrl+V para pegar)`);
  }

  public async pasteCopiedPage(atIndex?: number): Promise<boolean> {
    const tab = store.getActiveTab();
    const copied = store.get().copiedPage;
    if (!tab || !copied) return false;
    const insertAt = atIndex ?? tab.currentPage + 1;
    try {
      const updated = await duplicatePage(
        copied.docId,
        copied.pageIndex,
        tab.doc.docId,
        insertAt
      );
      const landingIdx = Math.min(insertAt, updated.pageCount - 1);
      store.update((draft) => {
        const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
        if (target) {
          target.doc = updated;
          target.dirty = true;
          target.currentPage = landingIdx;
        }
        draft.statusMessage = `Hoja pegada en página ${landingIdx + 1} (lista para modificar · Ctrl+Z para deshacer)`;
      });
      const active = store.getActiveTab();
      if (active) this.actions.onDocUpdated(active, landingIdx);
      this.actions.onToast(`Copia pegada en Página ${landingIdx + 1}`);
      return true;
    } catch (err) {
      this.actions.onToast(`Error al pegar página: ${String(err)}`);
      return false;
    }
  }

  public async duplicateAt(pageIndex: number): Promise<void> {
    const tab = store.getActiveTab();
    if (!tab) return;
    const insertAt = pageIndex + 1;
    try {
      const updated = await duplicatePage(
        tab.doc.docId,
        pageIndex,
        tab.doc.docId,
        insertAt
      );
      store.update((draft) => {
        const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
        if (target) {
          target.doc = updated;
          target.dirty = true;
          target.currentPage = insertAt;
        }
        draft.statusMessage = `Página ${pageIndex + 1} duplicada en página ${insertAt + 1} (Ctrl+Z para deshacer)`;
      });
      const active = store.getActiveTab();
      if (active) this.actions.onDocUpdated(active, insertAt);
      this.actions.onToast(`Página duplicada (Página ${insertAt + 1})`);
    } catch (err) {
      this.actions.onToast(`Error al duplicar página: ${String(err)}`);
    }
  }

  public async insertBlankAt(atIndex: number): Promise<void> {
    const tab = store.getActiveTab();
    if (!tab) return;
    const refPage =
      tab.doc.pages[Math.max(0, Math.min(atIndex - 1, tab.doc.pageCount - 1))] ??
      tab.doc.pages[tab.currentPage] ?? { widthPt: 595, heightPt: 842 };
    try {
      const updated = await insertBlankPage(
        tab.doc.docId,
        atIndex,
        refPage.widthPt,
        refPage.heightPt
      );
      const landingIdx = Math.min(atIndex, updated.pageCount - 1);
      store.update((draft) => {
        const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
        if (target) {
          target.doc = updated;
          target.dirty = true;
          target.currentPage = landingIdx;
        }
        draft.statusMessage = `Hoja en blanco agregada (Página ${landingIdx + 1} · Ctrl+Z para deshacer)`;
      });
      const active = store.getActiveTab();
      if (active) this.actions.onDocUpdated(active, landingIdx);
      this.actions.onToast(`Hoja en blanco agregada (Página ${landingIdx + 1})`);
    } catch (err) {
      this.actions.onToast(`Error al agregar hoja: ${String(err)}`);
    }
  }

  public async deleteAt(pageIndex: number): Promise<void> {
    const tab = store.getActiveTab();
    if (!tab) return;
    if (tab.doc.pageCount <= 1) {
      this.actions.onToast("No puedes eliminar la única página del documento");
      return;
    }
    try {
      const updated = await deletePages(tab.doc.docId, [pageIndex]);
      const nextIdx = Math.min(pageIndex, updated.pageCount - 1);
      store.update((draft) => {
        const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
        if (target) {
          target.doc = updated;
          target.dirty = true;
          target.currentPage = nextIdx;
        }
        draft.statusMessage = "Página eliminada (Ctrl+Z para deshacer)";
      });
      const active = store.getActiveTab();
      if (active) this.actions.onDocUpdated(active, nextIdx);
      this.actions.onToast("Página eliminada");
    } catch (err) {
      this.actions.onToast(`Error al eliminar página: ${String(err)}`);
    }
  }

  private bindEvents(): void {
    window.addEventListener("mousedown", (e) => {
      const t = e.target as HTMLElement | null;
      if (this.contextMenu && t && !this.contextMenu.contains(t)) {
        this.closeContextMenu();
      }
    });
    window.addEventListener("blur", () => this.closeContextMenu());

    this.contentEl.addEventListener("contextmenu", (e) => {
      const tab = store.getActiveTab();
      if (!tab || store.get().sidebarTab !== "thumbnails") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest(".thumb-card") || t?.closest(".thumb-add-card")) return;
      e.preventDefault();
      this.openContextMenu(e.clientX, e.clientY, tab, null);
    });

    this.contentEl.addEventListener("keydown", (e) => {
      if (store.get().sidebarTab !== "thumbnails") return;
      const tab = store.getActiveTab();
      if (!tab) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "c") {
        e.preventDefault();
        e.stopPropagation();
        void this.copyCurrentPage();
      } else if (ctrl && e.key.toLowerCase() === "v") {
        if (store.get().copiedPage) {
          e.preventDefault();
          e.stopPropagation();
          void this.pasteCopiedPage(tab.currentPage + 1);
        }
      } else if (ctrl && e.key.toLowerCase() === "d") {
        e.preventDefault();
        e.stopPropagation();
        void this.duplicateAt(tab.currentPage);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        e.stopPropagation();
        void this.deleteAt(tab.currentPage);
      }
    });
  }

  private closeContextMenu(): void {
    if (!this.contextMenu) return;
    this.contextMenu.remove();
    this.contextMenu = null;
  }

  private openContextMenu(
    clientX: number,
    clientY: number,
    tab: TabSession,
    pageIndex: number | null
  ): void {
    this.closeContextMenu();
    const menu = document.createElement("div");
    menu.className = "scarlet-context-menu";
    menu.setAttribute("role", "menu");

    const addItem = (
      label: string,
      iconSvg: string,
      danger: boolean,
      disabled: boolean,
      action: () => void
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ctx-menu-item${danger ? " danger" : ""}`;
      btn.disabled = disabled;
      if (disabled) btn.style.opacity = "0.45";
      btn.innerHTML = `<span class="ctx-menu-ico">${iconSvg}</span><span>${label}</span>`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        action();
      });
      menu.appendChild(btn);
    };

    const copyIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
    const pasteIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>`;
    const plusIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>`;
    const pdfIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6M9 15h6"/></svg>`;
    const delIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg>`;

    const insertTarget = pageIndex !== null ? pageIndex + 1 : tab.doc.pageCount;
    const copied = store.get().copiedPage;

    if (pageIndex !== null) {
      addItem(`Copiar página ${pageIndex + 1} (Ctrl+C)`, copyIco, false, false, () => {
        store.update((d) => {
          d.copiedPage = { docId: tab.doc.docId, pageIndex };
          d.statusMessage = `Página ${pageIndex + 1} copiada (pulsa Ctrl+V para pegar una copia)`;
        });
        this.actions.onToast(`Página ${pageIndex + 1} copiada`);
      });
      addItem(`Duplicar página abajo (Ctrl+D)`, copyIco, false, false, () => {
        void this.duplicateAt(pageIndex);
      });
    }

    addItem(
      copied
        ? `Pegar copia aquí (pág. ${copied.pageIndex + 1})`
        : "Pegar copia aquí (copia una hoja primero)",
      pasteIco,
      false,
      !copied,
      () => {
        void this.pasteCopiedPage(insertTarget);
      }
    );

    const div1 = document.createElement("div");
    div1.className = "ctx-menu-divider";
    menu.appendChild(div1);

    addItem(
      pageIndex !== null ? "Insertar hoja en blanco abajo" : "Agregar hoja en blanco al final",
      plusIco,
      false,
      false,
      () => {
        void this.insertBlankAt(insertTarget);
      }
    );
    addItem("Insertar otro PDF aquí...", pdfIco, false, false, () => {
      this.actions.onAppendExternalPdfAt(insertTarget);
    });

    if (pageIndex !== null) {
      const div2 = document.createElement("div");
      div2.className = "ctx-menu-divider";
      menu.appendChild(div2);
      addItem(`Eliminar página ${pageIndex + 1}`, delIco, true, tab.doc.pageCount <= 1, () => {
        void this.deleteAt(pageIndex);
      });
    }

    document.body.appendChild(menu);
    const mw = menu.offsetWidth || 228;
    const mh = menu.offsetHeight || 220;
    const left = Math.min(clientX, window.innerWidth - mw - 10);
    const top = Math.min(clientY, window.innerHeight - mh - 10);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    this.contextMenu = menu;
  }

  public render(tab: TabSession | null, activeTab: SidebarTab): void {
    if (!tab) {
      this.clear();
      this.contentEl.innerHTML = `<div style="color:var(--text-secondary);padding:12px;">Abre un PDF para ver miniaturas o marcadores.</div>`;
      return;
    }

    const key = `${tab.doc.docId}:${tab.doc.pageCount}:${activeTab}`;
    if (this.lastKey !== key) {
      this.clear();
      this.lastKey = key;
      this.lastRev = tab.doc.revision;
      if (activeTab === "thumbnails") {
        this.buildThumbnails(tab);
      } else {
        this.buildBookmarks(tab.bookmarks);
      }
    } else if (this.lastRev !== tab.doc.revision) {
      this.lastRev = tab.doc.revision;
      if (activeTab === "thumbnails") {
        if (this.revisionRefreshTimer !== null) {
          window.clearTimeout(this.revisionRefreshTimer);
        }
        const targetDocId = tab.doc.docId;
        const targetRev = tab.doc.revision;
        const activePage = tab.currentPage;
        // Debounce PNG thumbnail re-renders so rapid Ctrl+Z bursts never stall pdfium-worker
        this.revisionRefreshTimer = window.setTimeout(() => {
          this.revisionRefreshTimer = null;
          if (this.lastRev !== targetRev) return;
          const cards = this.contentEl.querySelectorAll<HTMLElement>(".thumb-card");
          cards.forEach((card) => {
            const idx = Number(card.dataset.pageIndex ?? 0);
            if (idx === activePage || this.thumbUrls.has(idx)) {
              void this.loadThumb(targetDocId, idx, card);
            }
          });
        }, 220);
      }
    }

    if (activeTab === "thumbnails") {
      const cards = this.contentEl.querySelectorAll<HTMLElement>(".thumb-card");
      cards.forEach((card) => {
        const idx = Number(card.dataset.pageIndex ?? 0);
        card.classList.toggle("active", idx === tab.currentPage);
      });
    }
  }

  private clear(): void {
    if (this.revisionRefreshTimer !== null) {
      window.clearTimeout(this.revisionRefreshTimer);
      this.revisionRefreshTimer = null;
    }
    this.closeContextMenu();
    this.observer?.disconnect();
    this.observer = null;
    for (const url of this.thumbUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.thumbUrls.clear();
    this.contentEl.innerHTML = "";
  }

  private buildThumbnails(tab: TabSession): void {
    const frag = document.createDocumentFragment();
    let suppressClickUntil = 0;

    for (const page of tab.doc.pages) {
      const card = document.createElement("div");
      card.className = "thumb-card";
      card.dataset.pageIndex = String(page.index);
      card.title = "Arrastra arriba o abajo para reordenar · Clic para ir · Clic derecho para opciones";
      if (page.index === tab.currentPage) card.classList.add("active");

      const wrap = document.createElement("div");
      wrap.className = "thumb-img-wrap";
      const img = document.createElement("img");
      img.alt = `Miniatura ${page.index + 1}`;
      img.draggable = false;
      wrap.appendChild(img);

      const label = document.createElement("span");
      label.className = "thumb-label";
      label.textContent = `Página ${page.index + 1}`;

      card.addEventListener("click", () => {
        if (Date.now() < suppressClickUntil) return;
        this.contentEl.focus({ preventScroll: true });
        this.actions.onJumpToPage(page.index);
      });

      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.contentEl.focus({ preventScroll: true });
        this.actions.onJumpToPage(page.index);
        this.openContextMenu(e.clientX, e.clientY, tab, page.index);
      });

      // Pointer-based drag & drop reordering (works reliably in WebView2 even with Tauri native file drop enabled)
      card.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || tab.doc.pageCount <= 1) return;
        this.closeContextMenu();
        const startX = e.clientX;
        const startY = e.clientY;
        const cardRect = card.getBoundingClientRect();
        const offsetX = Math.min(85, Math.max(20, e.clientX - cardRect.left));
        const offsetY = Math.min(60, Math.max(16, e.clientY - cardRect.top));
        let dragging = false;
        let ghost: HTMLElement | null = null;
        let dropLine: HTMLElement | null = null;
        let rawInsertIdx = page.index;
        let lastClientY = e.clientY;
        let scrollTimer: number | null = null;

        const updateDropPosition = (clientY: number) => {
          lastClientY = clientY;
          const cards = Array.from(this.contentEl.querySelectorAll<HTMLElement>(".thumb-card"));
          if (cards.length === 0) return;

          let nextIdx = cards.length;
          for (let i = 0; i < cards.length; i++) {
            const r = cards[i].getBoundingClientRect();
            const mid = (r.top + r.bottom) * 0.5;
            if (clientY < mid) {
              nextIdx = i;
              break;
            }
          }
          rawInsertIdx = nextIdx;

          if (!dropLine) {
            dropLine = document.createElement("div");
            dropLine.className = "thumb-drop-line";
          }

          const sameSpot = rawInsertIdx === page.index || rawInsertIdx === page.index + 1;
          dropLine.style.opacity = sameSpot ? "0.25" : "1";

          if (rawInsertIdx < cards.length) {
            this.contentEl.insertBefore(dropLine, cards[rawInsertIdx]);
          } else {
            const addBtn = this.contentEl.querySelector(".thumb-add-card");
            if (addBtn) {
              this.contentEl.insertBefore(dropLine, addBtn);
            } else {
              this.contentEl.appendChild(dropLine);
            }
          }
        };

        const stepAutoScroll = () => {
          if (!dragging) return;
          const boxRect = this.contentEl.getBoundingClientRect();
          const zone = 38;
          if (lastClientY < boxRect.top + zone) {
            this.contentEl.scrollTop -= 9;
            updateDropPosition(lastClientY);
          } else if (lastClientY > boxRect.bottom - zone) {
            this.contentEl.scrollTop += 9;
            updateDropPosition(lastClientY);
          }
          scrollTimer = window.requestAnimationFrame(stepAutoScroll);
        };

        const cleanupDrag = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          window.removeEventListener("blur", cleanupDrag);
          if (scrollTimer !== null) {
            window.cancelAnimationFrame(scrollTimer);
            scrollTimer = null;
          }
          card.classList.remove("dragging-source");
          ghost?.remove();
          ghost = null;
          dropLine?.remove();
          dropLine = null;
          document.body.style.cursor = "";
        };

        const onMove = (me: MouseEvent) => {
          if (!dragging) {
            if (Math.hypot(me.clientX - startX, me.clientY - startY) < 6) return;
            dragging = true;
            suppressClickUntil = Date.now() + 260;
            card.classList.add("dragging-source");
            document.body.style.cursor = "grabbing";

            ghost = document.createElement("div");
            ghost.className = "thumb-drag-ghost";
            const ghostWrap = wrap.cloneNode(true) as HTMLElement;
            const ghostLabel = document.createElement("span");
            ghostLabel.className = "thumb-label";
            ghostLabel.textContent = `Mover Página ${page.index + 1}`;
            ghost.append(ghostWrap, ghostLabel);
            document.body.appendChild(ghost);
            scrollTimer = window.requestAnimationFrame(stepAutoScroll);
          }
          if (ghost) {
            ghost.style.left = `${(me.clientX - offsetX).toFixed(1)}px`;
            ghost.style.top = `${(me.clientY - offsetY).toFixed(1)}px`;
          }
          updateDropPosition(me.clientY);
        };

        const onUp = async () => {
          const didDrag = dragging;
          const insertSlot = rawInsertIdx;
          cleanupDrag();
          if (!didDrag) return;
          if (insertSlot === page.index || insertSlot === page.index + 1) return;

          const toIndex = insertSlot > page.index ? insertSlot - 1 : insertSlot;
          try {
            const updated = await reorderPages(tab.doc.docId, page.index, toIndex);
            store.update((draft) => {
              const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
              if (target) {
                target.doc = updated;
                target.dirty = true;
                target.currentPage = toIndex;
              }
              draft.statusMessage = `Página ${page.index + 1} movida a página ${toIndex + 1} (Ctrl+Z para deshacer)`;
            });
            // Force fresh thumbnail sync after page order change
            for (const url of this.thumbUrls.values()) {
              URL.revokeObjectURL(url);
            }
            this.thumbUrls.clear();
            this.lastKey = "";
            const active = store.getActiveTab();
            if (active) this.actions.onDocUpdated(active, toIndex);
            this.actions.onToast(`Página movida a Página ${toIndex + 1}`);
          } catch (err) {
            this.actions.onToast(`Error al reordenar página: ${String(err)}`);
          }
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        window.addEventListener("blur", cleanupDrag);
      });

      card.append(wrap, label);
      frag.appendChild(card);
    }

    // Blank page "+" card at the end of thumbnails
    const addCard = document.createElement("button");
    addCard.type = "button";
    addCard.className = "thumb-add-card";
    addCard.title = "Agregar una hoja en blanco al final del documento";
    addCard.innerHTML = `
      <div class="thumb-add-sheet">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </div>
      <span class="thumb-label">Agregar hoja</span>
    `;
    addCard.addEventListener("click", () => {
      void this.insertBlankAt(tab.doc.pageCount);
    });
    frag.appendChild(addCard);

    this.contentEl.appendChild(frag);
    this.setupThumbObserver(tab.doc.docId);
  }

  private setupThumbObserver(docId: string): void {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target as HTMLElement;
          const idx = Number(card.dataset.pageIndex ?? 0);
          if (this.thumbUrls.has(idx)) continue;
          this.observer?.unobserve(card);
          void this.loadThumb(docId, idx, card);
        }
      },
      { root: this.contentEl, rootMargin: "240px 0px", threshold: 0.01 }
    );

    this.contentEl
      .querySelectorAll<HTMLElement>(".thumb-card")
      .forEach((c) => this.observer?.observe(c));
  }

  private async loadThumb(
    docId: string,
    pageIndex: number,
    card: HTMLElement
  ): Promise<void> {
    try {
      const blob = await renderThumbnailPng(docId, pageIndex, 180);
      const prev = this.thumbUrls.get(pageIndex);
      if (prev) URL.revokeObjectURL(prev);
      const url = URL.createObjectURL(blob);
      this.thumbUrls.set(pageIndex, url);
      const img = card.querySelector("img");
      if (img) img.src = url;
    } catch (err) {
      console.error("Thumbnail error", pageIndex, err);
    }
  }

  private buildBookmarks(nodes: BookmarkNode[]): void {
    if (nodes.length === 0) {
      this.contentEl.innerHTML = `<div style="color:var(--text-secondary);padding:12px;">Este documento no tiene marcadores.</div>`;
      return;
    }

    const renderList = (items: BookmarkNode[], depth: number): HTMLElement => {
      const container = document.createElement("div");
      for (const node of items) {
        const item = document.createElement("div");
        item.className = "bookmark-item";
        item.style.paddingLeft = `${8 + depth * 14}px`;
        item.textContent = node.title;
        item.title = node.title;
        item.addEventListener("click", () => {
          if (node.pageIndex !== null) {
            this.actions.onJumpToPage(node.pageIndex);
          }
        });
        container.appendChild(item);
        if (node.children.length > 0) {
          container.appendChild(renderList(node.children, depth + 1));
        }
      }
      return container;
    };

    this.contentEl.appendChild(renderList(nodes, 0));
  }
}
