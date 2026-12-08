//! Reading and writing `~/.ssh/config`.
//!
//! The file is split into blocks: `Host` blocks are parsed into [`HostEntry`],
//! everything else (leading global options, `Match` blocks) is kept verbatim.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct HostEntry {
    pub name: String,
    pub hostname: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
    /// Stored as a `# group: <name>` comment inside the block, invisible to ssh
    #[serde(default)]
    pub group: Option<String>,
    /// Unstructured options (including comments), kept in original order
    #[serde(default)]
    pub extra: Vec<(String, String)>,
}

#[derive(Debug, PartialEq)]
enum Block {
    Raw(String),
    Host(HostEntry),
}

/// Split a line into `(key, value)`, accepting both `Key Value` and `Key=Value`
fn split_line(line: &str) -> (&str, &str) {
    let line = line.trim();
    let end = line.find(|c: char| c.is_whitespace() || c == '=').unwrap_or(line.len());
    let (key, rest) = line.split_at(end);
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest).trim();
    (key, rest)
}

/// Recognise `group: name` (case-insensitive key) in the text after `#`
fn parse_group(comment: &str) -> Option<String> {
    let (key, value) = comment.trim().split_once(':')?;
    let value = value.trim();
    (key.trim().eq_ignore_ascii_case("group") && !value.is_empty()).then(|| value.to_string())
}

fn parse(content: &str) -> Vec<Block> {
    let mut blocks = Vec::new();
    let mut raw = String::new();
    let mut host: Option<HostEntry> = None;

    let flush = |blocks: &mut Vec<Block>, raw: &mut String, host: &mut Option<HostEntry>| {
        if let Some(h) = host.take() {
            blocks.push(Block::Host(h));
        }
        if !raw.is_empty() {
            blocks.push(Block::Raw(std::mem::take(raw)));
        }
    };

    for line in content.lines() {
        let trimmed = line.trim();
        let (key, value) = split_line(trimmed);

        if key.eq_ignore_ascii_case("Host") {
            flush(&mut blocks, &mut raw, &mut host);
            host = Some(HostEntry { name: value.to_string(), ..Default::default() });
            continue;
        }
        if key.eq_ignore_ascii_case("Match") {
            flush(&mut blocks, &mut raw, &mut host);
        }

        let Some(h) = host.as_mut() else {
            raw.push_str(line);
            raw.push('\n');
            continue;
        };

        if trimmed.is_empty() {
            continue;
        }
        if let Some(comment) = trimmed.strip_prefix('#') {
            match parse_group(comment) {
                Some(group) if h.group.is_none() => h.group = Some(group),
                _ => h.extra.push((trimmed.to_string(), String::new())),
            }
            continue;
        }

        let v = Some(value.to_string());
        match key.to_ascii_lowercase().as_str() {
            "hostname" if h.hostname.is_none() => h.hostname = v,
            "user" if h.user.is_none() => h.user = v,
            "port" if h.port.is_none() && value.parse::<u16>().is_ok() => h.port = value.parse().ok(),
            "identityfile" if h.identity_file.is_none() => h.identity_file = v,
            "proxyjump" if h.proxy_jump.is_none() => h.proxy_jump = v,
            _ => h.extra.push((key.to_string(), value.to_string())),
        }
    }
    flush(&mut blocks, &mut raw, &mut host);
    blocks
}

fn serialize(blocks: &[Block]) -> String {
    let mut out = String::new();
    for block in blocks {
        match block {
            Block::Raw(text) => out.push_str(text),
            Block::Host(h) => {
                out.push_str(&format!("Host {}\n", h.name));
                if let Some(group) = h.group.as_deref().map(str::trim).filter(|g| !g.is_empty()) {
                    out.push_str(&format!("    # group: {group}\n"));
                }
                let fields = [
                    ("HostName", h.hostname.clone()),
                    ("User", h.user.clone()),
                    ("Port", h.port.map(|p| p.to_string())),
                    ("IdentityFile", h.identity_file.clone()),
                    ("ProxyJump", h.proxy_jump.clone()),
                ];
                for (key, value) in fields {
                    if let Some(value) = value {
                        out.push_str(&format!("    {key} {value}\n"));
                    }
                }
                for (key, value) in &h.extra {
                    out.push_str(format!("    {key} {value}").trim_end());
                    out.push('\n');
                }
                out.push('\n');
            }
        }
    }
    out
}

fn config_path() -> Result<PathBuf, String> {
    dirs::home_dir()
        .map(|h| h.join(".ssh").join("config"))
        .ok_or_else(|| "Home directory not found".to_string())
}

