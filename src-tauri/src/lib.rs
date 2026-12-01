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
            commands::content::extract_editable_paragraphs,
            commands::content::apply_paragraph_edit,
            commands::content::apply_redactions,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Editor PDF Ligero");
}
