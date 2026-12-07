//! Spec: reading any file in the workspace as text, for the text view (files the app has no view
//! of its own for: code, logs, LaTeX, BibTeX, files with no extension…). A file that isn't text
//! (a zip, a program, a Word document) is said to be so rather than read, and any size is read whole.

use std::fs;
use tempfile::TempDir;
use typei_lib::notes::{read_text_file, NoteError};
use typei_lib::workspace::open_folder;

fn workspace_with(files: &[(&str, &[u8])]) -> TempDir {
    let folder = TempDir::new().unwrap();
    open_folder(folder.path()).unwrap();
    for (file, contents) in files {
        let path = folder.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }
    folder
}

mod a_text_file {
    use super::*;

    #[test]
    fn is_read_as_it_is_written_whatever_its_extension() {
        let workspace = workspace_with(&[("scripts/plot.py", b"import numpy\n\nprint(1)\n"), ("refs.bib", b"@article{a,}\n")]);

        assert_eq!(read_text_file(workspace.path(), "scripts/plot.py").unwrap(), Some("import numpy\n\nprint(1)\n".into()));
        assert_eq!(read_text_file(workspace.path(), "refs.bib").unwrap(), Some("@article{a,}\n".into()));
    }

    #[test]
    fn with_no_extension_is_read_too() {
        let workspace = workspace_with(&[("Makefile", b"all:\n\ttypst compile")]);

        assert_eq!(read_text_file(workspace.path(), "Makefile").unwrap(), Some("all:\n\ttypst compile".into()));
    }

    #[test]
    fn that_is_empty_is_text() {
        let workspace = workspace_with(&[("empty.log", b"")]);

        assert_eq!(read_text_file(workspace.path(), "empty.log").unwrap(), Some(String::new()));
    }

    #[test]
    fn keeps_letters_of_any_language() {
        let workspace = workspace_with(&[("notes.txt", "Árbol, 木, λ\n".as_bytes())]);

        assert_eq!(read_text_file(workspace.path(), "notes.txt").unwrap(), Some("Árbol, 木, λ\n".into()));
    }

    #[test]
    fn of_any_size_is_read_whole() {
        let big = "a line of a long log\n".repeat(500_000);
        let workspace = workspace_with(&[("big.log", big.as_bytes())]);

        assert_eq!(read_text_file(workspace.path(), "big.log").unwrap().map(|text| text.len()), Some(big.len()));
    }
}

mod a_file_that_isnt_text {
    use super::*;

    #[test]
    fn with_null_bytes_is_said_not_to_be_text() {
        let workspace = workspace_with(&[("archive.zip", b"PK\x03\x04\x00\x00\x08\x00")]);

        assert_eq!(read_text_file(workspace.path(), "archive.zip").unwrap(), None);
    }

    #[test]
    fn that_isnt_utf8_is_said_not_to_be_text() {
        let workspace = workspace_with(&[("picture.raw", b"\xff\xd8\xff\xe0 some bytes")]);

        assert_eq!(read_text_file(workspace.path(), "picture.raw").unwrap(), None);
    }
}

mod a_file_that_cant_be_read {
    use super::*;

    #[test]
    fn missing_is_not_found() {
        let workspace = workspace_with(&[]);

        assert!(matches!(read_text_file(workspace.path(), "gone.py"), Err(NoteError::NotFound)));
    }

    #[test]
    fn outside_the_workspace_is_not_read() {
        let workspace = workspace_with(&[]);

        assert!(matches!(read_text_file(workspace.path(), "../secret.txt"), Err(NoteError::NotFound)));
    }
}
