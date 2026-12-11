//! Typst compilation, page preview, math/block rendering, IDE completions/problems, data, and citation styles.

use super::{blocking, CurrentWorkspace, OpenPages};
use crate::{citation_styles, completions, data, maths, page_settings, pages, problems};
use std::sync::Arc;
use tauri::State;

/// A note drawn as pages: which drawing it is (to ask for its pages' pictures), and their sizes.
#[derive(serde::Serialize)]
pub struct DrawnPages {
    pub drawing: u64,
    pub pages: Vec<pages::PageSize>,
}

/// Draws a piece of maths (with its dollars) as an SVG picture, using the Typst compiler.
/// Async, so drawing never blocks the window.
#[tauri::command]
pub async fn render_maths(maths: String) -> Result<String, String> {
    blocking(move || maths::render_maths(&maths)).await
}

/// Draws a table, figure or grid (as written in the note) as an SVG picture for the writing view.
/// In a note of the open workspace (`path`), it can read the workspace's files, and use what the
/// note's `#let` and `#import` lines before it set (`context`).
#[tauri::command]
pub async fn render_block(
    current: State<'_, CurrentWorkspace>,
    block: String,
    context: Option<String>,
    path: Option<String>,
) -> Result<String, String> {
    let context = context.unwrap_or_default();
    let workspace = current.path().ok();
    blocking(move || match (path, workspace) {
        (Some(path), Some(workspace)) => maths::render_block_in(&block, &context, &workspace, &path),
        _ if context.is_empty() => maths::render_block(&block),
        _ => Err("Only a note in a workspace can use what's set before a block.".into()),
    })
    .await
}

/// Draws a Typst note as pages: says their sizes (their pictures are asked for one by one, as
/// they're shown: `page_picture`). Async, so drawing never blocks the window.
#[tauri::command]
pub async fn render_pages(
    open: State<'_, OpenPages>,
    current: State<'_, CurrentWorkspace>,
    note: String,
    path: Option<String>,
) -> Result<DrawnPages, String> {
    static DRAWINGS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let workspace = current.path().ok();
    let drawn = blocking(move || match (path, workspace) {
        (Some(path), Some(workspace)) => pages::render_pages_at(&note, &workspace, &path),
        _ => pages::render_pages(&note),
    })
    .await?;
    let drawing = DRAWINGS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let sizes = drawn.sizes();
    *open.0.lock().unwrap() = Some((drawing, Arc::new(drawn)));
    Ok(DrawnPages { drawing, pages: sizes })
}

/// A page of the note last drawn, as a PNG picture with `scale` pixels per point; an error if
/// that drawing isn't the last one any more (the note changed), or the page isn't there.
#[tauri::command]
pub async fn page_picture(open: State<'_, OpenPages>, drawing: u64, page: usize, scale: f64) -> Result<tauri::ipc::Response, String> {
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
pub async fn page_piece(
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
pub async fn export_pdf(
    current: State<'_, CurrentWorkspace>,
    note: String,
    path: Option<String>,
    destination: String,
) -> Result<(), String> {
    let workspace = current.path().ok();
    blocking(move || {
        let drawn = match (path, workspace) {
            (Some(path), Some(workspace)) => pages::render_pages_at(&note, &workspace, &path)?,
            _ => pages::render_pages(&note)?,
        };
        drawn.save_pdf(std::path::Path::new(&destination))
    })
    .await
}

/// Where in the note's text a click on one of its pages lands (in points from the page's top left).
#[tauri::command]
pub fn page_position(open: State<OpenPages>, page: usize, x: f64, y: f64) -> Option<usize> {
    open.0.lock().unwrap().as_ref()?.1.position_at(page, x, y)
}

/// Where the note last drawn as pages has its text on them (for scrolling the two together).
#[tauri::command]
pub fn page_places(open: State<OpenPages>) -> Vec<pages::Place> {
    open.0.lock().unwrap().as_ref().map(|(_, drawn)| drawn.places()).unwrap_or_default()
}

/// A Typst note's page settings (paper, columns, margins, font…), and which are left to its code.
#[tauri::command]
pub async fn read_page_settings(note: String) -> page_settings::ReadPageSettings {
    page_settings::read_page_settings(&note)
}

/// The note with one page setting changed in its `#set` rules.
#[tauri::command]
pub async fn change_page_setting(
    note: String,
    setting: page_settings::PageSetting,
) -> Result<String, String> {
    page_settings::change_page_setting(&note, setting)
}

/// Every font a note can use: Typst's own, then the computer's.
#[tauri::command]
pub async fn list_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(page_settings::font_families).await.unwrap_or_default()
}

/// Suggestions while writing Typst, at a cursor position (counted like the editor counts).
#[tauri::command]
pub async fn complete_typst(
    current: State<'_, CurrentWorkspace>,
    note: String,
    cursor: usize,
    explicit: bool,
    path: Option<String>,
) -> Result<Option<completions::Suggestions>, String> {
    // A note in the open workspace gets its files suggested (like CSV files in `csv("…")`).
    let workspace = current.path().ok();
    blocking(move || {
        Ok(match (path, workspace) {
            (Some(path), Some(workspace)) => completions::complete_at(&note, cursor, explicit, &workspace, &path),
            _ => completions::complete(&note, cursor, explicit),
        })
    })
    .await
}

/// The mistakes in a Typst note, explained, with fixes.
#[tauri::command]
pub async fn check_note(current: State<'_, CurrentWorkspace>, note: String, path: Option<String>) -> Result<Vec<problems::Problem>, String> {
    // A note in the open workspace can use its files (like images).
    let workspace = current.path().ok();
    blocking(move || {
        Ok(match (path, workspace) {
            (Some(path), Some(workspace)) => problems::check_note_at(&note, &workspace, &path),
            _ => problems::check_note(&note),
        })
    })
    .await
}

/// A data file (CSV, JSON, YAML…) of the open workspace, read as Typst reads it, for the viewer.
#[tauri::command]
pub async fn read_data(current: State<'_, CurrentWorkspace>, path: String) -> Result<data::DataValue, String> {
    let workspace = current.path()?;
    blocking(move || data::read_data(&workspace, &path)).await
}

/// A CSV or TSV file's rows, all of them, as bytes for the viewer's table (see data::read_table).
#[tauri::command]
pub async fn read_table_data(current: State<'_, CurrentWorkspace>, path: String) -> Result<tauri::ipc::Response, String> {
    let workspace = current.path()?;
    let bytes = blocking(move || data::read_table(&workspace, &path)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// The note's citations as its PDF shows them (like "[1]"), for the editor to show in their place.
#[tauri::command]
pub async fn shown_citations(current: State<'_, CurrentWorkspace>, note: String) -> Result<Vec<citation_styles::ShownCitation>, String> {
    let workspace = current.path()?;
    blocking(move || Ok(citation_styles::shown_citations(&workspace, &note))).await
}

/// The style of a note's citations (its bibliography's), for the page settings.
#[tauri::command]
pub async fn read_citation_style(note: String) -> citation_styles::CitationStyle {
    citation_styles::read_citation_style(&note)
}

/// The note with its citations' style changed; `None` goes back to Typst's default (IEEE).
#[tauri::command]
pub async fn change_citation_style(note: String, style: Option<String>) -> Result<String, String> {
    citation_styles::change_citation_style(&note, style)
}

/// The citation styles the page settings offer besides IEEE: (Typst's name, what it's called).
#[tauri::command]
pub fn citation_styles() -> Vec<(&'static str, &'static str)> {
    citation_styles::CITATION_STYLES.to_vec()
}
