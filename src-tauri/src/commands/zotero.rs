//! Zotero library and citation commands.

use super::{blocking, settings, zotero_data, CurrentWorkspace, ZoteroWatcher};
use crate::{citations, workspace, zotero};
use std::path::PathBuf;
use tauri::{AppHandle, State};

/// The Zotero data folder in use, for the settings.
#[tauri::command]
pub fn zotero_folder(app: AppHandle) -> Result<zotero::ZoteroFolder, String> {
    let chosen = workspace::chosen_zotero_folder(&settings(&app));
    Ok(zotero::ZoteroFolder { chosen: chosen.is_some(), path: chosen.or(zotero_data(&app)?) })
}

/// Chooses Zotero's data folder (if it has a library), or (none) goes back to finding it; the
/// library is then read again from there ("zotero-changed").
#[tauri::command]
pub fn choose_zotero_folder(app: AppHandle, path: Option<PathBuf>) -> Result<(), String> {
    if let Some(folder) = &path {
        zotero::check_zotero_folder(folder)?;
    }
    workspace::choose_zotero_folder(&settings(&app), path.as_deref()).map_err(|e| e.to_string())?;
    use tauri::Emitter;
    let _ = app.emit("zotero-changed", ());
    Ok(())
}

/// The user's Zotero library (read from a copy of its database), or none if Zotero isn't on this
/// computer. From then on, changes to it are told ("zotero-changed"). Async: reading it never
/// blocks the window.
#[tauri::command]
pub async fn zotero_library(app: AppHandle, watcher: State<'_, ZoteroWatcher>) -> Result<Option<zotero::ZoteroLibrary>, String> {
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
    blocking(move || zotero::read_library(&data).map(Some)).await
}

/// A Zotero paper's PDF (the paper's id, as in the library), as raw bytes for the PDF reader.
#[tauri::command]
pub async fn read_zotero_pdf(app: AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    let data = zotero_data(&app)?.ok_or("Zotero wasn't found.")?;
    let bytes = blocking(move || zotero::read_pdf(&data, &id)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Cites a Zotero paper (its id) in the workspace: its key (`@key` in a note), the paper added to
/// the workspace's `references.bib` if it isn't there yet (see citations.rs).
#[tauri::command]
pub async fn cite_paper(app: AppHandle, current: State<'_, CurrentWorkspace>, id: String) -> Result<String, String> {
    let workspace = current.path()?;
    let data = zotero_data(&app)?.ok_or("Zotero wasn't found.")?;
    blocking(move || citations::cite(&workspace, &data, &id)).await
}

/// Brings the papers in the workspace's `references.bib` up to date from Zotero (after it changed).
#[tauri::command]
pub async fn update_references(app: AppHandle, current: State<'_, CurrentWorkspace>) -> Result<(), String> {
    let workspace = current.path()?;
    let Some(data) = zotero_data(&app)? else { return Ok(()) };
    blocking(move || citations::update_references(&workspace, &data)).await
}
