//! SFTP file browsing and transfers over a built-in terminal session's
//! connection (see [`Sessions::sftp`]), so no second login is needed.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use russh_sftp::client::SftpSession;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::shell::Sessions;

const CHUNK: usize = 256 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug, Serialize, PartialEq)]
pub struct RemoteFile {
    pub name: String,
    pub path: String,
    /// `dir`, `file` or `link`
    pub kind: &'static str,
    /// True for directories and links to directories
    pub is_dir: bool,
    pub size: u64,
    /// Seconds since the Unix epoch
    pub modified: Option<u32>,
    /// `rwxr-xr-x` style
    pub permissions: String,
}

#[derive(Clone, Serialize)]
pub struct Progress {
    done: u64,
    total: u64,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

fn mode_string(mode: Option<u32>) -> String {
    let Some(mode) = mode else { return String::new() };
    (0..9)
        .map(|i| {
            let bit = 0o400 >> i;
            if mode & bit == 0 {
                '-'
            } else {
                ['r', 'w', 'x'][i % 3]
            }
        })
        .collect()
}

/// Throttled progress reports for one transfer
struct Reporter {
    channel: Channel<Progress>,
    done: u64,
    total: u64,
    last: Instant,
}

impl Reporter {
    fn new(channel: Channel<Progress>, total: u64) -> Self {
        let reporter = Self { channel, done: 0, total, last: Instant::now() };
        reporter.send();
        reporter
    }

    fn send(&self) {
        let _ = self.channel.send(Progress { done: self.done, total: self.total });
    }

    fn add(&mut self, n: usize) {
        self.done += n as u64;
        if self.last.elapsed() >= PROGRESS_INTERVAL {
            self.last = Instant::now();
            self.send();
        }
    }
}

/// What a transfer will do: directories to create, then files to copy
#[derive(Default)]
struct Plan<S, D> {
    dirs: Vec<D>,
    files: Vec<(S, D, u64)>,
}

impl<S, D> Plan<S, D> {
    fn total(&self) -> u64 {
        self.files.iter().map(|f| f.2).sum()
    }
}

#[tauri::command]
pub async fn sftp_home(sessions: State<'_, Sessions>, id: u32) -> Result<String, String> {
    let sftp = sessions.sftp(id).await?;
    sftp.canonicalize(".").await.map_err(err)
}

#[tauri::command]
pub async fn sftp_list(sessions: State<'_, Sessions>, id: u32, path: String) -> Result<Vec<RemoteFile>, String> {
    let sftp = sessions.sftp(id).await?;
    let mut files = Vec::new();
    for entry in sftp.read_dir(path.as_str()).await.map_err(err)? {
        let name = entry.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let full = join(&path, &name);
        let kind = entry.file_type();
        let meta = entry.metadata();
        let is_dir = if kind.is_symlink() {
            sftp.metadata(full.as_str()).await.is_ok_and(|m| m.file_type().is_dir())
        } else {
            kind.is_dir()
        };
        files.push(RemoteFile {
            kind: if kind.is_symlink() { "link" } else if kind.is_dir() { "dir" } else { "file" },
            is_dir,
            size: meta.size.unwrap_or(0),
            modified: meta.mtime,
            permissions: mode_string(meta.permissions),
            name,
            path: full,
        });
    }
    files.sort_by_cached_key(|f| (!f.is_dir, f.name.to_lowercase()));
    Ok(files)
}

#[tauri::command]
pub async fn sftp_mkdir(sessions: State<'_, Sessions>, id: u32, path: String) -> Result<(), String> {
    sessions.sftp(id).await?.create_dir(path).await.map_err(err)
}

#[tauri::command]
pub async fn sftp_rename(sessions: State<'_, Sessions>, id: u32, from: String, to: String) -> Result<(), String> {
    sessions.sftp(id).await?.rename(from, to).await.map_err(err)
}

/// Delete files, links or (recursively) directories
#[tauri::command]
pub async fn sftp_remove(sessions: State<'_, Sessions>, id: u32, paths: Vec<String>) -> Result<(), String> {
    let sftp = sessions.sftp(id).await?;
    // Depth-first: a directory is removed once all its children are gone
    let mut stack: Vec<_> = paths.into_iter().map(|p| (p, false)).collect();
    while let Some((path, visited)) = stack.pop() {
        let is_dir = sftp.symlink_metadata(path.as_str()).await.map_err(err)?.file_type().is_dir();
        if !is_dir {
            sftp.remove_file(path).await.map_err(err)?;
        } else if visited {
            sftp.remove_dir(path).await.map_err(err)?;
        } else {
            let children: Vec<String> = sftp
                .read_dir(path.as_str())
                .await
                .map_err(err)?
                .map(|e| e.file_name())
                .filter(|n| n != "." && n != "..")
                .map(|n| join(&path, &n))
                .collect();
            stack.push((path, true));
            stack.extend(children.into_iter().map(|c| (c, false)));
        }
    }
    Ok(())
}

/// Walk `remote` (file or directory) into a download plan targeting `local`.
/// Links to directories are skipped so a link loop cannot recurse forever.
async fn plan_download(
    sftp: &SftpSession,
    remote: String,
    local: PathBuf,
    plan: &mut Plan<String, PathBuf>,
) -> Result<(), String> {
    let meta = sftp.metadata(remote.as_str()).await.map_err(err)?;
    if !meta.file_type().is_dir() {
        plan.files.push((remote, local, meta.len()));
        return Ok(());
    }
    let mut stack = vec![(remote, local)];
    while let Some((remote, local)) = stack.pop() {
        for entry in sftp.read_dir(remote.as_str()).await.map_err(err)? {
            let name = entry.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let (child, target) = (join(&remote, &name), local.join(&name));
            let kind = entry.file_type();
            if kind.is_dir() {
                stack.push((child, target));
            } else if kind.is_file() {
                plan.files.push((child, target, entry.metadata().len()));
            } else if kind.is_symlink() {
                if let Ok(meta) = sftp.metadata(child.as_str()).await {
                    if meta.file_type().is_file() {
                        plan.files.push((child, target, meta.len()));
                    }
                }
            }
        }
        plan.dirs.push(local);
    }
    Ok(())
}

/// Download remote files or directories, each `[remote, local]` pair to its local path
#[tauri::command]
pub async fn sftp_download(
    sessions: State<'_, Sessions>,
    id: u32,
    items: Vec<(String, String)>,
    on_progress: Channel<Progress>,
) -> Result<(), String> {
    let sftp = sessions.sftp(id).await?;
    let mut plan = Plan::default();
    for (remote, local) in items {
        plan_download(&sftp, remote, PathBuf::from(local), &mut plan).await?;
    }
    let mut reporter = Reporter::new(on_progress, plan.total());
    for dir in &plan.dirs {
        tokio::fs::create_dir_all(dir).await.map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut buf = vec![0; CHUNK];
    for (remote, local, _) in plan.files {
        if let Some(parent) = local.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(err)?;
        }
        let mut src = sftp.open(remote.as_str()).await.map_err(|e| format!("{remote}: {e}"))?;
        let mut dst = tokio::fs::File::create(&local).await.map_err(|e| format!("{}: {e}", local.display()))?;
        loop {
            let n = src.read(&mut buf).await.map_err(|e| format!("{remote}: {e}"))?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).await.map_err(|e| format!("{}: {e}", local.display()))?;
            reporter.add(n);
        }
        dst.flush().await.map_err(err)?;
    }
    reporter.send();
    Ok(())
}

