//! Reading a data file (CSV, TSV, JSON, YAML, TOML, XML) for the data viewer, the way a note reads
//! it: with Typst's own `csv()`, `json()`… (see tests/data_viewer.rs). So what the viewer shows is
//! what a note gets, and a file Typst can't read is explained in Typst's words.
//!
//! (The window has the same list of extensions, in src/workspace/layout.ts, to know which files
//! open in the viewer, and in src/editor/dataCode.ts, to write the code that reads them.)

use crate::typst_world::{evict_cache, readable, NoteWorld};
use serde::Serialize;
use std::path::Path;
use typst::foundations::{Label, Repr, Value};
use typst::introspection::{Introspector, MetadataElem};
use typst::utils::PicoStr;
use typst_layout::PagedDocument;

/// At most this many items of a list are given (the first ones): a file with many rows isn't
/// sent to the window whole.
pub const SHOWN_ITEMS: usize = 1000;

/// A value as Typst reads it from a data file.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum DataValue {
    None,
    Boolean { value: bool },
    Integer { value: i64 },
    Float { value: f64 },
    String { value: String },
    /// The first `SHOWN_ITEMS` items, and how many there are.
    Array { items: Vec<DataValue>, total: usize },
    /// Its keys in order.
    Dictionary { entries: Vec<(String, DataValue)> },
    /// Anything else, as Typst writes it.
    Other { repr: String },
}

/// The Typst function reading a file (by its extension), if it's a data file.
pub fn typst_function(file: &str) -> Option<&'static str> {
    let (_, extension) = file.rsplit_once('.')?;
    Some(match extension.to_lowercase().as_str() {
        "csv" | "tsv" => "csv",
        "json" => "json",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "xml" => "xml",
        _ => return None,
    })
}

/// A data file in the workspace (its path relative to it), read as Typst reads it.
pub fn read_data(workspace: &Path, file: &str) -> Result<DataValue, String> {
    read_value(workspace, file).map(|value| convert(&value))
}

/// A CSV or TSV file's rows, all of them, for the viewer's table: as bytes rather than JSON, so a
/// big file arrives quickly (see tests/data_viewer.rs). Little-endian 32-bit numbers: how many
/// rows; how many cells each row has; where each cell ends in the text (in UTF-16 code units, like
/// the window counts); then all the cells' text, one after another, in UTF-8.
pub fn read_table(workspace: &Path, file: &str) -> Result<Vec<u8>, String> {
    let lower = file.to_lowercase();
    if !lower.ends_with(".csv") && !lower.ends_with(".tsv") {
        let name = file.rsplit('/').next().unwrap_or(file);
        return Err(format!("“{name}” isn’t a CSV or TSV file."));
    }
    let Value::Array(rows) = read_value(workspace, file)? else { return Err("Typst didn’t read it as rows.".into()) };
    let mut lengths = Vec::with_capacity(rows.len());
    let mut ends = Vec::new();
    let mut text = String::new();
    let mut at: u32 = 0;
    for row in rows.iter() {
        let Value::Array(cells) = row else { return Err("Typst didn’t read it as rows.".into()) };
        lengths.push(cells.len() as u32);
        for cell in cells.iter() {
            let Value::Str(cell) = cell else { return Err("Typst didn’t read it as text.".into()) };
            text.push_str(cell);
            at += cell.chars().map(|c| c.len_utf16() as u32).sum::<u32>();
            ends.push(at);
        }
    }
    let mut bytes = Vec::with_capacity((1 + lengths.len() + ends.len()) * 4 + text.len());
    bytes.extend_from_slice(&(lengths.len() as u32).to_le_bytes());
    for number in lengths.iter().chain(&ends) {
        bytes.extend_from_slice(&number.to_le_bytes());
    }
    bytes.extend_from_slice(text.as_bytes());
    Ok(bytes)
}

/// A data file read by Typst.
fn read_value(workspace: &Path, file: &str) -> Result<Value, String> {
    let name = file.rsplit('/').next().unwrap_or(file);
    let function = typst_function(file).ok_or_else(|| format!("“{name}” isn’t a data file Typst can read."))?;
    let folder = file.rsplit_once('/').map(|(folder, _)| format!("{folder}/")).unwrap_or_default();
    let tab = if file.to_lowercase().ends_with(".tsv") { ", delimiter: \"\\t\"" } else { "" };
    // Read from a note beside the file (it isn't really there), so its name is all the path needed.
    let code = format!("#metadata({function}({}{tab})) <{LABEL}>", typst_string(name));
    let world = NoteWorld::at(code, workspace, &format!("{folder}.data-viewer.typ"));
    let compiled = typst::compile::<PagedDocument>(&world);
    evict_cache();
    let document = compiled.output.map_err(|errors| match errors.first() {
        Some(error) => readable(&error.message),
        None => format!("Typst couldn’t read “{name}”."),
    })?;
    let label = Label::new(PicoStr::intern(LABEL)).ok_or("No label.")?;
    let content = document.introspector().query_label(label).map_err(|e| readable(e.as_str()))?;
    let metadata = content.to_packed::<MetadataElem>().ok_or_else(|| format!("Typst couldn’t read “{name}”."))?;
    Ok(metadata.value.clone())
}

const LABEL: &str = "marginalia-data";

/// Text as a Typst string, whatever is in it.
fn typst_string(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

fn convert(value: &Value) -> DataValue {
    match value {
        Value::None => DataValue::None,
        Value::Bool(value) => DataValue::Boolean { value: *value },
        Value::Int(value) => DataValue::Integer { value: *value },
        Value::Float(value) => DataValue::Float { value: *value },
        Value::Str(value) => DataValue::String { value: value.to_string() },
        Value::Array(array) => DataValue::Array { total: array.len(), items: array.iter().take(SHOWN_ITEMS).map(convert).collect() },
        Value::Dict(dict) => DataValue::Dictionary { entries: dict.iter().map(|(key, value)| (key.to_string(), convert(value))).collect() },
        other => DataValue::Other { repr: other.repr().to_string() },
    }
}
