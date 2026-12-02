mod commands;
mod pdf_engine;

use pdf_engine::PdfEngineHandle;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let engine = PdfEngineHandle::spawn();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(engine)
        .invoke_handler(tauri::generate_handler![
            commands::document::open_document,
            commands::document::close_document,
            commands::document::save_document,
            commands::document::get_bookmarks,
            commands::document::search_text,
            commands::document::undo_document,
            commands::document::redo_document,
            commands::render::render_page,
            commands::render::render_page_excluding,
            commands::render::render_thumbnail,
            commands::render::get_page_text_layout,
            commands::pages::rotate_pages,
            commands::pages::delete_pages,
            commands::pages::insert_blank_page,
            commands::pages::reorder_pages,
            commands::pages::extract_pages,
            commands::pages::merge_documents,
            commands::pages::duplicate_page,
            commands::pages::append_pdf,
            commands::content::extract_editable_paragraphs,
            commands::content::apply_paragraph_edit,
            commands::content::add_text_box,
            commands::content::move_paragraph,
            commands::content::apply_redactions,
            commands::annotations::list_annotations,
            commands::annotations::add_markup_annotation,
            commands::annotations::add_ink_stroke,
            commands::annotations::add_shape,
            commands::annotations::add_sticky_note,
            commands::annotations::update_sticky_note,
            commands::annotations::delete_annotation,
            commands::annotations::insert_image,
            commands::annotations::insert_image_file,
            commands::annotations::list_page_images,
            commands::annotations::render_page_image_bitmap,
            commands::annotations::update_image_transform,
            commands::annotations::delete_page_object,
            commands::annotations::set_image_z_order,
            commands::annotations::remove_image_white_bg,
            commands::annotations::read_image_data_url,
            commands::recovery::sync_recovery_snapshot,
            commands::recovery::list_recovery_entries,
            commands::recovery::open_recovery_entry,
            commands::recovery::discard_recovery_entry,
            commands::recovery::discard_recovery_by_path,
            commands::recovery::clear_all_recovery_entries,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Scarlet PDF");
}
