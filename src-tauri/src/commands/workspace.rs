//! Workspace lifecycle, file explorer, layout, settings, external apps, and window commands.

use super::{settings, CurrentWorkspace, WorkspaceWatcher};
use crate::files::FileEntry;
use crate::layout::{ExplorerLayout, ExplorerMode};
use crate::notes::NoteError;
use crate::workspace::{Workspace, WorkspaceError};
use crate::{assets, external, files, folders, layout, link_files, menu, vscode, watch, wikilinks, workspace};
use std::path::Path;
use tauri::{AppHandle, Manager, State};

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
pub fn get_last_workspace(app: AppHandle, current: State<CurrentWorkspace>) -> Option<Workspace> {
    let workspace = workspace::restore_last_workspace(&settings(&app));
    mark_open(&app, &current, workspace.as_ref());
    workspace
}

#[tauri::command]
pub fn open_workspace(
    app: AppHandle,
    current: State<CurrentWorkspace>,
    path: String,
) -> Result<Workspace, WorkspaceError> {
    let workspace = workspace::open_and_remember(Path::new(&path), &settings(&app))?;
    mark_open(&app, &current, Some(&workspace));
    Ok(workspace)
}

#[tauri::command]
pub fn close_workspace(app: AppHandle, current: State<CurrentWorkspace>) -> Result<(), WorkspaceError> {
    workspace::close_workspace(&settings(&app))?;
    mark_open(&app, &current, None);
    Ok(())
}

#[tauri::command]
pub fn get_recent_workspaces(app: AppHandle) -> Vec<Workspace> {
    workspace::recent_workspaces(&settings(&app))
}

#[tauri::command]
pub fn list_files(current: State<CurrentWorkspace>) -> Result<Vec<FileEntry>, String> {
    files::list_files(&current.path()?).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_explorer_layout(
    app: AppHandle,
    current: State<CurrentWorkspace>,
) -> Result<ExplorerLayout, String> {
    let layout = layout::load_explorer_layout(&current.path()?);
    menu::set_explorer_pinned(&app, layout.mode == ExplorerMode::Pinned);
    Ok(layout)
}

#[tauri::command]
pub fn save_explorer_layout(
    app: AppHandle,
    current: State<CurrentWorkspace>,
    layout: ExplorerLayout,
) -> Result<(), String> {
    layout::save_explorer_layout(&current.path()?, &layout).map_err(|e| e.to_string())?;
    menu::set_explorer_pinned(&app, layout.mode == ExplorerMode::Pinned);
    Ok(())
}

/// Creates an empty "New folder" in a folder ("" for the top); returns its path.
#[tauri::command]
pub fn create_folder(current: State<CurrentWorkspace>, parent: String) -> Result<String, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::create_folder(&workspace, &parent)
}

/// Gives a folder a new name; returns its new path.
#[tauri::command]
pub fn rename_folder(current: State<CurrentWorkspace>, path: String, new_name: String) -> Result<String, String> {
    folders::rename_folder(&current.path()?, &path, &new_name).map_err(|e| folders::folder_rename_message(&e))
}

/// How many files are in a folder (in all its folders).
#[tauri::command]
pub fn files_in_folder(current: State<CurrentWorkspace>, path: String) -> Result<usize, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::files_in(&workspace, &path)
}

/// Deletes a folder and what's in it by sending it to the system's Trash.
#[tauri::command]
pub fn delete_folder(current: State<CurrentWorkspace>, path: String) -> Result<(), folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::delete_folder_with(&workspace, &path, |folder| trash::delete(folder).map_err(|e| std::io::Error::other(e.to_string())))
}

/// Moves a file or folder into a folder; returns its new path.
#[tauri::command]
pub fn move_into(current: State<CurrentWorkspace>, path: String, folder: String) -> Result<String, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::move_into(&workspace, &path, &folder)
}

/// Copies a file or folder into a folder; returns the copy's path.
#[tauri::command]
pub fn copy_into(current: State<CurrentWorkspace>, path: String, folder: String) -> Result<String, folders::FileError> {
    let workspace = current.path().map_err(folders::FileError::Io)?;
    folders::copy_into(&workspace, &path, &folder)
}

/// Whether [[ writes Obsidian's wikilinks here (in a vault), or Markdown links.
#[tauri::command]
pub fn uses_wikilinks(current: State<CurrentWorkspace>) -> Result<bool, String> {
    Ok(wikilinks::uses_wikilinks(&current.path()?))
}

/// Saves a pasted (or dropped) image in the workspace's `assets` folder; returns its path there.
/// The image comes as the request's raw body, its name in the "name" header.
#[tauri::command]
pub fn save_asset(current: State<CurrentWorkspace>, request: tauri::ipc::Request) -> Result<String, NoteError> {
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
pub fn import_asset(current: State<CurrentWorkspace>, path: String) -> Result<String, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    assets::import_asset(&workspace, Path::new(&path))
}

/// A file in the workspace, as raw bytes (for images in the editor and the PDF reader).
#[tauri::command]
pub async fn read_workspace_file(current: State<'_, CurrentWorkspace>, path: String) -> Result<tauri::ipc::Response, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || assets::read_workspace_file(&workspace, &path))
        .await
        .map_err(|e| NoteError::Io(e.to_string()))??;
    Ok(tauri::ipc::Response::new(bytes))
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

/// Opens a website (or email address) from a link, in the browser (or mail app).
#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = external::checked_url(&url)?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Closes the app's window (⌘W with no tab open): the app quits.
#[tauri::command]
pub fn close_window(app: AppHandle) {
    menu::close_window(&app);
}

/// The clipboard's text, for Edit › Paste in the menu the app draws itself (on Linux, where the
/// page can't read the clipboard). None elsewhere, and when there's no text on it.
#[tauri::command]
pub fn read_clipboard_text() -> Option<String> {
    // (A command that isn't async runs on the main thread, as GTK's clipboard must be read.)
    #[cfg(target_os = "linux")]
    return gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).wait_for_text().map(String::from);
    #[cfg(not(target_os = "linux"))]
    None
}

