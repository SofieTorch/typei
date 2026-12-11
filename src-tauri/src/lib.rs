pub mod assets;
pub mod citation_styles;
pub mod citations;
mod commands;
pub mod completions;
pub mod data;
pub mod external;
pub mod files;
pub mod folders;
pub mod layout;
pub mod link_files;
pub mod links;
pub mod maths;
mod menu;
pub mod notes;
pub mod page_settings;
pub mod pages;
pub mod pdf_pages;
pub mod pictures;
mod platform;
pub mod problems;
pub mod properties;
pub mod renaming;
pub mod search;
pub mod slash;
pub mod tables;
mod typst_world;
pub mod vscode;
pub mod watch;
pub mod wikilinks;
pub mod workspace;
pub mod zotero;

use commands::{CurrentWorkspace, OpenPages, OpenPdfs, WorkspaceWatcher, ZoteroWatcher};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(WorkspaceWatcher::default())
        .manage(ZoteroWatcher::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(CurrentWorkspace::default())
        .manage(OpenPages::default())
        .manage(OpenPdfs::default())
        .setup(|app| {
            // The app used to be Marginalia, its settings kept under another identifier: carried over.
            if let Ok(config_dir) = app.path().app_config_dir() {
                if let Some(support) = config_dir.parent() {
                    commands::settings(app.handle()).carry_over_from(&support.join("marginalia.sofiatoro.com/settings.json"));
                }
            }
            // Finding the computer's fonts takes a moment: do it now, before the first drawing. Then a
            // small note is drawn, so the first preview doesn't also wait for Typst's first drawing
            // (reading the default fonts, and what it keeps for later drawings).
            std::thread::spawn(|| {
                page_settings::font_families();
                if let Ok(pages) = pages::render_pages("= Heading\n\nSome *text*, `code` and $x^2$.") {
                    let _ = pages.pictures();
                }
            });
            let menu = menu::build(app.handle())?;
            // On Linux the app draws its own menu bar, with the window's buttons (see MenuBar.tsx):
            // the native one is still made, for what its items show (menu_state), but not shown.
            #[cfg(not(target_os = "linux"))]
            app.set_menu(menu)?;
            #[cfg(target_os = "linux")]
            {
                drop(menu);
                if let Some(window) = app.get_webview_window("main") {
                    platform::take_pinches(&window)?;
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| menu::handle_event(app, event.id().as_ref()))
        // Going full screen or back: the window's buttons are the system's there, the app's again after.
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let (tauri::WindowEvent::Resized(_), Some(webview)) = (event, window.app_handle().get_webview_window(window.label())) {
                platform::window_buttons::refresh(&webview);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            // Workspace, files, folders, layout, settings, window, external
            commands::workspace::get_last_workspace,
            commands::workspace::open_workspace,
            commands::workspace::close_workspace,
            commands::workspace::get_recent_workspaces,
            commands::workspace::list_files,
            commands::workspace::get_explorer_layout,
            commands::workspace::save_explorer_layout,
            commands::workspace::create_folder,
            commands::workspace::rename_folder,
            commands::workspace::files_in_folder,
            commands::workspace::delete_folder,
            commands::workspace::move_into,
            commands::workspace::copy_into,
            commands::workspace::get_open_folders,
            commands::workspace::save_open_folders,
            commands::workspace::get_open_in_library,
            commands::workspace::save_open_in_library,
            commands::workspace::uses_wikilinks,
            commands::workspace::get_show_pages,
            commands::workspace::save_show_pages,
            commands::workspace::save_asset,
            commands::workspace::import_asset,
            commands::workspace::read_workspace_file,
            commands::workspace::open_url,
            commands::workspace::close_window,
            commands::workspace::menu_state,
            commands::workspace::menu_action,
            commands::workspace::read_clipboard_text,
            commands::workspace::open_file,
            commands::workspace::open_link,
            commands::workspace::create_link,
            commands::workspace::get_editor_settings,
            commands::workspace::save_editor_settings,
            commands::workspace::get_sidebar_sizes,
            commands::workspace::save_sidebar_sizes,
            commands::workspace::show_window_buttons,
            commands::workspace::get_hidden_in_library,
            commands::workspace::save_hidden_in_library,
            commands::workspace::vscode_installed,
            commands::workspace::open_in_vscode,
            // Notes, links, search, properties, tables, slash, renaming
            commands::notes::create_note,
            commands::notes::create_note_at,
            commands::notes::create_board,
            commands::notes::notes_linking_to,
            commands::notes::rename_note,
            commands::notes::read_note,
            commands::notes::read_text_file,
            commands::notes::save_note,
            commands::notes::remove_empty_note,
            commands::notes::restore_empty_note,
            commands::notes::delete_file,
            commands::notes::search_notes,
            commands::notes::note_links,
            commands::notes::zotero_papers_with_annotations,
            commands::notes::parse_properties,
            commands::notes::write_properties,
            commands::notes::suggest_properties,
            commands::notes::name_at,
            commands::notes::rename_name,
            commands::notes::slash_commands,
            commands::notes::table_info,
            commands::notes::edit_table,
            commands::notes::read_table,
            // Typst rendering, pages, IDE, data, citation styles
            commands::typst::render_maths,
            commands::typst::render_block,
            commands::typst::render_pages,
            commands::typst::page_picture,
            commands::typst::page_piece,
            commands::typst::page_position,
            commands::typst::page_places,
            commands::typst::export_pdf,
            commands::typst::read_page_settings,
            commands::typst::change_page_setting,
            commands::typst::list_fonts,
            commands::typst::complete_typst,
            commands::typst::check_note,
            commands::typst::read_data,
            commands::typst::read_table_data,
            commands::typst::shown_citations,
            commands::typst::read_citation_style,
            commands::typst::change_citation_style,
            commands::typst::citation_styles,
            // PDF rendering
            commands::pdf::open_pdf_pages,
            commands::pdf::pdf_page_picture,
            commands::pdf::close_pdf_pages,
            // Zotero
            commands::zotero::zotero_folder,
            commands::zotero::choose_zotero_folder,
            commands::zotero::zotero_library,
            commands::zotero::read_zotero_pdf,
            commands::zotero::cite_paper,
            commands::zotero::update_references,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
