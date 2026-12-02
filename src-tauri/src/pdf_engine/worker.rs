use crate::pdf_engine::annotations::{
    add_ink_stroke_on_doc, add_markup_annotation_on_doc, add_shape_on_doc,
    add_sticky_note_on_doc, delete_annotation_on_doc, delete_page_object_on_doc,
    extract_image_rgba_frame, insert_image_file_on_doc, insert_image_on_doc,
    list_annotations_on_page, list_page_images_on_page, remove_image_white_bg_on_doc,
    set_image_z_order_on_doc, update_image_transform_on_doc, update_sticky_note_on_doc,
};
use crate::pdf_engine::cache::{RenderCache, RenderCacheKey};
use crate::pdf_engine::recovery;
use crate::pdf_engine::text_reflow::{
    add_text_box_on_doc, apply_paragraph_edit_on_doc, apply_redactions_on_page,
    extract_paragraphs_from_page, move_paragraph_on_doc, render_page_excluding_objects,
};
use crate::pdf_engine::types::{
    AddTextBoxRequest, AnnotationDto, BookmarkNode, DocumentInfo, EditableParagraph,
    InkStrokeRequest, InsertImageFileRequest, InsertImageRequest, MarkupAnnotationRequest,
    MoveParagraphRequest, NormalizedRect, PageDimension, PageImageDto, ParagraphEditRequest,
    PdfError, RecoveryEntry, RectPt, SearchMatch, ShapeRequest, StickyNoteRequest, TextCharRect,
    UpdateImageTransformRequest,
};
use image::{ImageFormat, RgbaImage};
use pdfium_render::prelude::*;
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use tokio::sync::oneshot;
use uuid::Uuid;

struct OpenDoc {
    path: String,
    password: Option<&'static str>,
    revision: u64,
    next_revision: u64,
    doc: PdfDocument<'static>,
    undo_stack: Vec<(u64, Vec<u8>)>,
    redo_stack: Vec<(u64, Vec<u8>)>,
}

