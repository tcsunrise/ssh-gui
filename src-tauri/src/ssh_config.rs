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

/// Connection settings for one alias, resolved the way `ssh` reads its config:
/// every matching `Host` block (and the leading global section) contributes,
/// and the first value seen for an option wins
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ResolvedHost {
    pub hostname: String,
    pub user: Option<String>,
    pub port: u16,
    pub identity_files: Vec<String>,
    pub identities_only: bool,
    pub proxy_jump: Option<String>,
    pub proxy_command: Option<String>,
}

/// `ssh_config` glob: `*` matches any run, `?` any single character
fn glob_match(pattern: &str, text: &str) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    let (mut pi, mut ti, mut star, mut mark) = (0, 0, None, 0);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi].eq_ignore_ascii_case(&t[ti])) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            pi += 1;
            mark = ti;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == '*')
}

/// A `Host` line matches when some pattern matches and no negated (`!`) pattern does
fn host_matches(patterns: &str, alias: &str) -> bool {
    let mut matched = false;
    for pattern in patterns.split_whitespace() {
        match pattern.strip_prefix('!') {
            Some(negated) if glob_match(negated, alias) => return false,
            Some(_) => {}
            None => matched |= glob_match(pattern, alias),
        }
    }
    matched
}

fn resolve_in(content: &str, alias: &str) -> ResolvedHost {
    let mut r = ResolvedHost::default();
    let (mut hostname, mut port, mut identities_only) = (None, None, None);
    // Options before the first Host/Match line apply to every host
    let mut active = true;

    for line in content.lines() {
        let (key, value) = split_line(line);
        if key.is_empty() || key.starts_with('#') {
            continue;
        }
        let value = value.trim_matches('"').to_string();
        match key.to_ascii_lowercase().as_str() {
            "host" => active = host_matches(&value, alias),
            // Match criteria are not evaluated; skip those blocks
            "match" => active = false,
            _ if !active => {}
            "hostname" => _ = hostname.get_or_insert(value),
            "user" => _ = r.user.get_or_insert(value),
            "port" => _ = port.get_or_insert(value.parse().unwrap_or(22)),
            "identityfile" => r.identity_files.push(value),
            "identitiesonly" => _ = identities_only.get_or_insert(value.eq_ignore_ascii_case("yes")),
            "proxyjump" => _ = r.proxy_jump.get_or_insert(value),
            "proxycommand" => _ = r.proxy_command.get_or_insert(value),
            _ => {}
        }
    }

    r.hostname = hostname.map_or_else(|| alias.to_string(), |h| h.replace("%h", alias));
    r.port = port.unwrap_or(22);
    r.identities_only = identities_only.unwrap_or(false);
    r.proxy_jump = r.proxy_jump.filter(|j| !j.eq_ignore_ascii_case("none"));
    r.proxy_command = r.proxy_command.filter(|c| !c.eq_ignore_ascii_case("none"));
    r
}

/// Resolve `alias` against `~/.ssh/config` (a missing file gives the defaults)
pub fn resolve(alias: &str) -> Result<ResolvedHost, String> {
    let path = config_path()?;
    let content = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Failed to read {}: {e}", path.display())),
    };
    Ok(resolve_in(&content, alias))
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
    #[test]
    fn resolve_merges_matching_blocks_first_value_wins() {
        let text = "User global
Host web
    HostName 10.0.0.1
    IdentityFile ~/.ssh/web
Host * !db
    User star
    Port 2222
    IdentityFile ~/.ssh/common
Match host x
    User nope
";
        let web = resolve_in(text, "web");
        assert_eq!(web.hostname, "10.0.0.1");
        assert_eq!(web.user.as_deref(), Some("global"));
        assert_eq!(web.port, 2222);
        assert_eq!(web.identity_files, vec!["~/.ssh/web", "~/.ssh/common"]);

        let db = resolve_in(text, "db");
        assert_eq!(db.hostname, "db");
        assert_eq!(db.port, 22);
        assert!(db.identity_files.is_empty());
    }

    #[test]
    fn globs_match_like_ssh() {
        assert!(host_matches("*.prod", "a.prod"));
        assert!(host_matches("web-?", "web-1"));
        assert!(!host_matches("web-?", "web-12"));
        assert!(!host_matches("* !b*", "bastion"));
    }
}
