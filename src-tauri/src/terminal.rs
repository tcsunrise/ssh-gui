//! Open an interactive `ssh <alias>` session in Windows Terminal.

use std::process::Command;

/// Aliases are passed as process arguments; keep them to characters that
/// neither `wt.exe` (`;` separates commands) nor ssh treat specially.
pub(crate) fn is_safe_alias(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-@:".contains(c))
}

#[tauri::command]
pub async fn open_terminal(name: String) -> Result<(), String> {
    if !is_safe_alias(&name) {
        return Err(format!("Cannot connect to \"{name}\": only plain aliases are supported"));
    }
    spawn(&name)
}

#[cfg(windows)]
fn spawn(name: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

    let wt = Command::new("wt.exe").args(["new-tab", "--title", name, "ssh", name]).spawn();
    if wt.is_ok() {
        return Ok(());
    }
    // Windows Terminal not installed: fall back to a plain console window
    Command::new("ssh")
        .arg(name)
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open a terminal: {e}"))
}

#[cfg(not(windows))]
fn spawn(_name: &str) -> Result<(), String> {
    Err("Opening a terminal is only supported on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_aliases() {
        assert!(is_safe_alias("zk-10.0.0.1"));
        assert!(!is_safe_alias("web;calc"));
        assert!(!is_safe_alias("web *"));
        assert!(!is_safe_alias("-oProxyCommand=x"));
    }
}
