//! PDF rendering commands (opening a PDF in hayro and rendering pages off the UI thread).

use super::OpenPdfs;
use crate::pdf_pages;
use std::sync::Arc;
use tauri::State;

/// Opens a PDF (its bytes, sent as they are) to draw its pages: its number, to ask for them by.
/// An error if it can't be drawn here (one with a password): the reader then draws it itself.
#[tauri::command]
pub async fn open_pdf_pages(pdfs: State<'_, OpenPdfs>, request: tauri::ipc::Request<'_>) -> Result<u64, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("No PDF was sent.".into()) };
    let bytes = bytes.clone();
    let pdf = tauri::async_runtime::spawn_blocking(move || pdf_pages::PdfPages::open(bytes)).await.map_err(|e| e.to_string())??;
    let mut open = pdfs.0.lock().unwrap();
    open.0 += 1;
    let number = open.0;
    open.1.insert(number, Arc::new(pdf));
    Ok(number)
}

/// Page `page` (from 1) of an open PDF, as a PNG picture with `scale` pixels per point (drawn off
/// the window's thread, several at once).
#[tauri::command]
pub async fn pdf_page_picture(pdfs: State<'_, OpenPdfs>, pdf: u64, page: usize, scale: f64) -> Result<tauri::ipc::Response, String> {
    let pages = pdfs.0.lock().unwrap().1.get(&pdf).cloned().ok_or("That PDF isn't open.")?;
    let png = tauri::async_runtime::spawn_blocking(move || pages.picture(page, scale as f32))
        .await
        .map_err(|e| e.to_string())?
        .ok_or("That page can't be drawn.")?;
    Ok(tauri::ipc::Response::new(png))
}

/// Lets go of an open PDF (closed in the reader).
#[tauri::command]
pub fn close_pdf_pages(pdfs: State<'_, OpenPdfs>, pdf: u64) {
    pdfs.0.lock().unwrap().1.remove(&pdf);
}
