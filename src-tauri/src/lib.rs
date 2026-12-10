pub mod assets;
pub mod citation_styles;
pub mod citations;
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
pub mod problems;
pub mod properties;
pub mod renaming;
pub mod search;
pub mod slash;
pub mod tables;
pub mod vscode;
mod typst_world;
pub mod watch;
pub mod wikilinks;
pub mod workspace;
pub mod zotero;

use files::FileEntry;
use layout::{ExplorerLayout, ExplorerMode};
use notes::{NoteError, NoteFormat, RenameError};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use workspace::{Settings, Workspace, WorkspaceError};

/// The open note drawn as pages, kept so clicks on its pages can be traced back to its text.
/// The note last drawn as pages, and which drawing it is (a page's picture is of that drawing).
#[derive(Default)]
struct OpenPages(Mutex<Option<(u64, std::sync::Arc<pages::Pages>)>>);

impl OpenPages {
    /// The pages of `drawing`, if it's still the last one drawn (held apart, so pictures of them
    /// are drawn without holding the others up: several at once).
    fn of(&self, drawing: u64) -> Result<std::sync::Arc<pages::Pages>, String> {
        match self.0.lock().unwrap().as_ref() {
            None => Err("No note is drawn.".into()),
            Some((last, _)) if *last != drawing => Err("The note was drawn again.".into()),
            Some((_, pages)) => Ok(pages.clone()),
        }
    }
}

/// The PDFs open in the reader, to draw their pages (by a number each, given when it's opened).
#[derive(Default)]
struct OpenPdfs(Mutex<(u64, std::collections::HashMap<u64, std::sync::Arc<pdf_pages::PdfPages>>)>);

/// Opens a PDF (its bytes, sent as they are) to draw its pages: its number, to ask for them by.
/// An error if it can't be drawn here (one with a password): the reader then draws it itself.
#[tauri::command]
async fn open_pdf_pages(pdfs: State<'_, OpenPdfs>, request: tauri::ipc::Request<'_>) -> Result<u64, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("No PDF was sent.".into()) };
    let bytes = bytes.clone();
    let pdf = tauri::async_runtime::spawn_blocking(move || pdf_pages::PdfPages::open(bytes)).await.map_err(|e| e.to_string())??;
    let mut open = pdfs.0.lock().unwrap();
    open.0 += 1;
    let number = open.0;
    open.1.insert(number, std::sync::Arc::new(pdf));
    Ok(number)
}

/// Page `page` (from 1) of an open PDF, as a PNG picture with `scale` pixels per point (drawn off
/// the window's thread, several at once).
#[tauri::command]
async fn pdf_page_picture(pdfs: State<'_, OpenPdfs>, pdf: u64, page: usize, scale: f64) -> Result<tauri::ipc::Response, String> {
    let pages = pdfs.0.lock().unwrap().1.get(&pdf).cloned().ok_or("That PDF isn't open.")?;
    let png = tauri::async_runtime::spawn_blocking(move || pages.picture(page, scale as f32))
        .await
        .map_err(|e| e.to_string())?
        .ok_or("That page can't be drawn.")?;
    Ok(tauri::ipc::Response::new(png))
}

/// Lets go of an open PDF (closed in the reader).
#[tauri::command]
fn close_pdf_pages(pdfs: State<'_, OpenPdfs>, pdf: u64) {
    pdfs.0.lock().unwrap().1.remove(&pdf);
}

/// A note drawn as pages: which drawing it is (to ask for its pages' pictures), and their sizes.
#[derive(serde::Serialize)]
struct DrawnPages {
    drawing: u64,
    pages: Vec<pages::PageSize>,
}

/// The folder of the workspace that's open right now, if any.
#[derive(Default)]
struct CurrentWorkspace(Mutex<Option<PathBuf>>);

impl CurrentWorkspace {
    fn set(&self, path: Option<PathBuf>) {
        *self.0.lock().unwrap() = path;
    }

    fn path(&self) -> Result<PathBuf, String> {
        self.0.lock().unwrap().clone().ok_or_else(|| "No workspace is open.".into())
    }
}

fn settings(app: &AppHandle) -> Settings {
    let config_dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    Settings::at(config_dir.join("settings.json"))
}

/// Watches the open workspace's folder, telling the window ("files-changed") when files come and go.
#[derive(Default)]
struct WorkspaceWatcher(Mutex<Option<Box<dyn std::any::Any + Send>>>);

fn mark_open(app: &AppHandle, current: &CurrentWorkspace, workspace: Option<&Workspace>) {
    current.set(workspace.map(|w| w.path.clone()));
    menu::set_workspace_open(app, workspace.is_some());
    // Watch the new workspace (the old one's watcher stops when dropped).
    let watcher = workspace.and_then(|w| {
        let app = app.clone();
        watch::watch_workspace(&w.path, move || {
            use tauri::Emitter;
            let _ = app.emit("files-changed", ());
        })
        .ok()
        .map(|watcher| Box::new(watcher) as Box<dyn std::any::Any + Send>)
    });
    if let Some(state) = app.try_state::<WorkspaceWatcher>() {
        *state.0.lock().unwrap() = watcher;
    }
}

