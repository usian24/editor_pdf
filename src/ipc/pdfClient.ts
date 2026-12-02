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
  canUndo: boolean;
  canRedo: boolean;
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

export interface RawRgbaFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

function decodeRawRgbaFrame(buffer: ArrayBuffer): RawRgbaFrame {
  const view = new DataView(buffer);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const rgba = new Uint8ClampedArray(buffer, 8, width * height * 4);
  return { width, height, rgba };
}

export async function renderPageFrame(
  docId: string,
  pageIndex: number,
  widthPx: number
): Promise<RawRgbaFrame> {
  const buffer = await invoke<ArrayBuffer>("render_page", {
    docId,
    pageIndex,
    widthPx: Math.round(widthPx),
  });
  return decodeRawRgbaFrame(buffer);
}

export async function renderPageExcludingFrame(
  docId: string,
  pageIndex: number,
  widthPx: number,
  hiddenObjectIndices: number[]
): Promise<RawRgbaFrame> {
  const buffer = await invoke<ArrayBuffer>("render_page_excluding", {
    docId,
    pageIndex,
    widthPx: Math.round(widthPx),
    hiddenObjectIndices,
  });
  return decodeRawRgbaFrame(buffer);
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

export async function duplicatePage(
  sourceDocId: string,
  sourceIndex: number,
  targetDocId: string,
  targetIndex: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("duplicate_page", {
    sourceDocId,
    sourceIndex,
    targetDocId,
    targetIndex,
  });
}

export async function appendPdf(
  docId: string,
  paths: string[],
  atIndex?: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("append_pdf", {
    docId,
    paths,
    atIndex: atIndex ?? null,
  });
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
  lineNormRects: NormalizedRect[];
  baselineYPt: number;
  inTableCell: boolean;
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
  baselineYPt: number;
  singleLineNoWrap: boolean;
  maxWidthPt: number;
  fontSizePt: number;
  lineHeightPt: number;
  fontName: string;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
  align?: "left" | "center" | "right";
}

export interface AddTextBoxRequest {
  text: string;
  xPt: number;
  yTopPt: number;
  maxWidthPt: number;
  fontSizePt: number;
  fontName: string;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
  align?: "left" | "center" | "right";
  lineHeightPt?: number;
  singleLineNoWrap?: boolean;
}

export interface MoveParagraphRequest {
  objectIndices: number[];
  dxPt: number;
  dyPt: number;
}

export async function addTextBox(
  docId: string,
  pageIndex: number,
  req: AddTextBoxRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("add_text_box", { docId, pageIndex, req });
}

export async function moveParagraph(
  docId: string,
  pageIndex: number,
  req: MoveParagraphRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("move_paragraph", { docId, pageIndex, req });
}

export async function undoDocument(docId: string): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("undo_document", { docId });
}

export async function redoDocument(docId: string): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("redo_document", { docId });
}

export interface PointPt {
  x: number;
  y: number;
}

export interface AnnotationDto {
  index: number;
  kind: string;
  normBounds: NormalizedRect;
  boundsPt: RectPt;
  contents: string;
  colorHex: string;
}

export interface MarkupAnnotationRequest {
  kind: "highlight" | "underline" | "strikeout";
  rectsPt: RectPt[];
  colorHex: string;
}

export interface InkStrokeRequest {
  pointsPt: PointPt[];
  colorHex: string;
  strokeWidthPt: number;
  opacity: number;
}

export type ShapeKind =
  | "rect"
  | "ellipse"
  | "line"
  | "arrow"
  | "triangle"
  | "diamond"
  | "star";

export interface ShapeRequest {
  shape: ShapeKind;
  startPt: PointPt;
  endPt: PointPt;
  strokeColor: string;
  fillColor: string | null;
  strokeWidthPt: number;
  opacity: number;
}

export interface StickyNoteRequest {
  xPt: number;
  yPt: number;
  contents: string;
  colorHex: string;
}

export interface InsertImageRequest {
  xPt: number;
  yBottomPt: number;
  widthPt: number;
  heightPt: number | null;
  imageBytes: number[];
  removeWhiteBg: boolean;
}

export async function listAnnotations(
  docId: string,
  pageIndex: number
): Promise<AnnotationDto[]> {
  return invoke<AnnotationDto[]>("list_annotations", { docId, pageIndex });
}

