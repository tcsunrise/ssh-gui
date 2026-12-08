//! Key management in `~/.ssh`; fingerprints and generation use the system `ssh-keygen`.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Serialize)]
pub struct KeyInfo {
    pub name: String,
    pub path: String,
    pub key_type: String,
    pub fingerprint: String,
    pub comment: String,
}

fn ssh_dir() -> Result<PathBuf, String> {
    dirs::home_dir()
        .map(|h| h.join(".ssh"))
        .ok_or_else(|| "Home directory not found".to_string())
}

/// Only files directly inside `~/.ssh` may be touched
fn checked_path(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if path.parent() != Some(ssh_dir()?.as_path()) {
        return Err("Only keys inside ~/.ssh can be managed".into());
    }
    Ok(path)
}

fn pub_path(private: &Path) -> PathBuf {
    let mut s = private.as_os_str().to_owned();
    s.push(".pub");
    PathBuf::from(s)
}

fn ssh_keygen() -> Command {
    let mut cmd = Command::new("ssh-keygen");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn fingerprint(pub_file: &Path) -> String {
    ssh_keygen()
        .arg("-lf")
        .arg(pub_file)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8_lossy(&o.stdout).split_whitespace().nth(1).map(String::from))
        .unwrap_or_default()
}

fn key_type(algo: &str) -> String {
    match algo {
        "ssh-ed25519" => "ED25519".into(),
        "ssh-rsa" => "RSA".into(),
        a if a.starts_with("ecdsa-") => "ECDSA".into(),
        a => a.into(),
    }
}

#[tauri::command]
pub async fn list_keys() -> Result<Vec<KeyInfo>, String> {
    let dir = ssh_dir()?;
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };

    let mut keys: Vec<KeyInfo> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "pub"))
        .filter_map(|pub_file| {
            let private = pub_file.with_extension("");
            if !private.is_file() {
                return None;
            }
            let content = fs::read_to_string(&pub_file).ok()?;
            let mut parts = content.split_whitespace();
            let algo = parts.next()?;
            let comment = parts.skip(1).collect::<Vec<_>>().join(" ");
            Some(KeyInfo {
                name: private.file_name()?.to_string_lossy().into_owned(),
                path: private.to_string_lossy().into_owned(),
                key_type: key_type(algo),
                fingerprint: fingerprint(&pub_file),
                comment,
            })
        })
        .collect();
    keys.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(keys)
}

#[tauri::command]
pub async fn generate_key(
    key_type: String,
    name: String,
    comment: String,
    passphrase: String,
) -> Result<(), String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
        return Err("Invalid file name".into());
    }
    if !["ed25519", "rsa", "ecdsa"].contains(&key_type.as_str()) {
        return Err(format!("Unsupported key type: {key_type}"));
    }

    let dir = ssh_dir()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&name);
    if path.exists() || pub_path(&path).exists() {
        return Err(format!("{} already exists", path.display()));
    }

    let mut cmd = ssh_keygen();
    cmd.args(["-q", "-t", &key_type, "-N", &passphrase, "-C", &comment, "-f"]).arg(&path);
    if key_type == "rsa" {
        cmd.args(["-b", "4096"]);
    }
    let output = cmd.output().map_err(|e| format!("Failed to run ssh-keygen: {e}"))?;
    if !output.status.success() {
        return Err(format!("ssh-keygen failed: {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(())
}

/// The single `<type> <base64> [comment]` line of the public key next to `path`
pub(crate) fn public_key_line(path: &str) -> Result<String, String> {
    let path = checked_path(path)?;
    let content = fs::read_to_string(pub_path(&path)).map_err(|e| format!("Failed to read public key: {e}"))?;
    let line = content.trim();
    if line.is_empty() || line.contains(['\n', '\r']) || line.split_whitespace().count() < 2 {
        return Err("The public key file is not a single valid key line".into());
    }
    Ok(line.to_string())
}

#[tauri::command]
pub async fn read_public_key(path: String) -> Result<String, String> {
    public_key_line(&path)
}

#[tauri::command]
pub async fn delete_key(path: String) -> Result<(), String> {
    let path = checked_path(&path)?;
    fs::remove_file(&path).map_err(|e| format!("Failed to delete private key: {e}"))?;
    let _ = fs::remove_file(pub_path(&path));
    Ok(())
}