#[tauri::command]
fn get_last_workspace(app: AppHandle, current: State<CurrentWorkspace>) -> Option<Workspace> {
    let workspace = workspace::restore_last_workspace(&settings(&app));
    mark_open(&app, &current, workspace.as_ref());
    workspace
}

#[tauri::command]
fn open_workspace(
    app: AppHandle,
    current: State<CurrentWorkspace>,
    path: String,
) -> Result<Workspace, WorkspaceError> {
    let workspace = workspace::open_and_remember(Path::new(&path), &settings(&app))?;
    mark_open(&app, &current, Some(&workspace));
    Ok(workspace)
}

#[tauri::command]
fn close_workspace(app: AppHandle, current: State<CurrentWorkspace>) -> Result<(), WorkspaceError> {
    workspace::close_workspace(&settings(&app))?;
    mark_open(&app, &current, None);
    Ok(())
}

#[tauri::command]
fn get_recent_workspaces(app: AppHandle) -> Vec<Workspace> {
    workspace::recent_workspaces(&settings(&app))
}

#[tauri::command]
fn list_files(current: State<CurrentWorkspace>) -> Result<Vec<FileEntry>, String> {
    files::list_files(&current.path()?).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_explorer_layout(
    app: AppHandle,
    current: State<CurrentWorkspace>,
) -> Result<ExplorerLayout, String> {
    let layout = layout::load_explorer_layout(&current.path()?);
    menu::set_explorer_pinned(&app, layout.mode == ExplorerMode::Pinned);
    Ok(layout)
}

#[tauri::command]
fn save_explorer_layout(
    app: AppHandle,
    current: State<CurrentWorkspace>,
    layout: ExplorerLayout,
) -> Result<(), String> {
    layout::save_explorer_layout(&current.path()?, &layout).map_err(|e| e.to_string())?;
    menu::set_explorer_pinned(&app, layout.mode == ExplorerMode::Pinned);
    Ok(())
}

/// Creates an empty note at the top of the workspace (Typst unless another format is asked for)
/// and returns its path relative to the workspace.
#[tauri::command]
fn create_note(current: State<CurrentWorkspace>, format: Option<NoteFormat>, folder: Option<String>) -> Result<String, String> {
    notes::create_note_in(&current.path()?, format.unwrap_or_default(), folder.as_deref().unwrap_or("")).map_err(|e| e.to_string())
}

/// Creates an empty "New folder" in a folder ("" for the top); returns its path.
#[tauri::command]
fn create_folder(current: State<CurrentWorkspace>, parent: String) -> Result<String, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::create_folder(&workspace, &parent)
}

/// Gives a folder a new name; returns its new path.
#[tauri::command]
fn rename_folder(current: State<CurrentWorkspace>, path: String, new_name: String) -> Result<String, String> {
    folders::rename_folder(&current.path()?, &path, &new_name).map_err(|e| folders::folder_rename_message(&e))
}

/// How many files are in a folder (in all its folders).
#[tauri::command]
fn files_in_folder(current: State<CurrentWorkspace>, path: String) -> Result<usize, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::files_in(&workspace, &path)
}

/// Deletes a folder and what's in it by sending it to the system's Trash.
#[tauri::command]
fn delete_folder(current: State<CurrentWorkspace>, path: String) -> Result<(), folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::delete_folder_with(&workspace, &path, |folder| trash::delete(folder).map_err(|e| std::io::Error::other(e.to_string())))
}

/// Moves a file or folder into a folder; returns its new path.
#[tauri::command]
fn move_into(current: State<CurrentWorkspace>, path: String, folder: String) -> Result<String, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::move_into(&workspace, &path, &folder)
}

/// Copies a file or folder into a folder; returns the copy's path.
#[tauri::command]
fn copy_into(current: State<CurrentWorkspace>, path: String, folder: String) -> Result<String, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::copy_into(&workspace, &path, &folder)
}

/// The notes that link to a file (like a PDF, for its annotations).
#[tauri::command]
fn notes_linking_to(current: State<CurrentWorkspace>, path: String) -> Result<Vec<String>, String> {
    Ok(links::notes_linking_to(&current.path()?, &path))
}

/// Whether [[ writes Obsidian's wikilinks here (in a vault), or Markdown links.
#[tauri::command]
fn uses_wikilinks(current: State<CurrentWorkspace>) -> Result<bool, String> {
    Ok(wikilinks::uses_wikilinks(&current.path()?))
}

/// Creates an empty board (whiteboard) and returns its path relative to the workspace.
#[tauri::command]
fn create_board(current: State<CurrentWorkspace>) -> Result<String, String> {
    notes::create_board(&current.path()?).map_err(|e| e.to_string())
}

/// Creates an empty note at a path (for a link to a note that doesn't exist yet) and returns it.
#[tauri::command]
fn create_note_at(current: State<CurrentWorkspace>, path: String) -> Result<String, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::create_note_at(&workspace, &path)
}

/// Gives a note a new name (without extension), keeping its format and folder.
/// Returns its new path relative to the workspace.
#[tauri::command]
fn rename_note(
    current: State<CurrentWorkspace>,
    path: String,
    new_name: String,
) -> Result<String, RenameError> {
    let workspace = current.path().map_err(RenameError::Io)?;
    notes::rename_note(&workspace, &path, &new_name)
}