enum WorkerCmd {
    OpenDocument {
        path: String,
        password: Option<String>,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    CloseDocument {
        doc_id: String,
        reply: oneshot::Sender<Result<(), PdfError>>,
    },
    SaveDocument {
        doc_id: String,
        target_path: Option<String>,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    RenderPage {
        doc_id: String,
        page_index: u32,
        width_px: u32,
        is_thumb: bool,
        reply: oneshot::Sender<Result<Vec<u8>, PdfError>>,
    },
    GetPageTextLayout {
        doc_id: String,
        page_index: u32,
        reply: oneshot::Sender<Result<Vec<TextCharRect>, PdfError>>,
    },
    GetBookmarks {
        doc_id: String,
        reply: oneshot::Sender<Result<Vec<BookmarkNode>, PdfError>>,
    },
    SearchText {
        doc_id: String,
        query: String,
        case_sensitive: bool,
        reply: oneshot::Sender<Result<Vec<SearchMatch>, PdfError>>,
    },
    RotatePages {
        doc_id: String,
        pages: Vec<u32>,
        degrees: i16,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    DeletePages {
        doc_id: String,
        pages: Vec<u32>,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    InsertBlankPage {
        doc_id: String,
        at_index: u32,
        width_pt: f32,
        height_pt: f32,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    ReorderPages {
        doc_id: String,
        from_index: u32,
        to_index: u32,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    ExtractPages {
        doc_id: String,
        pages: Vec<u32>,
        output_path: String,
        reply: oneshot::Sender<Result<(), PdfError>>,
    },
    MergeDocuments {
        paths: Vec<String>,
        output_path: String,
        reply: oneshot::Sender<Result<(), PdfError>>,
    },
    DuplicatePage {
        source_doc_id: String,
        source_index: u32,
        target_doc_id: String,
        target_index: u32,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    AppendPdf {
        doc_id: String,
        paths: Vec<String>,
        at_index: Option<u32>,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    ExtractEditableParagraphs {
        doc_id: String,
        page_index: u32,
        reply: oneshot::Sender<Result<Vec<EditableParagraph>, PdfError>>,
    },
    ApplyParagraphEdit {
        doc_id: String,
        page_index: u32,
        edit: ParagraphEditRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    ApplyRedactions {
        doc_id: String,
        page_index: u32,
        areas: Vec<RectPt>,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    RenderPageExcluding {
        doc_id: String,
        page_index: u32,
        width_px: u32,
        hidden_object_indices: Vec<u32>,
        reply: oneshot::Sender<Result<Vec<u8>, PdfError>>,
    },
    AddTextBox {
        doc_id: String,
        page_index: u32,
        req: AddTextBoxRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    MoveParagraph {
        doc_id: String,
        page_index: u32,
        req: MoveParagraphRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    UndoDocument {
        doc_id: String,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    RedoDocument {
        doc_id: String,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    ListAnnotations {
        doc_id: String,
        page_index: u32,
        reply: oneshot::Sender<Result<Vec<AnnotationDto>, PdfError>>,
    },
    AddMarkupAnnotation {
        doc_id: String,
        page_index: u32,
        req: MarkupAnnotationRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    AddInkStroke {
        doc_id: String,
        page_index: u32,
        req: InkStrokeRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    AddShape {
        doc_id: String,
        page_index: u32,
        req: ShapeRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    AddStickyNote {
        doc_id: String,
        page_index: u32,
        req: StickyNoteRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    UpdateStickyNote {
        doc_id: String,
        page_index: u32,
        annot_index: u32,
        contents: String,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    DeleteAnnotation {
        doc_id: String,
        page_index: u32,
        annot_index: u32,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    InsertImage {
        doc_id: String,
        page_index: u32,
        req: InsertImageRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    InsertImageFile {
        doc_id: String,
        page_index: u32,
        req: InsertImageFileRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    ListPageImages {
        doc_id: String,
        page_index: u32,
        reply: oneshot::Sender<Result<Vec<PageImageDto>, PdfError>>,
    },
    RenderImageBitmap {
        doc_id: String,
        page_index: u32,
        object_index: u32,
        reply: oneshot::Sender<Result<Vec<u8>, PdfError>>,
    },
    UpdateImageTransform {
        doc_id: String,
        page_index: u32,
        req: UpdateImageTransformRequest,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    DeletePageObject {
        doc_id: String,
        page_index: u32,
        object_index: u32,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    SetImageZOrder {
        doc_id: String,
        page_index: u32,
        object_index: u32,
        to_front: bool,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    RemoveImageWhiteBg {
        doc_id: String,
        page_index: u32,
        object_index: u32,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
    SyncRecoverySnapshot {
        doc_id: String,
        reply: oneshot::Sender<Result<RecoveryEntry, PdfError>>,
    },
    OpenRecoveryEntry {
        recovery_id: String,
        reply: oneshot::Sender<Result<DocumentInfo, PdfError>>,
    },
}

#[derive(Clone)]
pub struct PdfEngineHandle {
    tx: Sender<WorkerCmd>,
}

impl PdfEngineHandle {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<WorkerCmd>();

        std::thread::Builder::new()
            .name("pdfium-worker".to_string())
            .spawn(move || {
                let pdfium = match init_pdfium() {
                    Ok(p) => Box::leak(Box::new(p)) as &'static Pdfium,
                    Err(err) => {
                        eprintln!("FATAL PDFium init error: {err}");
                        while let Ok(cmd) = rx.recv() {
                            reply_init_error(cmd, &err.to_string());
                        }
                        return;
                    }
                };

                let mut docs: HashMap<String, OpenDoc> = HashMap::new();
                // 150 MB LRU cache for rendered pages and thumbnails
                let mut cache = RenderCache::new(150 * 1024 * 1024);

                while let Ok(cmd) = rx.recv() {
                    match cmd {
                        WorkerCmd::OpenDocument {
                            path,
                            password,
                            reply,
                        } => {
                            let res = handle_open(pdfium, &mut docs, path, password);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::CloseDocument { doc_id, reply } => {
                            docs.remove(&doc_id);
                            cache.invalidate_doc(&doc_id);
                            let _ = reply.send(Ok(()));
                        }
                        WorkerCmd::SaveDocument {
                            doc_id,
                            target_path,
                            reply,
                        } => {
                            let res = handle_save(pdfium, &mut docs, &mut cache, &doc_id, target_path);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::RenderPage {
                            doc_id,
                            page_index,
                            width_px,
                            is_thumb,
                            reply,
                        } => {
                            let res =
                                handle_render(&docs, &mut cache, &doc_id, page_index, width_px, is_thumb);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::GetPageTextLayout {
                            doc_id,
                            page_index,
                            reply,
                        } => {
                            let res = handle_text_layout(&docs, &doc_id, page_index);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::GetBookmarks { doc_id, reply } => {
                            let res = handle_bookmarks(&docs, &doc_id);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::SearchText {
                            doc_id,
                            query,
                            case_sensitive,
                            reply,
                        } => {
                            let res = handle_search(&docs, &doc_id, &query, case_sensitive);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::RotatePages {
                            doc_id,
                            pages,
                            degrees,
                            reply,
                        } => {
                            let res =
                                handle_rotate(&mut docs, &mut cache, &doc_id, &pages, degrees);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::DeletePages {
                            doc_id,
                            pages,
                            reply,
                        } => {
                            let res = handle_delete(&mut docs, &mut cache, &doc_id, &pages);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::InsertBlankPage {
                            doc_id,
                            at_index,
                            width_pt,
                            height_pt,
                            reply,
                        } => {
                            let res = handle_insert_blank(
                                &mut docs,
                                &mut cache,
                                &doc_id,
                                at_index,
                                width_pt,
                                height_pt,
                            );
                            let _ = reply.send(res);
                        }
                    WorkerCmd::ReorderPages {
                        doc_id,
                        from_index,
                        to_index,
                        reply,
                    } => {
                        let res = handle_reorder(
                            pdfium,
                            &mut docs,
                            &mut cache,
                            &doc_id,
                            from_index,
                            to_index,
                        );
                        let _ = reply.send(res);
                    }
                        WorkerCmd::ExtractPages {
                            doc_id,
                            pages,
                            output_path,
                            reply,
                        } => {
                            let res = handle_extract(pdfium, &docs, &doc_id, &pages, &output_path);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::MergeDocuments {
                            paths,
                            output_path,
                            reply,
                        } => {
                            let res = handle_merge(pdfium, &paths, &output_path);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::DuplicatePage {
                            source_doc_id,
                            source_index,
                            target_doc_id,
                            target_index,
                            reply,
                        } => {
                            let res = handle_duplicate_page(
                                pdfium,
                                &mut docs,
                                &mut cache,
                                &source_doc_id,
                                source_index,
                                &target_doc_id,
                                target_index,
                            );
                            let _ = reply.send(res);
                        }
                        WorkerCmd::AppendPdf {
                            doc_id,
                            paths,
                            at_index,
                            reply,
                        } => {
                            let res = handle_append_pdf(
                                pdfium,
                                &mut docs,
                                &mut cache,
                                &doc_id,
                                &paths,
                                at_index,
                            );
                            let _ = reply.send(res);
                        }
                        WorkerCmd::ExtractEditableParagraphs {
                            doc_id,
                            page_index,
                            reply,
                        } => {
                            let res = handle_extract_paragraphs(&docs, &doc_id, page_index);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::ApplyParagraphEdit {
                            doc_id,
                            page_index,
                            edit,
                            reply,
                        } => {
                            let res = handle_apply_paragraph_edit(
                                &mut docs,
                                &mut cache,
                                &doc_id,
                                page_index,
                                &edit,
                            );
                            let _ = reply.send(res);
                        }
                        WorkerCmd::ApplyRedactions {
                            doc_id,
                            page_index,
                            areas,
                            reply,
                        } => {
                            let res = handle_apply_redactions(
                                &mut docs,
                                &mut cache,
                                &doc_id,
                                page_index,
                                &areas,
                            );
                            let _ = reply.send(res);
                        }
                        WorkerCmd::RenderPageExcluding {
                            doc_id,
                            page_index,
                            width_px,
                            hidden_object_indices,
                            reply,
                        } => {
                            let res = docs
                                .get_mut(&doc_id)
                                .ok_or_else(|| PdfError::DocumentNotFound(doc_id.clone()))
                                .and_then(|open| {
                                    render_page_excluding_objects(
                                        &mut open.doc,
                                        page_index,
                                        width_px,
                                        &hidden_object_indices,
                                    )
                                });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::AddTextBox {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = handle_add_text_box(
                                &mut docs,
                                &mut cache,
                                &doc_id,
                                page_index,
                                &req,
                            );
                            let _ = reply.send(res);
                        }
                        WorkerCmd::MoveParagraph {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = handle_move_paragraph(
                                &mut docs,
                                &mut cache,
                                &doc_id,
                                page_index,
                                &req,
                            );
                            let _ = reply.send(res);
                        }
                        WorkerCmd::UndoDocument { doc_id, reply } => {
                            let res = handle_undo(pdfium, &mut docs, &mut cache, &doc_id);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::RedoDocument { doc_id, reply } => {
                            let res = handle_redo(pdfium, &mut docs, &mut cache, &doc_id);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::ListAnnotations {
                            doc_id,
                            page_index,
                            reply,
                        } => {
                            let res = handle_list_annotations(&docs, &doc_id, page_index);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::AddMarkupAnnotation {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                add_markup_annotation_on_doc(doc, page_index, &req)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::AddInkStroke {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                add_ink_stroke_on_doc(doc, page_index, &req)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::AddShape {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                add_shape_on_doc(doc, page_index, &req)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::AddStickyNote {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                add_sticky_note_on_doc(doc, page_index, &req)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::UpdateStickyNote {
                            doc_id,
                            page_index,
                            annot_index,
                            contents,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                update_sticky_note_on_doc(doc, page_index, annot_index, &contents)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::DeleteAnnotation {
                            doc_id,
                            page_index,
                            annot_index,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                delete_annotation_on_doc(doc, page_index, annot_index)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::InsertImage {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                insert_image_on_doc(doc, page_index, &req)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::InsertImageFile {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                insert_image_file_on_doc(doc, page_index, &req)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::ListPageImages {
                            doc_id,
                            page_index,
                            reply,
                        } => {
                            let res = handle_list_page_images(&docs, &doc_id, page_index);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::RenderImageBitmap {
                            doc_id,
                            page_index,
                            object_index,
                            reply,
                        } => {
                            let res = docs
                                .get(&doc_id)
                                .ok_or_else(|| PdfError::DocumentNotFound(doc_id.clone()))
                                .and_then(|open| {
                                    extract_image_rgba_frame(&open.doc, page_index, object_index)
                                });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::UpdateImageTransform {
                            doc_id,
                            page_index,
                            req,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                update_image_transform_on_doc(doc, page_index, &req)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::DeletePageObject {
                            doc_id,
                            page_index,
                            object_index,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                delete_page_object_on_doc(doc, page_index, object_index)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::SetImageZOrder {
                            doc_id,
                            page_index,
                            object_index,
                            to_front,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                set_image_z_order_on_doc(doc, page_index, object_index, to_front)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::RemoveImageWhiteBg {
                            doc_id,
                            page_index,
                            object_index,
                            reply,
                        } => {
                            let res = mutate_with_undo(&mut docs, &mut cache, &doc_id, |doc| {
                                remove_image_white_bg_on_doc(doc, page_index, object_index)
                            });
                            let _ = reply.send(res);
                        }
                        WorkerCmd::SyncRecoverySnapshot { doc_id, reply } => {
                            let res = handle_sync_recovery(&docs, &doc_id);
                            let _ = reply.send(res);
                        }
                        WorkerCmd::OpenRecoveryEntry { recovery_id, reply } => {
                            let res = handle_open_recovery(pdfium, &mut docs, &recovery_id);
                            let _ = reply.send(res);
                        }
                    }
                }
            })
            .expect("failed to spawn pdfium-worker thread");

        Self { tx }
    }

    async fn call<T>(&self, build: impl FnOnce(oneshot::Sender<Result<T, PdfError>>) -> WorkerCmd) -> Result<T, PdfError> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(build(tx))
            .map_err(|_| PdfError::Worker("El hilo de PDFium se detuvo".to_string()))?;
        rx.await
            .map_err(|_| PdfError::Worker("El hilo de PDFium no respondió".to_string()))?
    }

    pub async fn open_document(
        &self,
        path: String,
        password: Option<String>,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::OpenDocument {
            path,
            password,
            reply,
        })
        .await
    }

    pub async fn close_document(&self, doc_id: String) -> Result<(), PdfError> {
        self.call(|reply| WorkerCmd::CloseDocument { doc_id, reply })
            .await
    }

    pub async fn save_document(
        &self,
        doc_id: String,
        target_path: Option<String>,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::SaveDocument {
            doc_id,
            target_path,
            reply,
        })
        .await
    }

    pub async fn render_page(
        &self,
        doc_id: String,
        page_index: u32,
        width_px: u32,
        is_thumb: bool,
    ) -> Result<Vec<u8>, PdfError> {
        self.call(|reply| WorkerCmd::RenderPage {
            doc_id,
            page_index,
            width_px,
            is_thumb,
            reply,
        })
        .await
    }

    pub async fn get_page_text_layout(
        &self,
        doc_id: String,
        page_index: u32,
    ) -> Result<Vec<TextCharRect>, PdfError> {
        self.call(|reply| WorkerCmd::GetPageTextLayout {
            doc_id,
            page_index,
            reply,
        })
        .await
    }

    pub async fn get_bookmarks(&self, doc_id: String) -> Result<Vec<BookmarkNode>, PdfError> {
        self.call(|reply| WorkerCmd::GetBookmarks { doc_id, reply })
            .await
    }

    pub async fn search_text(
        &self,
        doc_id: String,
        query: String,
        case_sensitive: bool,
    ) -> Result<Vec<SearchMatch>, PdfError> {
        self.call(|reply| WorkerCmd::SearchText {
            doc_id,
            query,
            case_sensitive,
            reply,
        })
        .await
    }

    pub async fn rotate_pages(
        &self,
        doc_id: String,
        pages: Vec<u32>,
        degrees: i16,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::RotatePages {
            doc_id,
            pages,
            degrees,
            reply,
        })
        .await
    }

    pub async fn delete_pages(
        &self,
        doc_id: String,
        pages: Vec<u32>,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::DeletePages {
            doc_id,
            pages,
            reply,
        })
        .await
    }

    pub async fn insert_blank_page(
        &self,
        doc_id: String,
        at_index: u32,
        width_pt: f32,
        height_pt: f32,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::InsertBlankPage {
            doc_id,
            at_index,
            width_pt,
            height_pt,
            reply,
        })
        .await
    }

    pub async fn reorder_pages(
        &self,
        doc_id: String,
        from_index: u32,
        to_index: u32,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::ReorderPages {
            doc_id,
            from_index,
            to_index,
            reply,
        })
        .await
    }

    pub async fn extract_pages(
        &self,
        doc_id: String,
        pages: Vec<u32>,
        output_path: String,
    ) -> Result<(), PdfError> {
        self.call(|reply| WorkerCmd::ExtractPages {
            doc_id,
            pages,
            output_path,
            reply,
        })
        .await
    }

    pub async fn merge_documents(
        &self,
        paths: Vec<String>,
        output_path: String,
    ) -> Result<(), PdfError> {
        self.call(|reply| WorkerCmd::MergeDocuments {
            paths,
            output_path,
            reply,
        })
        .await
    }

    pub async fn duplicate_page(
        &self,
        source_doc_id: String,
        source_index: u32,
        target_doc_id: String,
        target_index: u32,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::DuplicatePage {
            source_doc_id,
            source_index,
            target_doc_id,
            target_index,
            reply,
        })
        .await
    }

    pub async fn append_pdf(
        &self,
        doc_id: String,
        paths: Vec<String>,
        at_index: Option<u32>,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::AppendPdf {
            doc_id,
            paths,
            at_index,
            reply,
        })
        .await
    }

    pub async fn extract_editable_paragraphs(
        &self,
        doc_id: String,
        page_index: u32,
    ) -> Result<Vec<EditableParagraph>, PdfError> {
        self.call(|reply| WorkerCmd::ExtractEditableParagraphs {
            doc_id,
            page_index,
            reply,
        })
        .await
    }

    pub async fn apply_paragraph_edit(
        &self,
        doc_id: String,
        page_index: u32,
        edit: ParagraphEditRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::ApplyParagraphEdit {
            doc_id,
            page_index,
            edit,
            reply,
        })
        .await
    }

    pub async fn apply_redactions(
        &self,
        doc_id: String,
        page_index: u32,
        areas: Vec<RectPt>,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::ApplyRedactions {
            doc_id,
            page_index,
            areas,
            reply,
        })
        .await
    }

    pub async fn render_page_excluding(
        &self,
        doc_id: String,
        page_index: u32,
        width_px: u32,
        hidden_object_indices: Vec<u32>,
    ) -> Result<Vec<u8>, PdfError> {
        self.call(|reply| WorkerCmd::RenderPageExcluding {
            doc_id,
            page_index,
            width_px,
            hidden_object_indices,
            reply,
        })
        .await
    }

    pub async fn add_text_box(
        &self,
        doc_id: String,
        page_index: u32,
        req: AddTextBoxRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::AddTextBox {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn move_paragraph(
        &self,
        doc_id: String,
        page_index: u32,
        req: MoveParagraphRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::MoveParagraph {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn undo_document(&self, doc_id: String) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::UndoDocument { doc_id, reply })
            .await
    }

    pub async fn redo_document(&self, doc_id: String) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::RedoDocument { doc_id, reply })
            .await
    }

    pub async fn list_annotations(
        &self,
        doc_id: String,
        page_index: u32,
    ) -> Result<Vec<AnnotationDto>, PdfError> {
        self.call(|reply| WorkerCmd::ListAnnotations {
            doc_id,
            page_index,
            reply,
        })
        .await
    }

    pub async fn add_markup_annotation(
        &self,
        doc_id: String,
        page_index: u32,
        req: MarkupAnnotationRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::AddMarkupAnnotation {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn add_ink_stroke(
        &self,
        doc_id: String,
        page_index: u32,
        req: InkStrokeRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::AddInkStroke {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn add_shape(
        &self,
        doc_id: String,
        page_index: u32,
        req: ShapeRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::AddShape {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn add_sticky_note(
        &self,
        doc_id: String,
        page_index: u32,
        req: StickyNoteRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::AddStickyNote {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn update_sticky_note(
        &self,
        doc_id: String,
        page_index: u32,
        annot_index: u32,
        contents: String,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::UpdateStickyNote {
            doc_id,
            page_index,
            annot_index,
            contents,
            reply,
        })
        .await
    }

    pub async fn delete_annotation(
        &self,
        doc_id: String,
        page_index: u32,
        annot_index: u32,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::DeleteAnnotation {
            doc_id,
            page_index,
            annot_index,
            reply,
        })
        .await
    }

    pub async fn insert_image(
        &self,
        doc_id: String,
        page_index: u32,
        req: InsertImageRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::InsertImage {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn insert_image_file(
        &self,
        doc_id: String,
        page_index: u32,
        req: InsertImageFileRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::InsertImageFile {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn list_page_images(
        &self,
        doc_id: String,
        page_index: u32,
    ) -> Result<Vec<PageImageDto>, PdfError> {
        self.call(|reply| WorkerCmd::ListPageImages {
            doc_id,
            page_index,
            reply,
        })
        .await
    }

    pub async fn render_image_bitmap(
        &self,
        doc_id: String,
        page_index: u32,
        object_index: u32,
    ) -> Result<Vec<u8>, PdfError> {
        self.call(|reply| WorkerCmd::RenderImageBitmap {
            doc_id,
            page_index,
            object_index,
            reply,
        })
        .await
    }

    pub async fn update_image_transform(
        &self,
        doc_id: String,
        page_index: u32,
        req: UpdateImageTransformRequest,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::UpdateImageTransform {
            doc_id,
            page_index,
            req,
            reply,
        })
        .await
    }

    pub async fn delete_page_object(
        &self,
        doc_id: String,
        page_index: u32,
        object_index: u32,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::DeletePageObject {
            doc_id,
            page_index,
            object_index,
            reply,
        })
        .await
    }

    pub async fn set_image_z_order(
        &self,
        doc_id: String,
        page_index: u32,
        object_index: u32,
        to_front: bool,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::SetImageZOrder {
            doc_id,
            page_index,
            object_index,
            to_front,
            reply,
        })
        .await
    }

    pub async fn remove_image_white_bg(
        &self,
        doc_id: String,
        page_index: u32,
        object_index: u32,
    ) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::RemoveImageWhiteBg {
            doc_id,
            page_index,
            object_index,
            reply,
        })
        .await
    }

    pub async fn sync_recovery_snapshot(&self, doc_id: String) -> Result<RecoveryEntry, PdfError> {
        self.call(|reply| WorkerCmd::SyncRecoverySnapshot { doc_id, reply })
            .await
    }

    pub async fn open_recovery_entry(&self, recovery_id: String) -> Result<DocumentInfo, PdfError> {
        self.call(|reply| WorkerCmd::OpenRecoveryEntry { recovery_id, reply })
            .await
    }
}

fn reply_init_error(cmd: WorkerCmd, msg: &str) {
    let err = PdfError::LibraryLoad(msg.to_string());
    match cmd {
        WorkerCmd::OpenDocument { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::CloseDocument { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::SaveDocument { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::RenderPage { reply, .. }
        | WorkerCmd::RenderPageExcluding { reply, .. }
        | WorkerCmd::RenderImageBitmap { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::GetPageTextLayout { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::GetBookmarks { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::SearchText { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::RotatePages { reply, .. }
        | WorkerCmd::DeletePages { reply, .. }
        | WorkerCmd::InsertBlankPage { reply, .. }
        | WorkerCmd::ReorderPages { reply, .. }
        | WorkerCmd::ApplyParagraphEdit { reply, .. }
        | WorkerCmd::ApplyRedactions { reply, .. }
        | WorkerCmd::AddTextBox { reply, .. }
        | WorkerCmd::MoveParagraph { reply, .. }
        | WorkerCmd::UndoDocument { reply, .. }
        | WorkerCmd::RedoDocument { reply, .. }
        | WorkerCmd::AddMarkupAnnotation { reply, .. }
        | WorkerCmd::AddInkStroke { reply, .. }
        | WorkerCmd::AddShape { reply, .. }
        | WorkerCmd::AddStickyNote { reply, .. }
        | WorkerCmd::UpdateStickyNote { reply, .. }
        | WorkerCmd::DeleteAnnotation { reply, .. }
        | WorkerCmd::InsertImage { reply, .. }
        | WorkerCmd::InsertImageFile { reply, .. }
        | WorkerCmd::UpdateImageTransform { reply, .. }
        | WorkerCmd::DeletePageObject { reply, .. }
        | WorkerCmd::SetImageZOrder { reply, .. }
        | WorkerCmd::RemoveImageWhiteBg { reply, .. }
        | WorkerCmd::DuplicatePage { reply, .. }
        | WorkerCmd::AppendPdf { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::ListAnnotations { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::ListPageImages { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::ExtractEditableParagraphs { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::ExtractPages { reply, .. } | WorkerCmd::MergeDocuments { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::SyncRecoverySnapshot { reply, .. } => {
            let _ = reply.send(Err(err));
        }
        WorkerCmd::OpenRecoveryEntry { reply, .. } => {
            let _ = reply.send(Err(err));
        }
    }
}

#[cfg(all(target_os = "windows", not(test)))]
static EMBEDDED_PDFIUM_DLL: &[u8] = include_bytes!("../../bin/pdfium.dll");

fn ensure_embedded_pdfium() -> Option<PathBuf> {
    #[cfg(all(target_os = "windows", not(test)))]
    {
        let base_dir = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let runtime_dir = base_dir.join("ScarletPDF").join("runtime");
        if std::fs::create_dir_all(&runtime_dir).is_err() {
            return None;
        }
        let dll_path = runtime_dir.join("pdfium.dll");
        let expected_len = EMBEDDED_PDFIUM_DLL.len() as u64;
        let needs_write = match std::fs::metadata(&dll_path) {
            Ok(meta) => meta.len() != expected_len,
            Err(_) => true,
        };
        if needs_write {
            let tmp_path = runtime_dir.join("pdfium.dll.tmp");
            if std::fs::write(&tmp_path, EMBEDDED_PDFIUM_DLL).is_ok() {
                if std::fs::rename(&tmp_path, &dll_path).is_err() {
                    let _ = std::fs::remove_file(&tmp_path);
                    let _ = std::fs::write(&dll_path, EMBEDDED_PDFIUM_DLL);
                }
            }
        }
        if dll_path.exists() {
            return Some(dll_path);
        }
    }
    None
}

fn init_pdfium() -> Result<Pdfium, PdfError> {
    let mut candidate_dirs: Vec<PathBuf> = Vec::new();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidate_dirs.push(dir.to_path_buf());
            candidate_dirs.push(dir.join("bin"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidate_dirs.push(cwd.clone());
        candidate_dirs.push(cwd.join("bin"));
        candidate_dirs.push(cwd.join("src-tauri").join("bin"));
    }

    for dir in candidate_dirs {
        let lib_path = Pdfium::pdfium_platform_library_name_at_path(&dir);
        if lib_path.exists() {
            if let Ok(bindings) = Pdfium::bind_to_library(&lib_path) {
                return Ok(Pdfium::new(bindings));
            }
        }
    }

    if let Some(embedded_path) = ensure_embedded_pdfium() {
        if let Ok(bindings) = Pdfium::bind_to_library(&embedded_path) {
            return Ok(Pdfium::new(bindings));
        }
    }

    Pdfium::bind_to_system_library()
        .map(Pdfium::new)
        .map_err(|e| PdfError::LibraryLoad(format!("{e:?}")))
}

fn build_doc_info(doc_id: &str, open: &OpenDoc) -> DocumentInfo {
    let pages_collection = open.doc.pages();
    let count = pages_collection.len() as u32;
    let mut pages = Vec::with_capacity(count as usize);

    for (idx, page) in pages_collection.iter().enumerate() {
        let rotation = match page.rotation() {
            Ok(PdfPageRenderRotation::Degrees90) => 90,
            Ok(PdfPageRenderRotation::Degrees180) => 180,
            Ok(PdfPageRenderRotation::Degrees270) => 270,
            _ => 0,
        };
        pages.push(PageDimension {
            index: idx as u32,
            width_pt: page.width().value,
            height_pt: page.height().value,
            rotation,
        });
    }

    let metadata = open.doc.metadata();
    let title = metadata
        .get(PdfDocumentMetadataTagType::Title)
        .map(|t| t.value().to_string())
        .filter(|s| !s.trim().is_empty());
    let author = metadata
        .get(PdfDocumentMetadataTagType::Author)
        .map(|t| t.value().to_string())
        .filter(|s| !s.trim().is_empty());

    let file_name = Path::new(&open.path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("documento.pdf")
        .to_string();

    DocumentInfo {
        doc_id: doc_id.to_string(),
        path: open.path.clone(),
        file_name,
        title,
        author,
        page_count: count,
        pages,
        revision: open.revision,
        can_undo: !open.undo_stack.is_empty(),
        can_redo: !open.redo_stack.is_empty(),
    }
}

fn bump_revision(open: &mut OpenDoc) {
    open.next_revision = open.next_revision.max(open.revision + 1);
    open.revision = open.next_revision;
    open.next_revision += 1;
}

fn push_undo_snapshot(open: &mut OpenDoc) {
    if let Ok(bytes) = open.doc.save_to_bytes() {
        open.undo_stack.push((open.revision, bytes));
        if open.undo_stack.len() > 25 {
            open.undo_stack.remove(0);
        }
        open.redo_stack.clear();
    }
}

fn handle_open(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    path: String,
    password: Option<String>,
) -> Result<DocumentInfo, PdfError> {
    let leaked_pw: Option<&'static str> =
        password.map(|p| Box::leak(p.into_boxed_str()) as &'static str);
    let doc = pdfium
        .load_pdf_from_file(&path, leaked_pw)
        .map_err(|e| PdfError::OpenFailed(format!("{e:?}")))?;

    let doc_id = Uuid::new_v4().to_string();
    let open = OpenDoc {
        path,
        password: leaked_pw,
        revision: 1,
        next_revision: 2,
        doc,
        undo_stack: Vec::new(),
        redo_stack: Vec::new(),
    };
    let info = build_doc_info(&doc_id, &open);
    docs.insert(doc_id, open);
    Ok(info)
}

fn handle_save(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    target_path: Option<String>,
) -> Result<DocumentInfo, PdfError> {
    let (old_path, final_dest, tmp_path, pass, next_rev, next_gen, undo_stack, redo_stack) = {
        let open = docs
            .get_mut(doc_id)
            .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
        let orig = open.path.clone();
        let dest = target_path.unwrap_or_else(|| orig.clone());
        let tmp = format!("{dest}.{}.tmp", Uuid::new_v4());
        open.doc
            .save_to_file(&tmp)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        let rev = open.next_revision.max(open.revision + 1);
        (
            orig,
            dest,
            tmp,
            open.password,
            rev,
            rev + 1,
            std::mem::take(&mut open.undo_stack),
            std::mem::take(&mut open.redo_stack),
        )
    };

    // Drop existing document handle before replacing file on Windows
    docs.remove(doc_id);
    if Path::new(&final_dest).exists() {
        std::fs::remove_file(&final_dest)?;
    }
    std::fs::rename(&tmp_path, &final_dest)?;

    let reopened = pdfium
        .load_pdf_from_file(&final_dest, pass)
        .map_err(|e| PdfError::OpenFailed(format!("{e:?}")))?;

    let _ = recovery::remove_by_original_path(&old_path);
    let _ = recovery::remove_by_original_path(&final_dest);

    let open = OpenDoc {
        path: final_dest,
        password: pass,
        revision: next_rev,
        next_revision: next_gen,
        doc: reopened,
        undo_stack,
        redo_stack,
    };
    let info = build_doc_info(doc_id, &open);
    docs.insert(doc_id.to_string(), open);
    cache.invalidate_doc(doc_id);
    Ok(info)
}

fn handle_sync_recovery(
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
) -> Result<RecoveryEntry, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    let bytes = open
        .doc
        .save_to_bytes()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    let file_name = Path::new(&open.path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("documento.pdf")
        .to_string();
    let page_count = open.doc.pages().len() as u32;
    recovery::upsert_snapshot(&open.path, &file_name, page_count, open.revision, &bytes)
}

fn handle_open_recovery(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    recovery_id: &str,
) -> Result<DocumentInfo, PdfError> {
    let entry = recovery::get_entry(recovery_id)?
        .ok_or_else(|| PdfError::OpenFailed("No se encontró el archivo en caché de recuperación".to_string()))?;
    let bytes = std::fs::read(&entry.recovery_path)?;
    let doc = pdfium
        .load_pdf_from_byte_vec(bytes, None)
        .map_err(|e| PdfError::OpenFailed(format!("{e:?}")))?;

    let doc_id = Uuid::new_v4().to_string();
    let rev = entry.revision.max(1);
    let open = OpenDoc {
        path: entry.original_path,
        password: None,
        revision: rev,
        next_revision: rev + 1,
        doc,
        undo_stack: Vec::new(),
        redo_stack: Vec::new(),
    };
    let info = build_doc_info(&doc_id, &open);
    docs.insert(doc_id, open);
    Ok(info)
}

fn handle_render(
    docs: &HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    page_index: u32,
    width_px: u32,
    is_thumb: bool,
) -> Result<Vec<u8>, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    let clamped_width = width_px.clamp(64, 4096);
    let cache_key = RenderCacheKey {
        doc_id: doc_id.to_string(),
        revision: open.revision,
        page_index,
        width_px: clamped_width,
        is_thumb,
    };

    if let Some(cached) = cache.get(&cache_key) {
        return Ok(cached);
    }

    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let page = open
        .doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let config = PdfRenderConfig::new()
        .set_target_width(clamped_width as i32)
        .render_form_data(true)
        .render_annotations(true);

    let bitmap = page
        .render_with_config(&config)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    let w = bitmap.width() as u32;
    let h = bitmap.height() as u32;
    let rgba = bitmap.as_rgba_bytes();

    let payload = if is_thumb {
        let img = RgbaImage::from_raw(w, h, rgba)
            .ok_or_else(|| PdfError::ImageEncode("Buffer RGBA inválido".to_string()))?;
        let mut png_bytes = Vec::new();
        img.write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .map_err(|e| PdfError::ImageEncode(e.to_string()))?;
        png_bytes
    } else {
        // Zero-compression raw RGBA frame: [u32 width_le, u32 height_le, ...rgba]
        let mut frame = Vec::with_capacity(8 + rgba.len());
        frame.extend_from_slice(&w.to_le_bytes());
        frame.extend_from_slice(&h.to_le_bytes());
        frame.extend_from_slice(&rgba);
        frame
    };

    cache.insert(cache_key, payload.clone());
    Ok(payload)
}

fn handle_text_layout(
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
    page_index: u32,
) -> Result<Vec<TextCharRect>, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let page = open
        .doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let pw = page.width().value.max(1.0);
    let ph = page.height().value.max(1.0);

    let text = page
        .text()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    let mut chars_out = Vec::new();
    for ch in text.chars().iter() {
        let Some(unicode) = ch.unicode_char() else {
            continue;
        };
        if let Ok(bounds) = ch.loose_bounds() {
            let left = (bounds.left().value / pw).clamp(0.0, 1.0);
            let right = (bounds.right().value / pw).clamp(0.0, 1.0);
            let top = (1.0 - (bounds.top().value / ph)).clamp(0.0, 1.0);
            let bottom = (1.0 - (bounds.bottom().value / ph)).clamp(0.0, 1.0);
            chars_out.push(TextCharRect {
                ch: unicode.to_string(),
                left,
                top,
                right,
                bottom,
            });
        }
    }

    Ok(chars_out)
}

fn handle_bookmarks(
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
) -> Result<Vec<BookmarkNode>, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    fn collect_sibling(bookmark: PdfBookmark<'_>) -> Vec<BookmarkNode> {
        let mut nodes = Vec::new();
        let mut current = Some(bookmark);
        while let Some(bm) = current {
            let title = bm.title().unwrap_or_else(|| "Sin título".to_string());
            let page_index = bm
                .destination()
                .and_then(|d| d.page_index().ok())
                .map(|i| i as u32);
            let children = bm
                .first_child()
                .map(collect_sibling)
                .unwrap_or_default();

            nodes.push(BookmarkNode {
                title,
                page_index,
                children,
            });
            current = bm.next_sibling();
        }
        nodes
    }

    let roots = open
        .doc
        .bookmarks()
        .root()
        .map(collect_sibling)
        .unwrap_or_default();
    Ok(roots)
}

fn handle_search(
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
    query: &str,
    case_sensitive: bool,
) -> Result<Vec<SearchMatch>, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }

    let mut options = PdfSearchOptions::new();
    if case_sensitive {
        options = options.match_case(true);
    }

    let mut matches = Vec::new();
    for (page_idx, page) in open.doc.pages().iter().enumerate() {
        let pw = page.width().value.max(1.0);
        let ph = page.height().value.max(1.0);
        let Ok(page_text) = page.text() else {
            continue;
        };
        let Ok(search) = page_text.search(q, &options) else {
            continue;
        };

        for segments in search.iter(PdfSearchDirection::SearchForward) {
            let mut rects = Vec::new();
            let mut snippet = String::new();
            for seg in segments.iter() {
                snippet.push_str(&seg.text());
                let b = seg.bounds();
                rects.push(NormalizedRect {
                    left: (b.left().value / pw).clamp(0.0, 1.0),
                    right: (b.right().value / pw).clamp(0.0, 1.0),
                    top: (1.0 - (b.top().value / ph)).clamp(0.0, 1.0),
                    bottom: (1.0 - (b.bottom().value / ph)).clamp(0.0, 1.0),
                });
            }
            if !rects.is_empty() {
                matches.push(SearchMatch {
                    page_index: page_idx as u32,
                    snippet,
                    rects,
                });
            }
        }
    }

    Ok(matches)
}

fn handle_rotate(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    pages: &[u32],
    degrees: i16,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    push_undo_snapshot(open);

    for &p in pages {
        let idx = u16::try_from(p).map_err(|_| PdfError::InvalidPage(p))?;
        let mut page = open
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(p))?;

        let cur = match page.rotation() {
            Ok(PdfPageRenderRotation::Degrees90) => 90,
            Ok(PdfPageRenderRotation::Degrees180) => 180,
            Ok(PdfPageRenderRotation::Degrees270) => 270,
            _ => 0,
        };
        let next = ((cur + degrees).rem_euclid(360)) as i16;
        let rot = match next {
            90 => PdfPageRenderRotation::Degrees90,
            180 => PdfPageRenderRotation::Degrees180,
            270 => PdfPageRenderRotation::Degrees270,
            _ => PdfPageRenderRotation::None,
        };
        page.set_rotation(rot);
    }

    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_delete(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    pages: &[u32],
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    push_undo_snapshot(open);

    let mut sorted = pages.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    sorted.reverse();

    for p in sorted {
        if open.doc.pages().len() <= 1 {
            return Err(PdfError::Pdfium(
                "No se puede eliminar la última página del documento".to_string(),
            ));
        }
        let idx = u16::try_from(p).map_err(|_| PdfError::InvalidPage(p))?;
        let page = open
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(p))?;
        page.delete()
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    }

    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_insert_blank(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    at_index: u32,
    width_pt: f32,
    height_pt: f32,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    push_undo_snapshot(open);

    let len = open.doc.pages().len();
    let idx = (at_index as u16).min(len);
    open.doc
        .pages_mut()
        .create_page_at_index(
            PdfPagePaperSize::Custom(PdfPoints::new(width_pt), PdfPoints::new(height_pt)),
            idx,
        )
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_reorder(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    from_index: u32,
    to_index: u32,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    let len = open.doc.pages().len() as u32;
    if from_index >= len || to_index >= len {
        return Err(PdfError::InvalidPage(from_index.max(to_index)));
    }
    if from_index != to_index {
        push_undo_snapshot(open);
        let mut temp_doc = pdfium
            .create_new_pdf()
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        temp_doc
            .pages_mut()
            .copy_page_from_document(&open.doc, from_index as u16, 0)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        let page = open
            .doc
            .pages()
            .get(from_index as u16)
            .map_err(|_| PdfError::InvalidPage(from_index))?;
        page.delete()
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        open.doc
            .pages_mut()
            .copy_page_from_document(&temp_doc, 0, to_index as u16)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

        bump_revision(open);
        let _ = cache;
    }

    Ok(build_doc_info(doc_id, open))
}

fn handle_extract(
    pdfium: &'static Pdfium,
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
    pages: &[u32],
    output_path: &str,
) -> Result<(), PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    let mut out_doc = pdfium
        .create_new_pdf()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    for &p in pages {
        let idx = u16::try_from(p).map_err(|_| PdfError::InvalidPage(p))?;
        let dest_idx = out_doc.pages().len();
        out_doc
            .pages_mut()
            .copy_page_from_document(&open.doc, idx, dest_idx)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    }

    out_doc
        .save_to_file(output_path)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

fn handle_merge(
    pdfium: &'static Pdfium,
    paths: &[String],
    output_path: &str,
) -> Result<(), PdfError> {
    let mut out_doc = pdfium
        .create_new_pdf()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    for path in paths {
        let src = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|e| PdfError::OpenFailed(format!("{path}: {e:?}")))?;
        out_doc
            .pages_mut()
            .append(&src)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    }

    out_doc
        .save_to_file(output_path)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

fn handle_duplicate_page(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    source_doc_id: &str,
    source_index: u32,
    target_doc_id: &str,
    target_index: u32,
) -> Result<DocumentInfo, PdfError> {
    let mut temp_doc = {
        let src_open = docs
            .get(source_doc_id)
            .ok_or_else(|| PdfError::DocumentNotFound(source_doc_id.to_string()))?;
        let src_len = src_open.doc.pages().len() as u32;
        if source_index >= src_len {
            return Err(PdfError::InvalidPage(source_index));
        }
        let mut tmp = pdfium
            .create_new_pdf()
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        tmp.pages_mut()
            .copy_page_from_document(&src_open.doc, source_index as u16, 0)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        tmp
    };

    let target_open = docs
        .get_mut(target_doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(target_doc_id.to_string()))?;
    push_undo_snapshot(target_open);

    let dest = (target_index as u16).min(target_open.doc.pages().len());
    target_open
        .doc
        .pages_mut()
        .copy_page_from_document(&mut temp_doc, 0, dest)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    bump_revision(target_open);
    let _ = cache;
    Ok(build_doc_info(target_doc_id, target_open))
}

fn handle_append_pdf(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    paths: &[String],
    at_index: Option<u32>,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    if paths.is_empty() {
        return Ok(build_doc_info(doc_id, open));
    }

    let mut loaded_docs = Vec::with_capacity(paths.len());
    for path in paths {
        let src = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|e| PdfError::OpenFailed(format!("{path}: {e:?}")))?;
        loaded_docs.push(src);
    }

    push_undo_snapshot(open);
    let mut insert_pos = at_index
        .map(|i| (i as u16).min(open.doc.pages().len()))
        .unwrap_or_else(|| open.doc.pages().len());

    for src in &loaded_docs {
        let count = src.pages().len();
        for p in 0..count {
            open.doc
                .pages_mut()
                .copy_page_from_document(src, p, insert_pos)
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            insert_pos += 1;
        }
    }

    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_extract_paragraphs(
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
    page_index: u32,
) -> Result<Vec<EditableParagraph>, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let page = open
        .doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    extract_paragraphs_from_page(&page)
}

fn handle_apply_paragraph_edit(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    page_index: u32,
    edit: &ParagraphEditRequest,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    push_undo_snapshot(open);
    apply_paragraph_edit_on_doc(&mut open.doc, page_index, edit)?;
    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_apply_redactions(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    page_index: u32,
    areas: &[RectPt],
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    push_undo_snapshot(open);
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    {
        let mut page = open
            .doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        apply_redactions_on_page(&mut page, areas)?;
    }

    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_add_text_box(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    page_index: u32,
    req: &AddTextBoxRequest,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    push_undo_snapshot(open);
    add_text_box_on_doc(&mut open.doc, page_index, req)?;
    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_move_paragraph(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    page_index: u32,
    req: &MoveParagraphRequest,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    push_undo_snapshot(open);
    move_paragraph_on_doc(&mut open.doc, page_index, req)?;
    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_undo(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    let (prev_rev, prev_bytes) = open
        .undo_stack
        .pop()
        .ok_or_else(|| PdfError::Pdfium("No hay cambios para deshacer".to_string()))?;

    if let Ok(curr_bytes) = open.doc.save_to_bytes() {
        open.redo_stack.push((open.revision, curr_bytes));
    }

    let restored = pdfium
        .load_pdf_from_byte_vec(prev_bytes, open.password)
        .map_err(|e| PdfError::OpenFailed(format!("{e:?}")))?;

    open.doc = restored;
    open.revision = prev_rev;
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_redo(
    pdfium: &'static Pdfium,
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    let (next_rev, next_bytes) = open
        .redo_stack
        .pop()
        .ok_or_else(|| PdfError::Pdfium("No hay cambios para rehacer".to_string()))?;

    if let Ok(curr_bytes) = open.doc.save_to_bytes() {
        open.undo_stack.push((open.revision, curr_bytes));
    }

    let restored = pdfium
        .load_pdf_from_byte_vec(next_bytes, open.password)
        .map_err(|e| PdfError::OpenFailed(format!("{e:?}")))?;

    open.doc = restored;
    open.revision = next_rev;
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn mutate_with_undo(
    docs: &mut HashMap<String, OpenDoc>,
    cache: &mut RenderCache,
    doc_id: &str,
    op: impl FnOnce(&mut PdfDocument<'static>) -> Result<(), PdfError>,
) -> Result<DocumentInfo, PdfError> {
    let open = docs
        .get_mut(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;

    let prev_bytes = open.doc.save_to_bytes().ok();
    op(&mut open.doc)?;
    if let Some(bytes) = prev_bytes {
        open.undo_stack.push((open.revision, bytes));
        if open.undo_stack.len() > 25 {
            open.undo_stack.remove(0);
        }
        open.redo_stack.clear();
    }
    bump_revision(open);
    let _ = cache;
    Ok(build_doc_info(doc_id, open))
}

fn handle_list_annotations(
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
    page_index: u32,
) -> Result<Vec<AnnotationDto>, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let page = open
        .doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    Ok(list_annotations_on_page(&page))
}

fn handle_list_page_images(
    docs: &HashMap<String, OpenDoc>,
    doc_id: &str,
    page_index: u32,
) -> Result<Vec<PageImageDto>, PdfError> {
    let open = docs
        .get(doc_id)
        .ok_or_else(|| PdfError::DocumentNotFound(doc_id.to_string()))?;
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let page = open
        .doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    Ok(list_page_images_on_page(&page))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf_engine::types::AddTextBoxRequest;

    #[test]
    fn duplicates_page_preserving_editable_text_and_appends_external_pdf() {
        crate::pdf_engine::run_with_test_pdfium(|pdfium| {
            let mut docs: HashMap<String, OpenDoc> = HashMap::new();
            let mut cache = RenderCache::new(4 * 1024 * 1024);

            let mut doc = pdfium.create_new_pdf().unwrap();
            doc.pages_mut()
                .create_page_at_start(PdfPagePaperSize::a4())
                .unwrap();

            add_text_box_on_doc(
                &mut doc,
                0,
                &AddTextBoxRequest {
                    text: "Hoja original editable".to_string(),
                    x_pt: 72.0,
                    y_top_pt: 740.0,
                    max_width_pt: 300.0,
                    font_size_pt: 14.0,
                    font_name: "Arial".to_string(),
                    is_bold: true,
                    is_italic: false,
                    color_hex: "#111827".to_string(),
                    align: Some("left".to_string()),
                    line_height_pt: None,
                    single_line_no_wrap: true,
                },
            )
            .unwrap();

            docs.insert(
                "doc1".to_string(),
                OpenDoc {
                    path: "doc1.pdf".to_string(),
                    password: None,
                    revision: 1,
                    next_revision: 2,
                    doc,
                    undo_stack: Vec::new(),
                    redo_stack: Vec::new(),
                },
            );

            // 1. Duplicate page 0 -> page 1
            let info = handle_duplicate_page(pdfium, &mut docs, &mut cache, "doc1", 0, "doc1", 1)
                .unwrap();
            assert_eq!(info.page_count, 2);
            assert!(info.can_undo);

            let copied_paras = handle_extract_paragraphs(&docs, "doc1", 1).unwrap();
            assert!(
                copied_paras.iter().any(|p| p.text.contains("Hoja original editable")),
                "La página copiada debe conservar texto editable"
            );

            // 2. Append external PDF into current open doc
            let tmp_path = std::env::temp_dir().join(format!("append_test_{}.pdf", Uuid::new_v4()));
            {
                let mut ext = pdfium.create_new_pdf().unwrap();
                ext.pages_mut()
                    .create_page_at_start(PdfPagePaperSize::a4())
                    .unwrap();
                add_text_box_on_doc(
                    &mut ext,
                    0,
                    &AddTextBoxRequest {
                        text: "Contenido PDF externo".to_string(),
                        x_pt: 72.0,
                        y_top_pt: 700.0,
                        max_width_pt: 280.0,
                        font_size_pt: 12.0,
                        font_name: "Arial".to_string(),
                        is_bold: false,
                        is_italic: false,
                        color_hex: "#000000".to_string(),
                        align: Some("left".to_string()),
                        line_height_pt: None,
                        single_line_no_wrap: true,
                    },
                )
                .unwrap();
                ext.save_to_file(&tmp_path).unwrap();
            }

            let appended = handle_append_pdf(
                pdfium,
                &mut docs,
                &mut cache,
                "doc1",
                &[tmp_path.to_string_lossy().to_string()],
                None,
            )
            .unwrap();
            let _ = std::fs::remove_file(&tmp_path);

            assert_eq!(appended.page_count, 3);
            let ext_paras = handle_extract_paragraphs(&docs, "doc1", 2).unwrap();
            assert!(
                ext_paras.iter().any(|p| p.text.contains("Contenido PDF externo")),
                "El PDF integrado debe ser editable en el documento actual"
            );

            // 3. Undo restores page count back to 2
            let undone = handle_undo(pdfium, &mut docs, &mut cache, "doc1").unwrap();
            assert_eq!(undone.page_count, 2);
        });
    }
}
