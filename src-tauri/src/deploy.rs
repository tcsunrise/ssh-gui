//! Append a public key to `~/.ssh/authorized_keys` on a remote host, logging in
//! with a password (what `ssh-copy-id` does).
//!
//! The system `ssh` is used so `~/.ssh/config` (ports, ProxyJump, ...) and
//! `known_hosts` keep working. The password reaches ssh through `SSH_ASKPASS`,
//! pointed at this executable, which then prints it and exits (see [`handle_askpass`]).

use serde::Serialize;
use std::io::Write;
use std::process::{Command, Stdio};

use crate::keys;
use crate::terminal::is_safe_alias;

const ASKPASS_FLAG: &str = "SSH_GUI_ASKPASS";
const PASSWORD_VAR: &str = "SSH_GUI_PASSWORD";

/// Remote script run under `sh`; the key arrives on stdin so it is never quoted into the command.
/// It must not contain single quotes because it is wrapped in `sh -c '...'`.
const REMOTE_SCRIPT: &str = concat!(
    "umask 077; ",
    "mkdir -p \"$HOME/.ssh\" || exit 1; ",
    "f=\"$HOME/.ssh/authorized_keys\"; ",
    "IFS= read -r k || exit 1; ",
    "touch \"$f\" || exit 1; ",
    "if grep -qxF \"$k\" \"$f\"; then echo SSHGUI_EXISTS; exit 0; fi; ",
    "if [ -s \"$f\" ] && [ -n \"$(tail -c 1 \"$f\")\" ]; then echo >> \"$f\"; fi; ",
    "printf \"%s\\n\" \"$k\" >> \"$f\" && chmod 700 \"$HOME/.ssh\" && chmod 600 \"$f\" && echo SSHGUI_ADDED",
);

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum DeployOutcome {
    Added,
    Exists,
}

/// When ssh launches this executable as its askpass helper, answer and exit
/// before the GUI starts. Must run first thing in `main`.
pub fn handle_askpass() {
    if std::env::var_os(ASKPASS_FLAG).is_none() {
        return;
    }
    let prompt = std::env::args().nth(1).unwrap_or_default();
    // Host keys are handled by StrictHostKeyChecking=accept-new; never confirm one from here
    let answer = if prompt.contains("(yes/no") {
        "no".to_string()
    } else {
        std::env::var(PASSWORD_VAR).unwrap_or_default()
    };
    println!("{answer}");
    std::process::exit(0);
}

fn is_safe_user(user: &str) -> bool {
    !user.is_empty() && !user.starts_with('-') && !user.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Turn ssh's stderr into a short, readable reason
fn failure_reason(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("Warning: Permanently added"))
        .collect();
    let text = lines.join(" ");
    if text.contains("Permission denied") {
        "Authentication failed (wrong user or password?)".into()
    } else if text.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") || text.contains("Host key verification failed") {
        "Host key mismatch; check known_hosts".into()
    } else if let Some(last) = lines.last() {
        last.to_string()
    } else {
        "ssh exited with an error".into()
    }
}

fn parse_outcome(stdout: &str) -> Option<DeployOutcome> {
    if stdout.contains("SSHGUI_ADDED") {
        Some(DeployOutcome::Added)
    } else if stdout.contains("SSHGUI_EXISTS") {
        Some(DeployOutcome::Exists)
    } else {
        None
    }
}

fn run_ssh(host: &str, user: Option<&str>, password: &str, key_line: &str) -> Result<DeployOutcome, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Cannot locate askpass helper: {e}"))?;

    let mut cmd = Command::new("ssh");
    cmd.args([
        "-T",
        "-o", "BatchMode=no",
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", "PreferredAuthentications=keyboard-interactive,password",
        "-o", "NumberOfPasswordPrompts=1",
        "-o", "ConnectTimeout=10",
        "-o", "ServerAliveInterval=5",
        "-o", "ServerAliveCountMax=2",
    ]);
    if let Some(user) = user {
        cmd.args(["-l", user]);
    }
    cmd.arg("--")
        .arg(host)
        .arg(format!("sh -c '{REMOTE_SCRIPT}'"))
        .env("SSH_ASKPASS", exe)
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env("DISPLAY", std::env::var("DISPLAY").unwrap_or_else(|_| ":0".into()))
        .env(ASKPASS_FLAG, "1")
        .env(PASSWORD_VAR, password)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| format!("Failed to run ssh: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        // A failed write shows up as a missing marker below
        let _ = writeln!(stdin, "{key_line}");
    }
    let output = child.wait_with_output().map_err(|e| format!("ssh failed: {e}"))?;

    match parse_outcome(&String::from_utf8_lossy(&output.stdout)) {
        Some(outcome) if output.status.success() => Ok(outcome),
        _ => Err(failure_reason(&String::from_utf8_lossy(&output.stderr))),
    }
}

/// Deploy one public key to one host. `user` overrides the host's configured User.
#[tauri::command]
pub async fn deploy_key(
    host: String,
    key_path: String,
    user: Option<String>,
    password: String,
) -> Result<DeployOutcome, String> {
    if !is_safe_alias(&host) {
        return Err(format!("Cannot connect to \"{host}\": only plain aliases are supported"));
    }
    let user = user.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
    if user.as_deref().is_some_and(|u| !is_safe_user(u)) {
        return Err("Invalid user name".into());
    }
    if password.is_empty() {
        return Err("Password is required".into());
    }
    let key_line = keys::public_key_line(&key_path)?;

    tauri::async_runtime::spawn_blocking(move || run_ssh(&host, user.as_deref(), &password, &key_line))
        .await
        .map_err(|e| format!("Deploy task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_script_fits_in_single_quotes() {
        assert!(!REMOTE_SCRIPT.contains('\''));
    }

    #[test]
    fn parses_markers() {
        assert_eq!(parse_outcome("motd\nSSHGUI_ADDED\n"), Some(DeployOutcome::Added));
        assert_eq!(parse_outcome("SSHGUI_EXISTS"), Some(DeployOutcome::Exists));
        assert_eq!(parse_outcome(""), None);
    }

    #[test]
    fn explains_common_failures() {
        assert!(failure_reason("tc@10.0.0.1: Permission denied (password).").starts_with("Authentication failed"));
        assert_eq!(
            failure_reason("ssh: connect to host 10.0.0.9 port 22: Connection timed out\r\n"),
            "ssh: connect to host 10.0.0.9 port 22: Connection timed out"
        );
    }

    #[test]
    fn rejects_unsafe_users() {
        assert!(is_safe_user("root"));
        assert!(!is_safe_user("-oProxyCommand=x"));
        assert!(!is_safe_user("a b"));
    }
}