fn plan_upload(local: &Path, remote_dir: &str, plan: &mut Plan<PathBuf, String>) -> Result<(), String> {
    let name = local
        .file_name()
        .ok_or_else(|| format!("{}: not a file or folder", local.display()))?
        .to_string_lossy();
    let target = join(remote_dir, &name);
    let meta = std::fs::metadata(local).map_err(|e| format!("{}: {e}", local.display()))?;
    if meta.is_dir() {
        plan.dirs.push(target.clone());
        let entries = std::fs::read_dir(local).map_err(|e| format!("{}: {e}", local.display()))?;
        for entry in entries {
            plan_upload(&entry.map_err(err)?.path(), &target, plan)?;
        }
    } else {
        plan.files.push((local.to_path_buf(), target, meta.len()));
    }
    Ok(())
}

/// Upload local files and folders into the remote directory `remote_dir`
#[tauri::command]
pub async fn sftp_upload(
    sessions: State<'_, Sessions>,
    id: u32,
    local: Vec<String>,
    remote_dir: String,
    on_progress: Channel<Progress>,
) -> Result<(), String> {
    let sftp = sessions.sftp(id).await?;
    let mut plan = Plan::default();
    for path in &local {
        plan_upload(Path::new(path), &remote_dir, &mut plan)?;
    }
    let mut reporter = Reporter::new(on_progress, plan.total());
    for dir in &plan.dirs {
        // An existing directory is fine: uploads merge into it
        if sftp.create_dir(dir.as_str()).await.is_err() && !sftp.try_exists(dir.as_str()).await.unwrap_or(false) {
            return Err(format!("{dir}: cannot create directory"));
        }
    }
    let mut buf = vec![0; CHUNK];
    for (local, remote, _) in plan.files {
        let mut src = tokio::fs::File::open(&local).await.map_err(|e| format!("{}: {e}", local.display()))?;
        let mut dst = sftp.create(remote.as_str()).await.map_err(|e| format!("{remote}: {e}"))?;
        loop {
            let n = src.read(&mut buf).await.map_err(|e| format!("{}: {e}", local.display()))?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).await.map_err(|e| format!("{remote}: {e}"))?;
            reporter.add(n);
        }
        dst.shutdown().await.map_err(|e| format!("{remote}: {e}"))?;
    }
    reporter.send();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_modes() {
        assert_eq!(mode_string(Some(0o100755)), "rwxr-xr-x");
        assert_eq!(mode_string(Some(0o640)), "rw-r-----");
        assert_eq!(mode_string(None), "");
    }

    #[test]
    fn joins_remote_paths() {
        assert_eq!(join("/", "etc"), "/etc");
        assert_eq!(join("/home/me", "a.txt"), "/home/me/a.txt");
    }
}
