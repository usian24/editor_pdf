import { invoke } from "@tauri-apps/api/core";

export interface PageDimension {
  index: number;
  widthPt: number;
  heightPt: number;
  rotation: number;
}

export interface DocumentInfo {
  docId: string;
  path: string;
  fileName: string;
  title: string | null;
  author: string | null;
  pageCount: number;
  pages: PageDimension[];
  revision: number;
}

export interface BookmarkNode {
  title: string;
  pageIndex: number | null;
  children: BookmarkNode[];
}

export interface TextCharRect {
  ch: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface NormalizedRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SearchMatch {
  pageIndex: number;
  snippet: string;
  rects: NormalizedRect[];
}

export async function openDocument(
  path: string,
  password?: string
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("open_document", {
    path,
    password: password ?? null,
  });
}

export async function closeDocument(docId: string): Promise<void> {
  return invoke("close_document", { docId });
}

export async function saveDocument(
  docId: string,
  targetPath?: string
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("save_document", {
    docId,
    targetPath: targetPath ?? null,
  });
}

export async function getBookmarks(docId: string): Promise<BookmarkNode[]> {
  return invoke<BookmarkNode[]>("get_bookmarks", { docId });
}

export async function searchText(
  docId: string,
  query: string,
  caseSensitive = false
): Promise<SearchMatch[]> {
  return invoke<SearchMatch[]>("search_text", {
    docId,
    query,
    caseSensitive,
  });
}

export async function renderPagePng(
  docId: string,
  pageIndex: number,
  widthPx: number
): Promise<Blob> {
  const buffer = await invoke<ArrayBuffer>("render_page", {
    docId,
    pageIndex,
    widthPx: Math.round(widthPx),
  });
  return new Blob([buffer], { type: "image/png" });
}

export async function renderPageExcludingPng(
  docId: string,
  pageIndex: number,
  widthPx: number,
  hiddenObjectIndices: number[]
): Promise<Blob> {
  const buffer = await invoke<ArrayBuffer>("render_page_excluding", {
    docId,
    pageIndex,
    widthPx: Math.round(widthPx),
    hiddenObjectIndices,
  });
  return new Blob([buffer], { type: "image/png" });
}

export async function renderThumbnailPng(
  docId: string,
  pageIndex: number,
  maxWidth = 180
): Promise<Blob> {
  const buffer = await invoke<ArrayBuffer>("render_thumbnail", {
    docId,
    pageIndex,
    maxWidth: Math.round(maxWidth),
  });
  return new Blob([buffer], { type: "image/png" });
}

export async function getPageTextLayout(
  docId: string,
  pageIndex: number
): Promise<TextCharRect[]> {
  return invoke<TextCharRect[]>("get_page_text_layout", {
    docId,
    pageIndex,
  });
}

export async function rotatePages(
  docId: string,
  pages: number[],
  degrees: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("rotate_pages", { docId, pages, degrees });
}

export async function deletePages(
  docId: string,
  pages: number[]
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("delete_pages", { docId, pages });
}

export async function insertBlankPage(
  docId: string,
  atIndex: number,
  widthPt: number,
  heightPt: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("insert_blank_page", {
    docId,
    atIndex,
    widthPt,
    heightPt,
  });
}

export async function reorderPages(
  docId: string,
  fromIndex: number,
  toIndex: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("reorder_pages", {
    docId,
    fromIndex,
    toIndex,
  });
}

export async function extractPages(
  docId: string,
  pages: number[],
  outputPath: string
): Promise<void> {
  return invoke("extract_pages", { docId, pages, outputPath });
}

export async function mergeDocuments(
  paths: string[],
  outputPath: string
): Promise<void> {
  return invoke("merge_documents", { paths, outputPath });
}

export interface RectPt {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface EditableParagraph {
  id: string;
  objectIndices: number[];
  text: string;
  boundsPt: RectPt;
  normBounds: NormalizedRect;
  maxWidthPt: number;
  fontSizePt: number;
  lineHeightPt: number;
  fontName: string;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
}

export interface ParagraphEditRequest {
  objectIndices: number[];
  newText: string;
  boundsPt: RectPt;
  maxWidthPt: number;
  fontSizePt: number;
  lineHeightPt: number;
  fontName: string;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
  align?: "left" | "center" | "right";
}

export async function extractEditableParagraphs(
  docId: string,
  pageIndex: number
): Promise<EditableParagraph[]> {
  return invoke<EditableParagraph[]>("extract_editable_paragraphs", {
    docId,
    pageIndex,
  });
}

export async function applyParagraphEdit(
  docId: string,
  pageIndex: number,
  edit: ParagraphEditRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("apply_paragraph_edit", {
    docId,
    pageIndex,
    edit,
  });
}

export async function applyRedactions(
  docId: string,
  pageIndex: number,
  areas: RectPt[]
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("apply_redactions", {
    docId,
    pageIndex,
    areas,
  });
}