/// What's written in a note (path relative to the workspace).
#[tauri::command]
fn read_note(current: State<CurrentWorkspace>, path: String) -> Result<String, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::read_note(&workspace, &path)
}

/// What's written in any file of the workspace, or None if it isn't text.
#[tauri::command]
fn read_text_file(current: State<CurrentWorkspace>, path: String) -> Result<Option<String>, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::read_text_file(&workspace, &path)
}

/// Replaces what's written in a note.
#[tauri::command]
fn save_note(
    current: State<CurrentWorkspace>,
    path: String,
    contents: String,
) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::save_note(&workspace, &path, &contents)
}

/// Draws a piece of maths (with its dollars) as an SVG picture, using the Typst compiler.
/// Async, so drawing never blocks the window.
#[tauri::command]
async fn render_maths(maths: String) -> Result<String, String> {
    maths::render_maths(&maths)
}

/// Undoes creating a note: removes it, but only while it's still empty.
#[tauri::command]
fn remove_empty_note(current: State<CurrentWorkspace>, path: String) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::remove_empty_note(&workspace, &path)
}

/// Deletes a file (path relative to the workspace) by sending it to the system's Trash.
#[tauri::command]
fn delete_file(current: State<CurrentWorkspace>, path: String) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::delete_file_with(&workspace, &path, |file| {
        trash::delete(file).map_err(|e| std::io::Error::other(e.to_string()))
    })
}

/// The lines of the workspace's notes with some text in them. Async, so it never blocks the window.
#[tauri::command]
async fn search_notes(current: State<'_, CurrentWorkspace>, query: String) -> Result<Vec<search::TextMatch>, String> {
    Ok(search::search_notes(&current.path()?, &query))
}

/// The links between the workspace's notes, for the graph view.
#[tauri::command]
async fn note_links(current: State<'_, CurrentWorkspace>) -> Result<Vec<links::NoteLink>, String> {
    Ok(links::note_links(&current.path()?))
}

#[tauri::command]
async fn zotero_papers_with_annotations(current: State<'_, CurrentWorkspace>) -> Result<Vec<String>, String> {
    Ok(links::zotero_papers_with_annotations(&current.path()?))
}

/// Saves a pasted (or dropped) image in the workspace's `assets` folder; returns its path there.
/// The image comes as the request's raw body, its name in the "name" header.
#[tauri::command]
fn save_asset(current: State<CurrentWorkspace>, request: tauri::ipc::Request) -> Result<String, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(NoteError::Io("No image was sent.".into()));
    };
    let name = request.headers().get("name").and_then(|v| v.to_str().ok()).unwrap_or("image.png");
    assets::save_asset(&workspace, &percent_decode(name), bytes)
}

/// An image chosen on the computer (a full path), for a note: its path in the workspace, copied
/// into `assets` if it's from elsewhere.
#[tauri::command]
fn import_asset(current: State<CurrentWorkspace>, path: String) -> Result<String, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    assets::import_asset(&workspace, std::path::Path::new(&path))
}

/// Header values are plain ASCII: names are sent percent-encoded.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match (bytes[i], text.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Where Zotero's data is: the folder chosen in the settings, or else the one found.
fn zotero_data(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    Ok(zotero::zotero_data(&home, workspace::chosen_zotero_folder(&settings(app)).as_deref()))
}

/// The Zotero data folder in use, for the settings.
#[tauri::command]
fn zotero_folder(app: AppHandle) -> Result<zotero::ZoteroFolder, String> {
    let chosen = workspace::chosen_zotero_folder(&settings(&app));
    Ok(zotero::ZoteroFolder { chosen: chosen.is_some(), path: chosen.or(zotero_data(&app)?) })
}

/// Chooses Zotero's data folder (if it has a library), or (none) goes back to finding it; the
/// library is then read again from there ("zotero-changed").
#[tauri::command]
fn choose_zotero_folder(app: AppHandle, path: Option<PathBuf>) -> Result<(), String> {
    if let Some(folder) = &path {
        zotero::check_zotero_folder(folder)?;
    }
    workspace::choose_zotero_folder(&settings(&app), path.as_deref()).map_err(|e| e.to_string())?;
    use tauri::Emitter;
    let _ = app.emit("zotero-changed", ());
    Ok(())
}

/// Watches the Zotero library once it's been read, telling the window ("zotero-changed") when it
/// changes, so it's always the same as in Zotero.
#[derive(Default)]
struct ZoteroWatcher(Mutex<Option<(PathBuf, Box<dyn std::any::Any + Send>)>>);

/// The user's Zotero library (read from a copy of its database), or none if Zotero isn't on this
/// computer. From then on, changes to it are told ("zotero-changed"). Async: reading it never
/// blocks the window.
#[tauri::command]
async fn zotero_library(app: AppHandle, watcher: State<'_, ZoteroWatcher>) -> Result<Option<zotero::ZoteroLibrary>, String> {
    let Some(data) = zotero_data(&app)? else { return Ok(None) };
    {
        let mut watching = watcher.0.lock().unwrap();
        if watching.as_ref().is_none_or(|(folder, _)| *folder != data) {
            let app = app.clone();
            let watcher = zotero::watch_library(&data, move || {
                use tauri::Emitter;
                let _ = app.emit("zotero-changed", ());
            });
            *watching = Some((data.clone(), Box::new(watcher)));
        }
    }
    zotero::read_library(&data).map(Some)
}

