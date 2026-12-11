//! Tauri IPC commands and shared managed state, grouped by domain.

pub mod notes;
pub mod pdf;
pub mod typst;
pub mod workspace;
pub mod zotero;

use crate::pages;
use crate::pdf_pages;
use crate::workspace::Settings;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

/// Runs blocking CPU or disk work on Tauri's blocking thread pool instead of Tokio's async workers.
pub async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// The folder of the workspace that's open right now, if any.
#[derive(Default)]
pub struct CurrentWorkspace(Mutex<Option<PathBuf>>);

impl CurrentWorkspace {
    pub fn set(&self, path: Option<PathBuf>) {
        *self.0.lock().unwrap() = path;
    }

    pub fn path(&self) -> Result<PathBuf, String> {
        self.0.lock().unwrap().clone().ok_or_else(|| "No workspace is open.".into())
    }
}

/// The open note drawn as pages, kept so clicks on its pages can be traced back to its text.
/// The note last drawn as pages, and which drawing it is (a page's picture is of that drawing).
#[derive(Default)]
pub struct OpenPages(pub Mutex<Option<(u64, Arc<pages::Pages>)>>);

impl OpenPages {
    /// The pages of `drawing`, if it's still the last one drawn (held apart, so pictures of them
    /// are drawn without holding the others up: several at once).
    pub fn of(&self, drawing: u64) -> Result<Arc<pages::Pages>, String> {
        match self.0.lock().unwrap().as_ref() {
            None => Err("No note is drawn.".into()),
            Some((last, _)) if *last != drawing => Err("The note was drawn again.".into()),
            Some((_, pages)) => Ok(pages.clone()),
        }
    }
}

/// The PDFs open in the reader, to draw their pages (by a number each, given when it's opened).
#[derive(Default)]
pub struct OpenPdfs(pub Mutex<(u64, HashMap<u64, Arc<pdf_pages::PdfPages>>)>);

/// Watches the open workspace's folder, telling the window ("files-changed") when files come and go.
#[derive(Default)]
pub struct WorkspaceWatcher(pub Mutex<Option<Box<dyn std::any::Any + Send>>>);

/// Watches the Zotero library once it's been read, telling the window ("zotero-changed") when it
/// changes, so it's always the same as in Zotero.
#[derive(Default)]
pub struct ZoteroWatcher(pub Mutex<Option<(PathBuf, Box<dyn std::any::Any + Send>)>>);

pub fn settings(app: &AppHandle) -> Settings {
    let config_dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    Settings::at(config_dir.join("settings.json"))
}

/// Where Zotero's data is: the folder chosen in the settings, or else the one found.
pub fn zotero_data(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    Ok(crate::zotero::zotero_data(&home, crate::workspace::chosen_zotero_folder(&settings(app)).as_deref()))
}
