//! What the Typst compiler can see while drawing a note or its maths.

use std::path::PathBuf;
use std::sync::OnceLock;
use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst_kit::fonts::FontStore;
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};

/// Typst's messages start in lowercase ("unclosed delimiter"): make them a sentence.
pub fn readable(message: &str) -> String {
    let mut chars = message.chars();
    let first = chars.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
    format!("{first}{}.", chars.as_str().trim_end_matches('.'))
}

/// Drops stale entries from Typst's global memoization cache so repeated compiles don't grow RAM
/// without bound while recent edits still benefit from incremental caching.
pub fn evict_cache() {
    comemo::evict(10);
}

/// Everything the compiler can see: one note's text, the standard library and the fonts (the
/// ones that come with Typst, then the computer's own). A note in a workspace can read the
/// workspace's files too (like its images), with paths from the note's folder; nothing outside
/// it, and no packages, so a note can't reach anything else on the computer.
pub struct NoteWorld {
    source: Source,
    /// The workspace's folder, when the note is in one.
    root: Option<PathBuf>,
}

struct Shared {
    library: LazyHash<Library>,
    fonts: FontStore,
}

/// Loading the fonts and the library takes a moment, so it's done once for the whole app.
/// The computer's fonts are only found here, and each one is only read when a note uses it.
fn shared() -> &'static Shared {
    static SHARED: OnceLock<Shared> = OnceLock::new();
    SHARED.get_or_init(|| {
        let mut fonts = FontStore::new();
        fonts.extend(typst_kit::fonts::embedded());
        fonts.extend(typst_kit::fonts::system());
        Shared { library: LazyHash::new(Library::default()), fonts }
    })
}

/// The names of all fonts a note can use, once each, in alphabetical order.
pub fn font_families() -> Vec<String> {
    let mut names: Vec<String> =
        shared().fonts.book().families().map(|(name, _)| name.to_string()).collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    names
}

impl NoteWorld {
    pub fn new(text: String) -> Self {
        Self { source: Source::detached(text), root: None }
    }

    /// A note at a path in a workspace (relative to its folder): it can use the workspace's files.
    pub fn at(text: String, workspace: &std::path::Path, note: &str) -> Self {
        match VirtualPath::new(note) {
            Ok(path) => {
                let id = RootedPath::new(VirtualRoot::Project, path).intern();
                Self { source: Source::new(id, text), root: Some(workspace.to_path_buf()) }
            }
            Err(_) => Self::new(text),
        }
    }

    /// A workspace file Typst asks for, as a real path (never outside the workspace).
    fn real_path(&self, id: FileId) -> FileResult<PathBuf> {
        let root = self.root.as_ref().ok_or(FileError::AccessDenied)?;
        if !matches!(id.root(), VirtualRoot::Project) {
            return Err(FileError::AccessDenied);
        }
        id.vpath().realize(root).map_err(|_| FileError::AccessDenied)
    }
}

impl World for NoteWorld {
    fn library(&self) -> &LazyHash<Library> {
        &shared().library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        shared().fonts.book()
    }

    fn main(&self) -> FileId {
        self.source.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.source.id() {
            return Ok(self.source.clone());
        }
        let path = self.real_path(id)?;
        let text = std::fs::read_to_string(&path).map_err(|e| FileError::from_io(e, &path))?;
        Ok(Source::new(id, text))
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        let path = self.real_path(id)?;
        let bytes = std::fs::read(&path).map_err(|e| FileError::from_io(e, &path))?;
        Ok(Bytes::new(bytes))
    }

    fn font(&self, index: usize) -> Option<Font> {
        shared().fonts.font(index)
    }

    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        None
    }
}

impl NoteWorld {
    pub fn source_text(&self) -> &Source {
        &self.source
    }
}

/// Lets Typst's editor helpers (like finding the text behind a click) use this world.
impl typst_ide::IdeWorld for NoteWorld {
    fn upcast(&self) -> &dyn World {
        self
    }

    /// The workspace's files (not hidden ones), so Typst can suggest them: CSV files inside
    /// `csv("…")`, Typst files after `#import`, and so on.
    fn files(&self) -> Vec<FileId> {
        let Some(root) = &self.root else { return vec![] };
        let mut paths = vec![];
        if let Ok(entries) = crate::files::list_files(root) {
            collect_files(&entries, &mut paths);
        }
        paths
            .into_iter()
            .filter_map(|path| VirtualPath::new(&path).ok())
            .map(|path| RootedPath::new(VirtualRoot::Project, path).intern())
            .collect()
    }
}

fn collect_files(entries: &[crate::files::FileEntry], paths: &mut Vec<String>) {
    for entry in entries {
        match entry.kind {
            crate::files::EntryKind::File => paths.push(entry.path.clone()),
            crate::files::EntryKind::Folder => collect_files(&entry.children, paths),
        }
    }
}
