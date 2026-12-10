//! Spec: opening the workspace, a folder or a file in VS Code (a setting for developers, off at
//! first). VS Code is found by its `code` command: on the PATH, or where VS Code puts it when
//! installed (on a Mac, an app opened from the Finder doesn't get the shell's PATH, so the app's
//! own copy is looked for too). Only what's in the workspace can be opened.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;
use typei_lib::vscode::*;
use typei_lib::workspace::open_folder;

/// A `code` command (an empty script) in the folder.
fn command_in(folder: &Path) -> PathBuf {
    fs::create_dir_all(folder).unwrap();
    let code = folder.join(COMMAND);
    fs::write(&code, "").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&code, fs::Permissions::from_mode(0o755)).unwrap();
    }
    code
}

fn search_path(folders: &[&Path]) -> OsString {
    std::env::join_paths(folders).unwrap()
}

mod finding_vs_code {
    use super::*;

    #[test]
    fn its_command_on_the_path_is_found() {
        let dir = TempDir::new().unwrap();
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        let code = command_in(&dir.path().join("bin"));

        let found = find_code(Some(&search_path(&[&elsewhere, &dir.path().join("bin")])), &[]);

        assert_eq!(found, Some(code));
    }

    #[test]
    fn where_it_is_installed_is_looked_at_when_it_is_not_on_the_path() {
        let dir = TempDir::new().unwrap();
        let empty = dir.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        let code = command_in(&dir.path().join("Visual Studio Code.app/Contents/Resources/app/bin"));
        let missing = dir.path().join("Missing/bin").join(COMMAND);

        let found = find_code(Some(&search_path(&[&empty])), &[missing, code.clone()]);

        assert_eq!(found, Some(code));
    }

    #[test]
    fn the_command_on_the_path_comes_first() {
        let dir = TempDir::new().unwrap();
        let on_path = command_in(&dir.path().join("bin"));
        let installed = command_in(&dir.path().join("installed"));

        let found = find_code(Some(&search_path(&[&dir.path().join("bin")])), &[installed]);

        assert_eq!(found, Some(on_path));
    }

    #[test]
    fn without_it_nothing_is_found() {
        let dir = TempDir::new().unwrap();

        assert_eq!(find_code(Some(&search_path(&[dir.path()])), &[dir.path().join(COMMAND)]), None);
        assert_eq!(find_code(None, &[]), None);
    }

    #[test]
    fn a_folder_with_its_name_is_not_it() {
        let dir = TempDir::new().unwrap();
        fs::create_dir_all(dir.path().join(COMMAND)).unwrap();

        assert_eq!(find_code(Some(&search_path(&[dir.path()])), &[dir.path().join(COMMAND)]), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_with_its_name_that_cant_be_run_is_not_it() {
        let dir = TempDir::new().unwrap();
        fs::write(dir.path().join(COMMAND), "").unwrap();

        assert_eq!(find_code(Some(&search_path(&[dir.path()])), &[]), None);
    }

    #[test]
    fn the_places_it_is_installed_in_are_known_for_this_system() {
        assert!(!install_places().is_empty());
    }
}

mod what_is_opened {
    use super::*;

    fn workspace() -> TempDir {
        let workspace = TempDir::new().unwrap();
        open_folder(workspace.path()).unwrap();
        fs::create_dir_all(workspace.path().join("Drafts")).unwrap();
        fs::write(workspace.path().join("Drafts/Intro.typ"), "Hi.").unwrap();
        workspace
    }

    #[test]
    fn the_top_of_the_workspace_is_the_whole_workspace() {
        let workspace = workspace();

        assert_eq!(checked_target(workspace.path(), ""), Ok(workspace.path().to_path_buf()));
    }

    #[test]
    fn a_folder_is_that_folder() {
        let workspace = workspace();

        assert_eq!(checked_target(workspace.path(), "Drafts"), Ok(workspace.path().join("Drafts")));
    }

    #[test]
    fn a_file_is_that_file() {
        let workspace = workspace();

        assert_eq!(checked_target(workspace.path(), "Drafts/Intro.typ"), Ok(workspace.path().join("Drafts/Intro.typ")));
    }

    #[test]
    fn something_that_is_not_there_is_not_opened() {
        let workspace = workspace();

        assert!(checked_target(workspace.path(), "Drafts/Gone.typ").is_err());
    }

    #[test]
    fn nothing_outside_the_workspace_is_opened() {
        let workspace = workspace();
        let outside = workspace.path().parent().unwrap().to_string_lossy().to_string();

        for path in ["..", "../..", "Drafts/../..", "/", &outside] {
            assert!(checked_target(workspace.path(), path).is_err(), "{path}");
        }
    }
}
