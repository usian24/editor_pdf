import type {
  BookmarkNode,
  DocumentInfo,
  SearchMatch,
} from "../ipc/pdfClient";

export type ToolMode =
  | "select"
  | "hand"
  | "edit-text"
  | "highlight"
  | "underline"
  | "strikeout"
  | "ink"
  | "rect"
  | "ellipse"
  | "line"
  | "arrow"
  | "triangle"
  | "diamond"
  | "star"
  | "sticky-note";
export type FitMode = "custom" | "fit-width" | "fit-page";
export type SidebarTab = "thumbnails" | "bookmarks";
export type ThemeMode = "light" | "dark";
export type RibbonSection = "home" | "insert" | "draw" | "pages";

export interface TabSession {
  doc: DocumentInfo;
  dirty: boolean;
  currentPage: number; // 0-based
  zoom: number; // 1.0 = 100%
  fitMode: FitMode;
  selectedPages: Set<number>;
  bookmarks: BookmarkNode[];
  searchQuery: string;
  searchMatches: SearchMatch[];
  activeMatchIndex: number;
}

export interface RichCopiedText {
  text: string;
  fontName: string;
  fontSizePt: number;
  lineHeightPt: number;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
  align: "left" | "center" | "right";
  maxWidthPt: number;
  singleLineNoWrap: boolean;
}

export interface AppState {
  tabs: TabSession[];
  activeTabId: string | null;
  activeRibbon: RibbonSection;
  backstageOpen: boolean;
  toolMode: ToolMode;
  annotColor: string;
  highlightColor: string;
  annotFillColor: string;
  annotStrokeWidth: number;
  copiedStyle: RichCopiedText | null;
  copiedPage: { docId: string; pageIndex: number } | null;
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  searchOpen: boolean;
  theme: ThemeMode;
  statusMessage: string;
}

type Listener = (state: AppState) => void;

class Store {
  private state: AppState = {
    tabs: [],
    activeTabId: null,
    activeRibbon: "home",
    backstageOpen: true,
    toolMode: "select",
    annotColor: "#c81e32",
    highlightColor: "#facc15",
    annotFillColor: "none",
    annotStrokeWidth: 2,
    copiedStyle: null,
    copiedPage: null,
    sidebarOpen: true,
    sidebarTab: "thumbnails",
    searchOpen: false,
    theme: "light",
    statusMessage: "Listo",
  };

  private listeners = new Set<Listener>();

  get(): AppState {
    return this.state;
  }

  getActiveTab(): TabSession | null {
    if (!this.state.activeTabId) return null;
    return (
      this.state.tabs.find((t) => t.doc.docId === this.state.activeTabId) ??
      null
    );
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  update(mutator: (draft: AppState) => void): void {
    mutator(this.state);
    document.documentElement.setAttribute("data-theme", this.state.theme);
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

export const store = new Store();
