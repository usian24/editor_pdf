import {
  renderThumbnailPng,
  reorderPages,
  type BookmarkNode,
} from "../ipc/pdfClient";
import { store, type SidebarTab, type TabSession } from "../state/appState";

export class SidebarPanel {
  private contentEl: HTMLElement;
  private observer: IntersectionObserver | null = null;
  private thumbUrls = new Map<number, string>();
  private lastKey = "";
  private lastRev = 0;
  private onJumpToPage: (pageIndex: number) => void;
  private onDocUpdated: (tab: TabSession) => void;

  constructor(
    contentEl: HTMLElement,
    onJumpToPage: (pageIndex: number) => void,
    onDocUpdated: (tab: TabSession) => void
  ) {
    this.contentEl = contentEl;
    this.onJumpToPage = onJumpToPage;
    this.onDocUpdated = onDocUpdated;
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
        const card = this.contentEl.querySelector<HTMLElement>(
          `.thumb-card[data-page-index="${tab.currentPage}"]`
        );
        if (card) {
          void this.loadThumb(tab.doc.docId, tab.currentPage, card);
        }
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
    let dragFromIdx: number | null = null;

    for (const page of tab.doc.pages) {
      const card = document.createElement("div");
      card.className = "thumb-card";
      card.dataset.pageIndex = String(page.index);
      card.draggable = true;
      if (page.index === tab.currentPage) card.classList.add("active");

      const wrap = document.createElement("div");
      wrap.className = "thumb-img-wrap";
      const img = document.createElement("img");
      img.alt = `Miniatura ${page.index + 1}`;
      wrap.appendChild(img);

      const label = document.createElement("span");
      label.className = "thumb-label";
      label.textContent = `Página ${page.index + 1}`;

      card.addEventListener("click", () => {
        this.onJumpToPage(page.index);
      });

      card.addEventListener("dragstart", () => {
        dragFromIdx = page.index;
      });

      card.addEventListener("dragover", (e) => {
        e.preventDefault();
        card.classList.add("drag-over");
      });

      card.addEventListener("dragleave", () => {
        card.classList.remove("drag-over");
      });

      card.addEventListener("drop", async (e) => {
        e.preventDefault();
        card.classList.remove("drag-over");
        if (dragFromIdx === null || dragFromIdx === page.index) return;
        const from = dragFromIdx;
        dragFromIdx = null;
        try {
          const updated = await reorderPages(tab.doc.docId, from, page.index);
          store.update((draft) => {
            const target = draft.tabs.find((t) => t.doc.docId === tab.doc.docId);
            if (target) {
              target.doc = updated;
              target.dirty = true;
              target.currentPage = page.index;
            }
          });
          const active = store.getActiveTab();
          if (active) this.onDocUpdated(active);
        } catch (err) {
          console.error("Reorder error:", err);
        }
      });

      card.append(wrap, label);
      frag.appendChild(card);
    }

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
            this.onJumpToPage(node.pageIndex);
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