/// A Zotero paper's PDF (the paper's id, as in the library), as raw bytes for the PDF reader.
#[tauri::command]
async fn read_zotero_pdf(app: AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    let data = zotero_data(&app)?.ok_or("Zotero wasn't found.")?;
    Ok(tauri::ipc::Response::new(zotero::read_pdf(&data, &id)?))
}

/// Cites a Zotero paper (its id) in the workspace: its key (`@key` in a note), the paper added to
/// the workspace's `references.bib` if it isn't there yet (see citations.rs).
#[tauri::command]
async fn cite_paper(app: AppHandle, current: State<'_, CurrentWorkspace>, id: String) -> Result<String, String> {
    let workspace = current.path()?;
    let data = zotero_data(&app)?.ok_or("Zotero wasn't found.")?;
    tauri::async_runtime::spawn_blocking(move || citations::cite(&workspace, &data, &id)).await.map_err(|e| e.to_string())?
}

/// Brings the papers in the workspace's `references.bib` up to date from Zotero (after it changed).
#[tauri::command]
async fn update_references(app: AppHandle, current: State<'_, CurrentWorkspace>) -> Result<(), String> {
    let workspace = current.path()?;
    let Some(data) = zotero_data(&app)? else { return Ok(()) };
    tauri::async_runtime::spawn_blocking(move || citations::update_references(&workspace, &data)).await.map_err(|e| e.to_string())?
}

/// The note's citations as its PDF shows them (like "[1]"), for the editor to show in their place.
#[tauri::command]
async fn shown_citations(current: State<'_, CurrentWorkspace>, note: String) -> Result<Vec<citation_styles::ShownCitation>, String> {
    let workspace = current.path()?;
    tauri::async_runtime::spawn_blocking(move || citation_styles::shown_citations(&workspace, &note)).await.map_err(|e| e.to_string())
}

/// The style of a note's citations (its bibliography's), for the page settings.
#[tauri::command]
async fn read_citation_style(note: String) -> citation_styles::CitationStyle {
    citation_styles::read_citation_style(&note)
}

/// The note with its citations' style changed; `None` goes back to Typst's default (IEEE).
#[tauri::command]
async fn change_citation_style(note: String, style: Option<String>) -> Result<String, String> {
    citation_styles::change_citation_style(&note, style)
}

/// The citation styles the page settings offer besides IEEE: (Typst's name, what it's called).
#[tauri::command]
fn citation_styles() -> Vec<(&'static str, &'static str)> {
    citation_styles::CITATION_STYLES.to_vec()
}

/// A file in the workspace, as raw bytes (for images in the editor and the PDF reader).
#[tauri::command]
async fn read_workspace_file(current: State<'_, CurrentWorkspace>, path: String) -> Result<tauri::ipc::Response, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    Ok(tauri::ipc::Response::new(assets::read_workspace_file(&workspace, &path)?))
}

/// Opens a website (or email address) from a link, in the browser (or mail app).
#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = external::checked_url(&url)?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Closes the app's window (⌘W with no tab open): the app quits.
#[tauri::command]
fn close_window(app: AppHandle) {
    menu::close_window(&app);
}

/// The clipboard's text, for Edit › Paste in the menu the app draws itself (on Linux, where the
/// page can't read the clipboard). None elsewhere, and when there's no text on it.
#[tauri::command]
fn read_clipboard_text() -> Option<String> {
    // (A command that isn't async runs on the main thread, as GTK's clipboard must be read.)
    #[cfg(target_os = "linux")]
    return gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).wait_for_text().map(String::from);
    #[cfg(not(target_os = "linux"))]
    None
}

/// Pinching the trackpad, on Linux: WebKitGTK would zoom the whole window. Instead it's taken
/// first, at the window, and sent to the page as Safari sends it on a Mac ("pinch" events, turned
/// into gesture events in WindowControls.tsx): the PDF reader and a note's pages zoom, as there.
#[cfg(target_os = "linux")]
fn take_pinches(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use gtk::prelude::*;
    use tauri::Emitter;

    #[derive(Clone, serde::Serialize)]
    struct Pinch {
        phase: &'static str,
        scale: f64,
        x: f64,
        y: f64,
    }
    fn send(window: &tauri::WebviewWindow, gesture: &gtk::GestureZoom, phase: &'static str) {
        let (x, y) = gesture.bounding_box_center().unwrap_or_default();
        let _ = window.emit_to(window.label(), "pinch", Pinch { phase, scale: gesture.scale_delta(), x, y });
    }

    let gesture = gtk::GestureZoom::new(&window.gtk_window()?);
    // (Before the page's own: claimed there, the pinch doesn't go on to WebKitGTK.)
    gesture.set_propagation_phase(gtk::PropagationPhase::Capture);
    let to = window.clone();
    gesture.connect_begin(move |gesture, _| {
        gesture.set_state(gtk::EventSequenceState::Claimed);
        send(&to, gesture, "start");
    });
    let to = window.clone();
    gesture.connect_scale_changed(move |gesture, _| send(&to, gesture, "change"));
    let to = window.clone();
    gesture.connect_end(move |gesture, _| send(&to, gesture, "end"));
    // (GTK 3 doesn't keep a gesture alive with its window: it's kept for as long as the app runs.)
    std::mem::forget(gesture);
    Ok(())
}