fn load() -> Result<Vec<Block>, String> {
    let path = config_path()?;
    match fs::read_to_string(&path) {
        Ok(content) => Ok(parse(&content)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Failed to read {}: {e}", path.display())),
    }
}

/// Back up the old file as `config.bak`, then replace it atomically via a temp file
fn store(blocks: &[Block]) -> Result<(), String> {
    let path = config_path()?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    if path.exists() {
        fs::copy(&path, path.with_extension("bak")).map_err(|e| format!("Backup failed: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, serialize(blocks)).map_err(|e| format!("Write failed: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Write failed: {e}"))
}

fn position(blocks: &[Block], name: &str) -> Option<usize> {
    blocks.iter().position(|b| matches!(b, Block::Host(h) if h.name == name))
}

#[tauri::command]
pub async fn list_hosts() -> Result<Vec<HostEntry>, String> {
    Ok(load()?
        .into_iter()
        .filter_map(|b| match b {
            Block::Host(h) => Some(h),
            Block::Raw(_) => None,
        })
        .collect())
}

/// `original` is `None` for a new host; otherwise that host is replaced (renaming allowed)
#[tauri::command]
pub async fn save_host(original: Option<String>, entry: HostEntry) -> Result<(), String> {
    let name = entry.name.trim();
    if name.is_empty() {
        return Err("Alias must not be empty".into());
    }
    let mut blocks = load()?;
    if original.as_deref() != Some(name) && position(&blocks, name).is_some() {
        return Err(format!("Host {name} already exists"));
    }
    match original.and_then(|o| position(&blocks, &o)) {
        Some(i) => blocks[i] = Block::Host(entry),
        None => blocks.push(Block::Host(entry)),
    }
    store(&blocks)
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ImportResult {
    pub added: usize,
    /// Aliases that already existed and were left untouched
    pub skipped: Vec<String>,
}

/// Append entries whose alias is not taken yet
fn merge_new(blocks: &mut Vec<Block>, entries: Vec<HostEntry>) -> ImportResult {
    let mut result = ImportResult { added: 0, skipped: Vec::new() };
    for entry in entries {
        if position(blocks, &entry.name).is_some() {
            result.skipped.push(entry.name);
        } else {
            blocks.push(Block::Host(entry));
            result.added += 1;
        }
    }
    result
}

/// Bulk add hosts with a single write; existing aliases are skipped, not overwritten
#[tauri::command]
pub async fn import_hosts(entries: Vec<HostEntry>) -> Result<ImportResult, String> {
    if entries.iter().any(|e| e.name.trim().is_empty()) {
        return Err("Alias must not be empty".into());
    }
    let mut blocks = load()?;
    let result = merge_new(&mut blocks, entries);
    if result.added > 0 {
        store(&blocks)?;
    }
    Ok(result)
}

#[tauri::command]
pub async fn delete_host(name: String) -> Result<(), String> {
    let mut blocks = load()?;
    let i = position(&blocks, &name).ok_or_else(|| format!("Host {name} not found"))?;
    blocks.remove(i);
    store(&blocks)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\
# global
ServerAliveInterval 60

Host web
    HostName 10.0.0.1
    User root
    Port 2222
    # keep me
    ForwardAgent yes

Match host *.internal
    User admin

Host db
    HostName=10.0.0.2
    IdentityFile ~/.ssh/id_ed25519
";

    #[test]
    fn parses_hosts_and_keeps_raw_blocks() {
        let blocks = parse(SAMPLE);
        assert_eq!(blocks.len(), 4);
        let Block::Host(web) = &blocks[1] else { panic!() };
        assert_eq!(web.hostname.as_deref(), Some("10.0.0.1"));
        assert_eq!(web.port, Some(2222));
        assert_eq!(web.extra.len(), 2);
        let Block::Host(db) = &blocks[3] else { panic!() };
        assert_eq!(db.hostname.as_deref(), Some("10.0.0.2"));
        assert!(matches!(&blocks[2], Block::Raw(t) if t.starts_with("Match")));
    }

    #[test]
    fn round_trip_is_stable() {
        let once = serialize(&parse(SAMPLE));
        assert_eq!(serialize(&parse(&once)), once);
        assert_eq!(parse(&once), parse(SAMPLE));
    }

    #[test]
    fn group_comment_round_trips() {
        let text = "Host a\n    # Group:  prod \n    # note\n    HostName 1.1.1.1\n";
        let blocks = parse(text);
        let Block::Host(a) = &blocks[0] else { panic!() };
        assert_eq!(a.group.as_deref(), Some("prod"));
        assert_eq!(a.extra, vec![("# note".to_string(), String::new())]);
        let out = serialize(&blocks);
        assert!(out.starts_with("Host a\n    # group: prod\n"));
        assert_eq!(parse(&out), blocks);
    }

    #[test]
    fn import_skips_existing_aliases() {
        let mut blocks = parse(SAMPLE);
        let host = |name: &str| HostEntry { name: name.into(), ..Default::default() };
        let result = merge_new(&mut blocks, vec![host("web"), host("app-1"), host("app-2")]);
        assert_eq!(result, ImportResult { added: 2, skipped: vec!["web".into()] });
        assert_eq!(blocks.len(), 6);
    }
}