export async function addMarkupAnnotation(
  docId: string,
  pageIndex: number,
  req: MarkupAnnotationRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("add_markup_annotation", { docId, pageIndex, req });
}

export async function addInkStroke(
  docId: string,
  pageIndex: number,
  req: InkStrokeRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("add_ink_stroke", { docId, pageIndex, req });
}

export async function addShape(
  docId: string,
  pageIndex: number,
  req: ShapeRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("add_shape", { docId, pageIndex, req });
}

export async function addStickyNote(
  docId: string,
  pageIndex: number,
  req: StickyNoteRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("add_sticky_note", { docId, pageIndex, req });
}

export async function updateStickyNote(
  docId: string,
  pageIndex: number,
  annotIndex: number,
  contents: string
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("update_sticky_note", {
    docId,
    pageIndex,
    annotIndex,
    contents,
  });
}

export async function deleteAnnotation(
  docId: string,
  pageIndex: number,
  annotIndex: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("delete_annotation", {
    docId,
    pageIndex,
    annotIndex,
  });
}

export interface InsertImageFileRequest {
  path: string;
  xPt?: number;
  yBottomPt?: number;
  widthPt?: number;
  removeWhiteBg: boolean;
}

export async function insertImage(
  docId: string,
  pageIndex: number,
  req: InsertImageRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("insert_image", { docId, pageIndex, req });
}

export async function insertImageFile(
  docId: string,
  pageIndex: number,
  req: InsertImageFileRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("insert_image_file", { docId, pageIndex, req });
}

export async function readImageDataUrl(path: string): Promise<string> {
  return invoke<string>("read_image_data_url", { path });
}

export interface PageImageDto {
  objectIndex: number;
  normBounds: NormalizedRect;
  boundsPt: RectPt;
}

export interface UpdateImageTransformRequest {
  objectIndex: number;
  xPt: number;
  yBottomPt: number;
  widthPt: number;
  heightPt: number;
}

export async function listPageImages(
  docId: string,
  pageIndex: number
): Promise<PageImageDto[]> {
  return invoke<PageImageDto[]>("list_page_images", { docId, pageIndex });
}

export async function updateImageTransform(
  docId: string,
  pageIndex: number,
  req: UpdateImageTransformRequest
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("update_image_transform", {
    docId,
    pageIndex,
    req,
  });
}

export async function deletePageObject(
  docId: string,
  pageIndex: number,
  objectIndex: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("delete_page_object", {
    docId,
    pageIndex,
    objectIndex,
  });
}

export async function setImageZOrder(
  docId: string,
  pageIndex: number,
  objectIndex: number,
  toFront: boolean
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("set_image_z_order", {
    docId,
    pageIndex,
    objectIndex,
    toFront,
  });
}

export async function removeImageWhiteBg(
  docId: string,
  pageIndex: number,
  objectIndex: number
): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("remove_image_white_bg", {
    docId,
    pageIndex,
    objectIndex,
  });
}

export async function renderPageImageBitmap(
  docId: string,
  pageIndex: number,
  objectIndex: number
): Promise<RawRgbaFrame> {
  const buffer = await invoke<ArrayBuffer>("render_page_image_bitmap", {
    docId,
    pageIndex,
    objectIndex,
  });
  return decodeRawRgbaFrame(buffer);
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

export interface RecoveryEntry {
  recoveryId: string;
  originalPath: string;
  fileName: string;
  recoveryPath: string;
  updatedAtMs: number;
  pageCount: number;
  revision: number;
}

export async function syncRecoverySnapshot(docId: string): Promise<RecoveryEntry> {
  return invoke<RecoveryEntry>("sync_recovery_snapshot", { docId });
}

export async function listRecoveryEntries(): Promise<RecoveryEntry[]> {
  return invoke<RecoveryEntry[]>("list_recovery_entries");
}

export async function openRecoveryEntry(recoveryId: string): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("open_recovery_entry", { recoveryId });
}

export async function discardRecoveryEntry(recoveryId: string): Promise<void> {
  return invoke("discard_recovery_entry", { recoveryId });
}

export async function discardRecoveryByPath(originalPath: string): Promise<void> {
  return invoke("discard_recovery_by_path", { originalPath });
}

export async function clearAllRecoveryEntries(): Promise<void> {
  return invoke("clear_all_recovery_entries");
}
