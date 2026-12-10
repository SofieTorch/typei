//! Opening the workspace, a folder or a file in VS Code (see tests/opening_in_vscode.rs): with
//! its `code` command, found on the PATH or where VS Code puts it when installed.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

/// The name of VS Code's command.
#[cfg(windows)]
pub const COMMAND: &str = "code.cmd";
#[cfg(not(windows))]
pub const COMMAND: &str = "code";

/// VS Code's command, if it's on this computer: on the PATH (`search_path`), else in one of the
/// places it's installed in.
pub fn find_code(search_path: Option<&OsStr>, installed: &[PathBuf]) -> Option<PathBuf> {
    let on_path = search_path.into_iter().flat_map(std::env::split_paths).map(|folder| folder.join(COMMAND));
    on_path.chain(installed.iter().cloned()).find(|command| runnable(command))
}

/// VS Code's command, if it's on this computer.
pub fn code() -> Option<PathBuf> {
    find_code(std::env::var_os("PATH").as_deref(), &install_places())
}

fn runnable(command: &Path) -> bool {
    let Ok(metadata) = command.metadata() else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    metadata.is_file()
}

/// Where VS Code's command is when it's installed, on this system (for when it isn't on the PATH,
/// as for an app opened from a Mac's Finder, which doesn't get the shell's PATH).
pub fn install_places() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let mut places = Vec::new();
    if cfg!(target_os = "macos") {
        let app = Path::new("Visual Studio Code.app/Contents/Resources/app/bin").join(COMMAND);
        places.push(Path::new("/Applications").join(&app));
        places.extend(home.map(|home| home.join("Applications").join(&app)));
        places.push(Path::new("/usr/local/bin").join(COMMAND));
        places.push(Path::new("/opt/homebrew/bin").join(COMMAND));
    } else if cfg!(windows) {
        let bin = Path::new("Microsoft VS Code/bin").join(COMMAND);
        places.extend(std::env::var_os("LOCALAPPDATA").map(|local| PathBuf::from(local).join("Programs").join(&bin)));
        for programs in ["ProgramFiles", "ProgramFiles(x86)"] {
            places.extend(std::env::var_os(programs).map(|programs| PathBuf::from(programs).join(&bin)));
        }
    } else {
        // (The usual packages, Snap's, and Flatpak's, which is run by its own name.)
        for folder in ["/usr/bin", "/usr/local/bin", "/usr/share/code/bin", "/snap/bin"] {
            places.push(Path::new(folder).join(COMMAND));
        }
        places.push(PathBuf::from("/var/lib/flatpak/exports/bin/com.visualstudio.code"));
        places.extend(home.map(|home| home.join(".local/share/flatpak/exports/bin/com.visualstudio.code")));
    }
    places
}

/// What to open for a path in the workspace: "" is the whole workspace; else the folder or file,
/// if it's there.
pub fn checked_target(workspace: &Path, path: &str) -> Result<PathBuf, String> {
    if path.is_empty() {
        return Ok(workspace.to_path_buf());
    }
    let relative = Path::new(path);
    let target = workspace.join(relative);
    if relative.components().all(|c| matches!(c, Component::Normal(_))) && target.exists() {
        Ok(target)
    } else {
        Err(format!("\"{}\" isn't in the workspace.", path.rsplit('/').next().unwrap_or(path)))
    }
}

/// Opens a folder or file in VS Code, with its command.
pub fn open(code: &Path, target: &Path) -> Result<(), String> {
    let mut command = Command::new(code);
    command.arg(target);
    #[cfg(windows)]
    {
        // (`code.cmd` is a batch file: without this, a console window flashes up.)
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| format!("VS Code couldn't be started: {e}"))?;
    // (It hands the path to VS Code and quits: waited for, so it doesn't linger.)
    std::thread::spawn(move || child.wait());
    Ok(())
}