/// The menu bar the app draws itself (on Linux): which items can be chosen, and which are checked.
#[tauri::command]
fn menu_state(app: AppHandle) -> menu::MenuState {
    menu::state(&app)
}

/// An item chosen in the menu bar the app draws itself (or by its shortcut): as from the native menu.
#[tauri::command]
fn menu_action(app: AppHandle, id: String) {
    menu::handle_event(&app, &id);
}

/// Opens a workspace file from a link in its own app (for files the app doesn't show itself).
#[tauri::command]
fn open_file(app: AppHandle, current: State<CurrentWorkspace>, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let file = external::checked_file(&current.path()?, &path)?;
    app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Opens the address in a link file (.url, .webloc) in the browser.
#[tauri::command]
fn open_link(app: AppHandle, current: State<CurrentWorkspace>, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let address = link_files::read_link(&current.path()?, &path)?;
    app.opener().open_url(address, None::<&str>).map_err(|e| e.to_string())
}

/// Whether VS Code is on this computer (to offer opening things in it).
#[tauri::command]
fn vscode_installed() -> bool {
    vscode::code().is_some()
}

/// Opens the workspace (""), a folder or a file in VS Code.
#[tauri::command]
fn open_in_vscode(current: State<CurrentWorkspace>, path: String) -> Result<(), String> {
    let target = vscode::checked_target(&current.path()?, &path)?;
    let code = vscode::code().ok_or("VS Code wasn't found on this computer.")?;
    vscode::open(&code, &target)
}

/// Makes a link file in a folder ("" for the top); returns its path.
#[tauri::command]
fn create_link(current: State<CurrentWorkspace>, folder: String, name: String, address: String) -> Result<String, String> {
    link_files::create_link(&current.path()?, &folder, &name, &address)
}

/// How the editor behaves (app-wide settings).
/// Shows or hides the window's buttons (close, minimise, zoom) on a Mac: hidden while the sidebar
/// is auto-hidden on the left, out of view, they come with it, like in Zen. With `fade`, they fade
/// in once it's slid in (it takes 200ms), and out as it starts to leave; without, they just show
/// or hide.
#[tauri::command]
fn show_window_buttons(window: tauri::WebviewWindow, shown: bool, fade: Option<bool>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    window_buttons::show(&window, shown, fade.unwrap_or(false))?;
    #[cfg(not(target_os = "macos"))]
    let _ = (window, shown, fade);
    Ok(())
}

#[cfg(target_os = "macos")]
mod window_buttons {
    use objc2_app_kit::{NSAnimatablePropertyContainer, NSAnimationContext, NSButton, NSWindow, NSWindowButton};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::Duration;

    /// How long the sidebar takes to slide in (see FileExplorer.tsx): they fade in after it.
    const SLIDE: Duration = Duration::from_millis(200);
    /// How long they take to fade in or out, in seconds.
    const FADE: f64 = 0.12;
    /// Counts changes: a later step (fading in after the slide, hiding after fading out) only
    /// happens if nothing changed since.
    static CHANGES: AtomicU64 = AtomicU64::new(0);
    /// Whether the app wants them shown (the sidebar's say): in full screen, they're always the
    /// system's to show (moving to the screen's top brings them, with the menu bar).
    static WANTED: AtomicBool = AtomicBool::new(true);

    fn full_screen(window: &tauri::WebviewWindow) -> bool {
        window.is_fullscreen().unwrap_or(false)
    }

    fn set_hidden(window: &tauri::WebviewWindow, hidden: bool) {
        for button in buttons_of(window) {
            button.setAlphaValue(1.0);
            button.setHidden(hidden);
        }
    }

    /// After the window went full screen or back: shown in full screen, as the app wants otherwise.
    pub fn refresh(window: &tauri::WebviewWindow) {
        CHANGES.fetch_add(1, Ordering::SeqCst);
        set_hidden(window, !WANTED.load(Ordering::SeqCst) && !full_screen(window));
    }

    fn buttons_of(window: &tauri::WebviewWindow) -> Vec<objc2::rc::Retained<NSButton>> {
        let Ok(pointer) = window.ns_window() else { return Vec::new() };
        // SAFETY: Tauri's NSWindow for this window, used on the main thread while it's open.
        let ns_window = unsafe { &*(pointer as *const NSWindow) };
        [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
            .into_iter()
            .filter_map(|kind| ns_window.standardWindowButton(kind))
            .collect()
    }

    /// Runs `then` on the main thread after `wait`, unless something changed meanwhile.
    fn later(window: &tauri::WebviewWindow, change: u64, wait: Duration, then: impl FnOnce(&tauri::WebviewWindow) + Send + 'static) {
        let window = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(wait);
            let target = window.clone();
            let _ = window.run_on_main_thread(move || {
                if CHANGES.load(Ordering::SeqCst) == change {
                    then(&target);
                }
            });
        });
    }

    fn fade_to(window: &tauri::WebviewWindow, alpha: f64) {
        NSAnimationContext::beginGrouping();
        NSAnimationContext::currentContext().setDuration(FADE);
        for button in buttons_of(window) {
            button.animator().setAlphaValue(alpha);
        }
        NSAnimationContext::endGrouping();
    }

    pub fn show(window: &tauri::WebviewWindow, shown: bool, fade: bool) -> Result<(), String> {
        let change = CHANGES.fetch_add(1, Ordering::SeqCst) + 1;
        WANTED.store(shown, Ordering::SeqCst);
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                if full_screen(&target) {
                    set_hidden(&target, false);
                    return;
                }
                let buttons = buttons_of(&target);
                if !fade {
                    for button in &buttons {
                        button.setAlphaValue(1.0);
                        button.setHidden(!shown);
                    }
                } else if shown {
                    // Once the sidebar has slid in under them.
                    later(&target, change, SLIDE, |window| {
                        for button in buttons_of(window) {
                            button.setAlphaValue(0.0);
                            button.setHidden(false);
                        }
                        fade_to(window, 1.0);
                    });
                } else {
                    // As it starts to leave; then hidden, so they can't be clicked.
                    fade_to(&target, 0.0);
                    later(&target, change, Duration::from_secs_f64(FADE + 0.02), |window| {
                        set_hidden(window, !full_screen(window));
                    });
                }
            })
            .map_err(|e| e.to_string())
    }
}

