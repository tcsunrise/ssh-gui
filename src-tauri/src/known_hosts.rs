//! Viewing and pruning `~/.ssh/known_hosts`.

use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Serialize, PartialEq)]
pub struct KnownHost {
    /// The full original line, used as the identity when removing
    pub line: String,
    /// Host patterns (e.g. `[10.0.0.1]:2222`), or empty when hashed
    pub hosts: Vec<String>,
    pub hashed: bool,
    pub key_type: String,
    /// Leading marker such as `@cert-authority` or `@revoked`
    pub marker: Option<String>,
}

fn known_hosts_path() -> Result<PathBuf, String> {
    dirs::home_dir()
        .map(|h| h.join(".ssh").join("known_hosts"))
        .ok_or_else(|| "Home directory not found".to_string())
}

fn parse_line(line: &str) -> Option<KnownHost> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let mut parts = trimmed.split_whitespace();
    let mut first = parts.next()?;
    let marker = if first.starts_with('@') {
        let m = first.to_string();
        first = parts.next()?;
        Some(m)
    } else {
        None
    };
    let hashed = first.starts_with("|1|");
    Some(KnownHost {
        line: line.to_string(),
        hosts: if hashed { Vec::new() } else { first.split(',').map(String::from).collect() },
        hashed,
        key_type: parts.next().unwrap_or_default().to_string(),
        marker,
    })
}

/// Drop every line whose text is in `remove`; returns the new content and how many lines went
fn prune(content: &str, remove: &HashSet<String>) -> (String, usize) {
    let mut out = String::new();
    let mut removed = 0;
    for line in content.lines() {
        if remove.contains(line) {
            removed += 1;
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    (out, removed)
}

#[tauri::command]
pub async fn list_known_hosts() -> Result<Vec<KnownHost>, String> {
    let path = known_hosts_path()?;
    match fs::read_to_string(&path) {
        Ok(content) => Ok(content.lines().filter_map(parse_line).collect()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Failed to read {}: {e}", path.display())),
    }
}

/// Remove the given lines; the previous file is kept as `known_hosts.bak`
#[tauri::command]
pub async fn remove_known_hosts(lines: Vec<String>) -> Result<usize, String> {
    let path = known_hosts_path()?;
    let content = fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    let (pruned, removed) = prune(&content, &lines.into_iter().collect());
    if removed == 0 {
        return Ok(0);
    }
    fs::copy(&path, path.with_extension("bak")).map_err(|e| format!("Backup failed: {e}"))?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, pruned).map_err(|e| format!("Write failed: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Write failed: {e}"))?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\
[10.0.0.1]:2222,web ssh-ed25519 AAAA1
# comment
|1|abc=|def= ssh-rsa AAAA2
@cert-authority *.corp ecdsa-sha2-nistp256 AAAA3
";

    #[test]
    fn parses_plain_hashed_and_marked_lines() {
        let entries: Vec<_> = SAMPLE.lines().filter_map(parse_line).collect();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].hosts, vec!["[10.0.0.1]:2222", "web"]);
        assert!(entries[1].hashed && entries[1].hosts.is_empty());
        assert_eq!(entries[2].marker.as_deref(), Some("@cert-authority"));
        assert_eq!(entries[2].key_type, "ecdsa-sha2-nistp256");
    }

    #[test]
    fn prune_removes_only_selected_lines() {
        let remove = HashSet::from(["|1|abc=|def= ssh-rsa AAAA2".to_string()]);
        let (out, removed) = prune(SAMPLE, &remove);
        assert_eq!(removed, 1);
        assert!(!out.contains("AAAA2"));
        assert!(out.contains("# comment") && out.contains("AAAA1") && out.contains("AAAA3"));
    }
}
