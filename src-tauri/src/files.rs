//! Read-only access to the files under `~/.ssh` that the app manages.

use serde::Serialize;
use std::fs;
use std::path::PathBuf;

/// Only these files can be viewed; the page never passes a raw path
const ALLOWED: &[&str] = &["config", "known_hosts"];

#[derive(Debug, Serialize)]
pub struct FileContent {
    pub path: String,
    pub exists: bool,
    pub content: String,
}

fn resolve(name: &str) -> Result<PathBuf, String> {
    if !ALLOWED.contains(&name) {
        return Err(format!("Unknown file: {name}"));
    }
    dirs::home_dir()
        .map(|h| h.join(".ssh").join(name))
        .ok_or_else(|| "Home directory not found".to_string())
}

#[tauri::command]
pub async fn read_ssh_file(name: String) -> Result<FileContent, String> {
    let path = resolve(&name)?;
    let display = path.to_string_lossy().into_owned();
    match fs::read_to_string(&path) {
        Ok(content) => Ok(FileContent { path: display, exists: true, content }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Ok(FileContent { path: display, exists: false, content: String::new() })
        }
        Err(e) => Err(format!("Failed to read {display}: {e}")),
    }
}

/// Open the containing folder, selecting the file when it exists
#[tauri::command]
pub async fn reveal_ssh_file(name: String) -> Result<(), String> {
    let path = resolve(&name)?;
    reveal(&path)
}

#[cfg(windows)]
fn reveal(path: &std::path::Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let mut cmd = Command::new("explorer.exe");
    if path.exists() {
        // explorer needs `/select,"path"` as one unquoted token
        cmd.raw_arg(format!("/select,\"{}\"", path.display()));
    } else {
        cmd.arg(path.parent().ok_or("Invalid path")?);
    }
    // explorer.exe returns a non-zero code even on success, so only spawn errors count
    cmd.spawn().map(|_| ()).map_err(|e| format!("Failed to open folder: {e}"))
}

#[cfg(not(windows))]
fn reveal(_path: &std::path::Path) -> Result<(), String> {
    Err("Opening folders is only supported on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allowed_files_resolve() {
        assert!(resolve("config").is_ok());
        assert!(resolve("known_hosts").is_ok());
        assert!(resolve("id_ed25519").is_err());
        assert!(resolve("../secret").is_err());
    }
}