/// The sidebar's width and how its height is shared, the same in every workspace.
#[tauri::command]
fn get_sidebar_sizes(app: AppHandle) -> workspace::SidebarSizes {
    workspace::sidebar_sizes(&settings(&app))
}

#[tauri::command]
fn save_sidebar_sizes(app: AppHandle, sizes: workspace::SidebarSizes) -> Result<(), String> {
    workspace::save_sidebar_sizes(&settings(&app), &sizes).map_err(|e| e.to_string())
}

/// What's hidden in the sidebar's Library, in the open workspace.
#[tauri::command]
fn get_hidden_in_library(current: State<CurrentWorkspace>) -> Vec<String> {
    current.path().map(|path| layout::load_hidden_in_library(&path)).unwrap_or_default()
}

#[tauri::command]
fn save_hidden_in_library(current: State<CurrentWorkspace>, hidden: Vec<String>) -> Result<(), String> {
    layout::save_hidden_in_library(&current.path()?, &hidden).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_open_folders(current: State<CurrentWorkspace>) -> Vec<String> {
    current.path().map(|path| layout::load_open_folders(&path)).unwrap_or_default()
}

#[tauri::command]
fn save_open_folders(current: State<CurrentWorkspace>, open: Vec<String>) -> Result<(), String> {
    layout::save_open_folders(&current.path()?, &open).map_err(|e| e.to_string())
}

/// Which libraries and collections are open in the sidebar's Library (none: never changed).
#[tauri::command]
fn get_open_in_library(current: State<CurrentWorkspace>) -> Option<Vec<String>> {
    current.path().ok().and_then(|path| layout::load_open_in_library(&path))
}

#[tauri::command]
fn save_open_in_library(current: State<CurrentWorkspace>, open: Vec<String>) -> Result<(), String> {
    layout::save_open_in_library(&current.path()?, &open).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_editor_settings(app: AppHandle) -> workspace::EditorSettings {
    workspace::editor_settings(&settings(&app))
}

#[tauri::command]
fn save_editor_settings(app: AppHandle, editor: workspace::EditorSettings) -> Result<(), String> {
    workspace::save_editor_settings(&settings(&app), &editor).map_err(|e| e.to_string())
}

/// Redoes creating a note: brings it back, empty, at the same place.
#[tauri::command]
fn restore_empty_note(current: State<CurrentWorkspace>, path: String) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::restore_empty_note(&workspace, &path)
}

/// The properties in a note's properties block (the `---` or `#metadata` block at its top).
#[tauri::command]
async fn parse_properties(
    format: NoteFormat,
    block: String,
) -> Result<Vec<properties::Property>, String> {
    properties::parse_block(&block, format)
}

/// The properties block for these properties (empty when there are none). Unchanged
/// properties keep exactly how they were written.
#[tauri::command]
async fn write_properties(format: NoteFormat, properties: Vec<properties::Property>) -> String {
    properties::write_block(&properties, format)
}

/// A Typst note's page settings (paper, columns, margins, font…), and which are left to its code.
#[tauri::command]
async fn read_page_settings(note: String) -> page_settings::ReadPageSettings {
    page_settings::read_page_settings(&note)
}

/// The note with one page setting changed in its `#set` rules.
#[tauri::command]
async fn change_page_setting(
    note: String,
    setting: page_settings::PageSetting,
) -> Result<String, String> {
    page_settings::change_page_setting(&note, setting)
}

/// Every font a note can use: Typst's own, then the computer's.
#[tauri::command]
async fn list_fonts() -> Vec<String> {
    page_settings::font_families()
}

/// Suggestions while writing Typst, at a cursor position (counted like the editor counts).
#[tauri::command]
async fn complete_typst(
    current: State<'_, CurrentWorkspace>,
    note: String,
    cursor: usize,
    explicit: bool,
    path: Option<String>,
) -> Result<Option<completions::Suggestions>, String> {
    // A note in the open workspace gets its files suggested (like CSV files in `csv("…")`).
    Ok(match (path, current.path()) {
        (Some(path), Ok(workspace)) => completions::complete_at(&note, cursor, explicit, &workspace, &path),
        _ => completions::complete(&note, cursor, explicit),
    })
}

/// A data file (CSV, JSON, YAML…) of the open workspace, read as Typst reads it, for the viewer.
#[tauri::command]
async fn read_data(current: State<'_, CurrentWorkspace>, path: String) -> Result<data::DataValue, String> {
    data::read_data(&current.path()?, &path)
}

/// A CSV or TSV file's rows, all of them, as bytes for the viewer's table (see data::read_table).
#[tauri::command]
async fn read_table_data(current: State<'_, CurrentWorkspace>, path: String) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(data::read_table(&current.path()?, &path)?))
}

/// The name at the cursor in a Typst note, for renaming it (cursor counted like the editor).
#[tauri::command]
fn name_at(note: String, cursor: usize) -> Option<renaming::NameAt> {
    renaming::name_at(&note, cursor)
}

/// The edits renaming the name at the cursor everywhere it's used in the note, or why it can't be.
#[tauri::command]
fn rename_name(note: String, cursor: usize, new_name: String) -> Result<Vec<renaming::Edit>, String> {
    renaming::rename(&note, cursor, &new_name)
}

/// Property names (with their usual type and values) used in the workspace, for suggestions.
#[tauri::command]
async fn suggest_properties(
    current: State<'_, CurrentWorkspace>,
) -> Result<Vec<properties::KnownProperty>, String> {
    Ok(properties::suggest_properties(&current.path()?))
}

/// The mistakes in a Typst note, explained, with fixes.
#[tauri::command]
async fn check_note(current: State<'_, CurrentWorkspace>, note: String, path: Option<String>) -> Result<Vec<problems::Problem>, String> {
    // A note in the open workspace can use its files (like images).
    Ok(match (path, current.path()) {
        (Some(path), Ok(workspace)) => problems::check_note_at(&note, &workspace, &path),
        _ => problems::check_note(&note),
    })
}

/// The "/" menu's commands for a note format.
#[tauri::command]
fn slash_commands(format: NoteFormat) -> Vec<slash::SlashCommand> {
    slash::slash_commands(format)
}

/// Whether Typst notes are shown as pages next to the editor in this workspace.
#[tauri::command]
fn get_show_pages(app: AppHandle, current: State<CurrentWorkspace>) -> Result<bool, String> {
    let show = layout::load_show_pages(&current.path()?);
    menu::set_showing_pages(&app, show);
    Ok(show)
}

#[tauri::command]
fn save_show_pages(
    app: AppHandle,
    current: State<CurrentWorkspace>,
    show: bool,
) -> Result<(), String> {
    layout::save_show_pages(&current.path()?, show).map_err(|e| e.to_string())?;
    menu::set_showing_pages(&app, show);
    Ok(())
}

/// Draws a Typst note as pages: says their sizes (their pictures are asked for one by one, as
/// they're shown: `page_picture`). Async, so drawing never blocks the window.
#[tauri::command]
async fn render_pages(
    open: State<'_, OpenPages>,
    current: State<'_, CurrentWorkspace>,
    note: String,
    path: Option<String>,
) -> Result<DrawnPages, String> {
    static DRAWINGS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let drawn = match (path, current.path()) {
        (Some(path), Ok(workspace)) => pages::render_pages_at(&note, &workspace, &path)?,
        _ => pages::render_pages(&note)?,
    };
    let drawing = DRAWINGS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let sizes = drawn.sizes();
    *open.0.lock().unwrap() = Some((drawing, std::sync::Arc::new(drawn)));
    Ok(DrawnPages { drawing, pages: sizes })
}

/// A page of the note last drawn, as a PNG picture with `scale` pixels per point; an error if
/// that drawing isn't the last one any more (the note changed), or the page isn't there.
#[tauri::command]
async fn page_picture(open: State<'_, OpenPages>, drawing: u64, page: usize, scale: f64) -> Result<tauri::ipc::Response, String> {
    let pages = open.of(drawing)?;
    let png = tauri::async_runtime::spawn_blocking(move || pages.picture(page, scale as f32))
        .await
        .map_err(|e| e.to_string())?
        .ok_or("That page isn't there.")?;
    Ok(tauri::ipc::Response::new(png))
}

/// A piece of a page of the note last drawn (`width` × `height` points, `x`, `y` points from the
/// page's top left), as a PNG picture with `scale` pixels per point: zoomed in, only the part of
/// a page in view is drawn sharp. An error as for `page_picture`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn page_piece(
    open: State<'_, OpenPages>,
    drawing: u64,
    page: usize,
    scale: f64,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<tauri::ipc::Response, String> {
    let pages = open.of(drawing)?;
    let png = tauri::async_runtime::spawn_blocking(move || pages.piece(page, scale as f32, x, y, width, height))
        .await
        .map_err(|e| e.to_string())?
        .ok_or("That page isn't there.")?;
    Ok(tauri::ipc::Response::new(png))
}

/// Exports a Typst note as a PDF file at `destination` (a full path, chosen in a Save dialog).
/// Async, so exporting never blocks the window.
#[tauri::command]
async fn export_pdf(
    current: State<'_, CurrentWorkspace>,
    note: String,
    path: Option<String>,
    destination: String,
) -> Result<(), String> {
    let drawn = match (path, current.path()) {
        (Some(path), Ok(workspace)) => pages::render_pages_at(&note, &workspace, &path)?,
        _ => pages::render_pages(&note)?,
    };
    drawn.save_pdf(std::path::Path::new(&destination))
}

/// Where in the note's text a click on one of its pages lands (in points from the page's top left).
#[tauri::command]
fn page_position(open: State<OpenPages>, page: usize, x: f64, y: f64) -> Option<usize> {
    open.0.lock().unwrap().as_ref()?.1.position_at(page, x, y)
}

/// Where the note last drawn as pages has its text on them (for scrolling the two together).
#[tauri::command]
fn page_places(open: State<OpenPages>) -> Vec<pages::Place> {
    open.0.lock().unwrap().as_ref().map(|(_, drawn)| drawn.places()).unwrap_or_default()
}

/// Draws a table, figure or grid (as written in the note) as an SVG picture for the writing view.
/// In a note of the open workspace (`path`), it can read the workspace's files, and use what the
/// note's `#let` and `#import` lines before it set (`context`).
#[tauri::command]
async fn render_block(
    current: State<'_, CurrentWorkspace>,
    block: String,
    context: Option<String>,
    path: Option<String>,
) -> Result<String, String> {
    let context = context.unwrap_or_default();
    match (path, current.path()) {
        (Some(path), Ok(workspace)) => maths::render_block_in(&block, &context, &workspace, &path),
        _ if context.is_empty() => maths::render_block(&block),
        _ => Err("Only a note in a workspace can use what's set before a block.".into()),
    }
}

/// A table's cells, as the table editor shows them.
#[tauri::command]
fn read_table(block: String) -> Result<tables::TableCells, String> {
    tables::read_table(&block)
}

/// A table's size, header, caption, and the cell the cursor is in (cursor counted like the editor).
#[tauri::command]
fn table_info(block: String, cursor: usize) -> Result<tables::TableInfo, String> {
    tables::table_info(&block, cursor)
}

/// The table with one change made (a row, a column, the header, the caption), and where the cursor goes.
#[tauri::command]
fn edit_table(block: String, cursor: usize, action: tables::TableAction) -> Result<tables::EditedTable, String> {
    tables::edit_table(&block, cursor, action)
}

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
                    settings(app.handle()).carry_over_from(&support.join("marginalia.sofiatoro.com/settings.json"));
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
                    take_pinches(&window)?;
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| menu::handle_event(app, event.id().as_ref()))
        // Going full screen or back: the window's buttons are the system's there, the app's again after.
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let (tauri::WindowEvent::Resized(_), Some(webview)) = (event, window.app_handle().get_webview_window(window.label())) {
                window_buttons::refresh(&webview);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            get_last_workspace,
            open_workspace,
            close_workspace,
            get_recent_workspaces,
            list_files,
            get_explorer_layout,
            save_explorer_layout,
            create_note,
            create_note_at,
            create_folder,
            rename_folder,
            files_in_folder,
            delete_folder,
            move_into,
            copy_into,
            get_open_folders,
            save_open_folders,
            get_open_in_library,
            save_open_in_library,
            create_board,
            notes_linking_to,
            uses_wikilinks,
            rename_note,
            read_note,
            read_text_file,
            save_note,
            render_maths,
            get_show_pages,
            save_show_pages,
            render_pages,
            page_picture,
            page_piece,
            open_pdf_pages,
            pdf_page_picture,
            close_pdf_pages,
            page_position,
            page_places,
            export_pdf,
            remove_empty_note,
            restore_empty_note,
            delete_file,
            search_notes,
            note_links,
            zotero_papers_with_annotations,
            save_asset,
            open_url,
            close_window,
            menu_state,
            menu_action,
            read_clipboard_text,
            open_file,
            open_link,
            create_link,
            read_workspace_file,
            zotero_library,
            read_zotero_pdf,
            cite_paper,
            update_references,
            shown_citations,
            import_asset,
            read_citation_style,
            change_citation_style,
            citation_styles,
            get_editor_settings,
            get_sidebar_sizes,
            show_window_buttons,
            zotero_folder,
            choose_zotero_folder,
            save_sidebar_sizes,
            get_hidden_in_library,
            save_hidden_in_library,
            save_editor_settings,
            vscode_installed,
            open_in_vscode,
            parse_properties,
            write_properties,
            read_page_settings,
            change_page_setting,
            list_fonts,
            complete_typst,
            name_at,
            rename_name,
            read_data,
            read_table_data,
            suggest_properties,
            check_note,
            slash_commands,
            render_block,
            table_info,
            edit_table,
            read_table
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