/// The menu bar the app draws itself (on Linux): which items can be chosen, and which are checked.
#[tauri::command]
pub fn menu_state(app: AppHandle) -> menu::MenuState {
    menu::state(&app)
}

/// An item chosen in the menu bar the app draws itself (or by its shortcut): as from the native menu.
#[tauri::command]
pub fn menu_action(app: AppHandle, id: String) {
    menu::handle_event(&app, &id);
}

/// Opens a workspace file from a link in its own app (for files the app doesn't show itself).
#[tauri::command]
pub fn open_file(app: AppHandle, current: State<CurrentWorkspace>, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let file = external::checked_file(&current.path()?, &path)?;
    app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Opens the address in a link file (.url, .webloc) in the browser.
#[tauri::command]
pub fn open_link(app: AppHandle, current: State<CurrentWorkspace>, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let address = link_files::read_link(&current.path()?, &path)?;
    app.opener().open_url(address, None::<&str>).map_err(|e| e.to_string())
}

/// Whether VS Code is on this computer (to offer opening things in it).
#[tauri::command]
pub fn vscode_installed() -> bool {
    vscode::code().is_some()
}

/// Opens the workspace (""), a folder or a file in VS Code.
#[tauri::command]
pub fn open_in_vscode(current: State<CurrentWorkspace>, path: String) -> Result<(), String> {
    let target = vscode::checked_target(&current.path()?, &path)?;
    let code = vscode::code().ok_or("VS Code wasn't found on this computer.")?;
    vscode::open(&code, &target)
}

/// Makes a link file in a folder ("" for the top); returns its path.
#[tauri::command]
pub fn create_link(current: State<CurrentWorkspace>, folder: String, name: String, address: String) -> Result<String, String> {
    link_files::create_link(&current.path()?, &folder, &name, &address)
}

/// Shows or hides the window's buttons (close, minimise, zoom) on a Mac: hidden while the sidebar
/// is auto-hidden on the left, out of view, they come with it, like in Zen. With `fade`, they fade
/// in once it's slid in (it takes 200ms), and out as it starts to leave; without, they just show
/// or hide.
#[tauri::command]
pub fn show_window_buttons(window: tauri::WebviewWindow, shown: bool, fade: Option<bool>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    crate::platform::window_buttons::show(&window, shown, fade.unwrap_or(false))?;
    #[cfg(not(target_os = "macos"))]
    let _ = (window, shown, fade);
    Ok(())
}

/// The sidebar's width and how its height is shared, the same in every workspace.
#[tauri::command]
pub fn get_sidebar_sizes(app: AppHandle) -> workspace::SidebarSizes {
    workspace::sidebar_sizes(&settings(&app))
}

#[tauri::command]
pub fn save_sidebar_sizes(app: AppHandle, sizes: workspace::SidebarSizes) -> Result<(), String> {
    workspace::save_sidebar_sizes(&settings(&app), &sizes).map_err(|e| e.to_string())
}

/// What's hidden in the sidebar's Library, in the open workspace.
#[tauri::command]
pub fn get_hidden_in_library(current: State<CurrentWorkspace>) -> Vec<String> {
    current.path().map(|path| layout::load_hidden_in_library(&path)).unwrap_or_default()
}

#[tauri::command]
pub fn save_hidden_in_library(current: State<CurrentWorkspace>, hidden: Vec<String>) -> Result<(), String> {
    layout::save_hidden_in_library(&current.path()?, &hidden).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_open_folders(current: State<CurrentWorkspace>) -> Vec<String> {
    current.path().map(|path| layout::load_open_folders(&path)).unwrap_or_default()
}

#[tauri::command]
pub fn save_open_folders(current: State<CurrentWorkspace>, open: Vec<String>) -> Result<(), String> {
    layout::save_open_folders(&current.path()?, &open).map_err(|e| e.to_string())
}

/// Which libraries and collections are open in the sidebar's Library (none: never changed).
#[tauri::command]
pub fn get_open_in_library(current: State<CurrentWorkspace>) -> Option<Vec<String>> {
    current.path().ok().and_then(|path| layout::load_open_in_library(&path))
}

#[tauri::command]
pub fn save_open_in_library(current: State<CurrentWorkspace>, open: Vec<String>) -> Result<(), String> {
    layout::save_open_in_library(&current.path()?, &open).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_editor_settings(app: AppHandle) -> workspace::EditorSettings {
    workspace::editor_settings(&settings(&app))
}

#[tauri::command]
pub fn save_editor_settings(app: AppHandle, editor: workspace::EditorSettings) -> Result<(), String> {
    workspace::save_editor_settings(&settings(&app), &editor).map_err(|e| e.to_string())
}

/// Whether Typst notes are shown as pages next to the editor in this workspace.
#[tauri::command]
pub fn get_show_pages(app: AppHandle, current: State<CurrentWorkspace>) -> Result<bool, String> {
    let show = layout::load_show_pages(&current.path()?);
    menu::set_showing_pages(&app, show);
    Ok(show)
}

#[tauri::command]
pub fn save_show_pages(
    app: AppHandle,
    current: State<CurrentWorkspace>,
    show: bool,
) -> Result<(), String> {
    layout::save_show_pages(&current.path()?, show).map_err(|e| e.to_string())?;
    menu::set_showing_pages(&app, show);
    Ok(())
}
