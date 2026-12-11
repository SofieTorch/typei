//! Note CRUD, links, search, properties, tables, slash commands, and renaming commands.

use super::{blocking, CurrentWorkspace};
use crate::notes::{NoteError, NoteFormat, RenameError};
use crate::{links, notes, properties, renaming, search, slash, tables};
use tauri::State;

/// Creates an empty note at the top of the workspace (Typst unless another format is asked for)
/// and returns its path relative to the workspace.
#[tauri::command]
pub fn create_note(current: State<CurrentWorkspace>, format: Option<NoteFormat>, folder: Option<String>) -> Result<String, String> {
    notes::create_note_in(&current.path()?, format.unwrap_or_default(), folder.as_deref().unwrap_or("")).map_err(|e| e.to_string())
}

/// Creates an empty board (whiteboard) and returns its path relative to the workspace.
#[tauri::command]
pub fn create_board(current: State<CurrentWorkspace>) -> Result<String, String> {
    notes::create_board(&current.path()?).map_err(|e| e.to_string())
}

/// Creates an empty note at a path (for a link to a note that doesn't exist yet) and returns it.
#[tauri::command]
pub fn create_note_at(current: State<CurrentWorkspace>, path: String) -> Result<String, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::create_note_at(&workspace, &path)
}

/// Gives a note a new name (without extension), keeping its format and folder.
/// Returns its new path relative to the workspace.
#[tauri::command]
pub fn rename_note(
    current: State<CurrentWorkspace>,
    path: String,
    new_name: String,
) -> Result<String, RenameError> {
    let workspace = current.path().map_err(RenameError::Io)?;
    notes::rename_note(&workspace, &path, &new_name)
}

/// What's written in a note (path relative to the workspace).
#[tauri::command]
pub fn read_note(current: State<CurrentWorkspace>, path: String) -> Result<String, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::read_note(&workspace, &path)
}

/// What's written in any file of the workspace, or None if it isn't text.
#[tauri::command]
pub fn read_text_file(current: State<CurrentWorkspace>, path: String) -> Result<Option<String>, NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::read_text_file(&workspace, &path)
}

/// Replaces what's written in a note.
#[tauri::command]
pub fn save_note(
    current: State<CurrentWorkspace>,
    path: String,
    contents: String,
) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::save_note(&workspace, &path, &contents)
}

/// Undoes creating a note: removes it, but only while it's still empty.
#[tauri::command]
pub fn remove_empty_note(current: State<CurrentWorkspace>, path: String) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::remove_empty_note(&workspace, &path)
}

/// Redoes creating a note: brings it back, empty, at the same place.
#[tauri::command]
pub fn restore_empty_note(current: State<CurrentWorkspace>, path: String) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::restore_empty_note(&workspace, &path)
}

/// Deletes a file (path relative to the workspace) by sending it to the system's Trash.
#[tauri::command]
pub fn delete_file(current: State<CurrentWorkspace>, path: String) -> Result<(), NoteError> {
    let workspace = current.path().map_err(NoteError::Io)?;
    notes::delete_file_with(&workspace, &path, |file| {
        trash::delete(file).map_err(|e| std::io::Error::other(e.to_string()))
    })
}

/// The notes that link to a file (like a PDF, for its annotations).
#[tauri::command]
pub fn notes_linking_to(current: State<CurrentWorkspace>, path: String) -> Result<Vec<String>, String> {
    Ok(links::notes_linking_to(&current.path()?, &path))
}

/// The lines of the workspace's notes with some text in them. Async, so it never blocks the window.
#[tauri::command]
pub async fn search_notes(current: State<'_, CurrentWorkspace>, query: String) -> Result<Vec<search::TextMatch>, String> {
    let workspace = current.path()?;
    blocking(move || Ok(search::search_notes(&workspace, &query))).await
}

/// The links between the workspace's notes, for the graph view.
#[tauri::command]
pub async fn note_links(current: State<'_, CurrentWorkspace>) -> Result<Vec<links::NoteLink>, String> {
    let workspace = current.path()?;
    blocking(move || Ok(links::note_links(&workspace))).await
}

#[tauri::command]
pub async fn zotero_papers_with_annotations(current: State<'_, CurrentWorkspace>) -> Result<Vec<String>, String> {
    let workspace = current.path()?;
    blocking(move || Ok(links::zotero_papers_with_annotations(&workspace))).await
}

/// The properties in a note's properties block (the `---` or `#metadata` block at its top).
#[tauri::command]
pub async fn parse_properties(
    format: NoteFormat,
    block: String,
) -> Result<Vec<properties::Property>, String> {
    properties::parse_block(&block, format)
}

/// The properties block for these properties (empty when there are none). Unchanged
/// properties keep exactly how they were written.
#[tauri::command]
pub async fn write_properties(format: NoteFormat, properties: Vec<properties::Property>) -> String {
    properties::write_block(&properties, format)
}

/// Property names (with their usual type and values) used in the workspace, for suggestions.
#[tauri::command]
pub async fn suggest_properties(
    current: State<'_, CurrentWorkspace>,
) -> Result<Vec<properties::KnownProperty>, String> {
    let workspace = current.path()?;
    blocking(move || Ok(properties::suggest_properties(&workspace))).await
}

/// The name at the cursor in a Typst note, for renaming it (cursor counted like the editor).
#[tauri::command]
pub fn name_at(note: String, cursor: usize) -> Option<renaming::NameAt> {
    renaming::name_at(&note, cursor)
}

/// The edits renaming the name at the cursor everywhere it's used in the note, or why it can't be.
#[tauri::command]
pub fn rename_name(note: String, cursor: usize, new_name: String) -> Result<Vec<renaming::Edit>, String> {
    renaming::rename(&note, cursor, &new_name)
}

/// The "/" menu's commands for a note format.
#[tauri::command]
pub fn slash_commands(format: NoteFormat) -> Vec<slash::SlashCommand> {
    slash::slash_commands(format)
}

/// A table's cells, as the table editor shows them.
#[tauri::command]
pub fn read_table(block: String) -> Result<tables::TableCells, String> {
    tables::read_table(&block)
}

/// A table's size, header, caption, and the cell the cursor is in (cursor counted like the editor).
#[tauri::command]
pub fn table_info(block: String, cursor: usize) -> Result<tables::TableInfo, String> {
    tables::table_info(&block, cursor)
}

/// The table with one change made (a row, a column, the header, the caption), and where the cursor goes.
#[tauri::command]
pub fn edit_table(block: String, cursor: usize, action: tables::TableAction) -> Result<tables::EditedTable, String> {
    tables::edit_table(&block, cursor, action)
}
