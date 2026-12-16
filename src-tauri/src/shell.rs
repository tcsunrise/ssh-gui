//! Built-in SSH terminal: a pure-Rust client (russh) streaming a remote shell
//! to xterm.js in the frontend, so no external `ssh` or terminal window is needed.
//!
//! Host settings come from `~/.ssh/config` (see [`ssh_config::resolve`]), host
//! keys are checked against `~/.ssh/known_hosts`, and authentication tries the
//! ssh-agent, identity files, keyboard-interactive and password in turn.
//! Prompts (host key confirmation, passphrases, passwords) are answered inside
//! the terminal itself, the way the `ssh` command does it; a password saved for
//! the alias (see [`passwords`](crate::passwords)) is tried before asking.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::{self, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::agent::AgentIdentity;
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg, PublicKey};
use russh::{ChannelMsg, MethodKind, MethodSet};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;
use russh_sftp::client::SftpSession;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::sync::{watch, OnceCell};

use crate::ssh_config::{self, ResolvedHost};

/// Aliases come from the frontend; keep them to plain names so they cannot be
/// mistaken for options or patterns
pub(crate) fn is_safe_alias(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-@:".contains(c))
}

const KNOWN_DEFAULT_KEYS: [&str; 3] = ["id_ed25519", "id_ecdsa", "id_rsa"];
const MAX_PROMPT_TRIES: usize = 3;

enum Cmd {
    Input(Vec<u8>),
    Resize(u32, u32),
    Close,
}

/// The authenticated target connection, `None` until login succeeds and after the session ends
type Connected = watch::Sender<Option<Arc<Handle<Client>>>>;

struct Entry {
    /// Feeds the connection task
    tx: UnboundedSender<Cmd>,
    remote: watch::Receiver<Option<Arc<Handle<Client>>>>,
    /// Opened on first use, then shared by every SFTP command of the session
    sftp: Arc<OnceCell<Arc<SftpSession>>>,
}

/// Open sessions by id
#[derive(Default)]
pub struct Sessions {
    next_id: AtomicU32,
    entries: Arc<Mutex<HashMap<u32, Entry>>>,
}

impl Sessions {
    fn send(&self, id: u32, cmd: Cmd) {
        if let Some(entry) = self.entries.lock().unwrap().get(&id) {
            let _ = entry.tx.send(cmd);
        }
    }

    /// The session's SFTP channel, opened on its existing connection. Waits
    /// while the user is still logging in; fails once the session has ended.
    pub(crate) async fn sftp(&self, id: u32) -> Result<Arc<SftpSession>, String> {
        const CLOSED: &str = "The session has ended";
        let (mut remote, cell) = {
            let entries = self.entries.lock().unwrap();
            let entry = entries.get(&id).ok_or(CLOSED)?;
            (entry.remote.clone(), entry.sftp.clone())
        };
        let handle = remote.wait_for(Option::is_some).await.map_err(|_| CLOSED)?.clone().ok_or(CLOSED)?;
        cell.get_or_try_init(|| async move {
            let channel = handle.channel_open_session().await.map_err(|e| e.to_string())?;
            channel.request_subsystem(true, "sftp").await.map_err(|e| e.to_string())?;
            let sftp = SftpSession::new(channel.into_stream())
                .await
                .map_err(|e| format!("SFTP is not available on this host: {e}"))?;
            Ok::<_, String>(Arc::new(sftp))
        })
        .await
        .cloned()
    }
}

/// Where terminal output goes: the frontend channel, or a buffer in tests
type Output = Box<dyn Fn(&[u8]) + Send + Sync>;

/// The terminal as seen from the connection task: output to xterm.js and the
/// user's keystrokes, which also answer prompts before the shell starts
struct Term {
    out: Output,
    rx: tokio::sync::Mutex<UnboundedReceiver<Cmd>>,
    size: Mutex<(u32, u32)>,
}

impl Term {
    fn write(&self, text: &str) {
        (self.out)(text.as_bytes());
    }

    fn write_bytes(&self, data: &[u8]) {
        (self.out)(data);
    }

    fn error(&self, text: &str) {
        self.write(&format!("\x1b[31m{}\x1b[0m\r\n", text.replace('\n', "\r\n")));
    }

    /// Read one line typed by the user; `None` when cancelled (Ctrl-C/Ctrl-D) or closed
    async fn read_line(&self, prompt: &str, echo: bool) -> Option<String> {
        self.write(prompt);
        let mut rx = self.rx.lock().await;
        let mut line = String::new();
        loop {
            match rx.recv().await? {
                Cmd::Close => return None,
                Cmd::Resize(cols, rows) => *self.size.lock().unwrap() = (cols, rows),
                // Escape sequences (arrow keys, ...) carry no line content
                Cmd::Input(data) if data.first() == Some(&0x1b) => {}
                Cmd::Input(data) => {
                    for c in String::from_utf8_lossy(&data).chars() {
                        match c {
                            '\r' | '\n' => {
                                self.write("\r\n");
                                return Some(line);
                            }
                            '\x03' | '\x04' => {
                                self.write("^C\r\n");
                                return None;
                            }
                            '\x7f' | '\x08' => {
                                if line.pop().is_some() && echo {
                                    self.write("\x08 \x08");
                                }
                            }
                            c if c.is_control() => {}
                            c => {
                                line.push(c);
                                if echo {
                                    self.write(c.encode_utf8(&mut [0; 4]));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    async fn confirm(&self, prompt: &str) -> bool {
        loop {
            match self.read_line(prompt, true).await.map(|a| a.trim().to_ascii_lowercase()) {
                Some(a) if a == "yes" => return true,
                Some(a) if a == "no" => return false,
                Some(_) => self.write("Please type 'yes' or 'no'.\r\n"),
                None => return false,
            }
        }
    }
}

/// One hop of the connection: the target itself or a ProxyJump host
struct Hop {
    /// The name it was reached by, which keys its saved password
    alias: String,
    host: String,
    port: u16,
    user: String,
    config: ResolvedHost,
}

/// russh callbacks; only the host key check needs us
struct Client {
    term: Arc<Term>,
    host: String,
    port: u16,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &keys::PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        // A rejected key surfaces as `Error::UnknownKey`, reported once by `connect`
        Ok(verify_host_key(&self.term, &self.host, self.port, &key.public_key()).await)
    }
}

fn host_label(host: &str, port: u16) -> String {
    if port == 22 {
        host.to_string()
    } else {
        format!("[{host}]:{port}")
    }
}

/// Check the key against known_hosts, asking the user about unknown hosts
async fn verify_host_key(term: &Term, host: &str, port: u16, key: &PublicKey) -> bool {
    let fingerprint = key.fingerprint(HashAlg::Sha256);
    match keys::check_known_hosts(host, port, key) {
        Ok(true) => true,
        Err(keys::Error::KeyChanged { line }) => {
            term.error(&format!(
                "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\n\
                 The {} key for {} is now {fingerprint}.\n\
                 Offending entry: line {line} of ~/.ssh/known_hosts.\n\
                 Remove it on the Known Hosts page if the change is expected.",
                key.algorithm(),
                host_label(host, port),
            ));
            false
        }
        Ok(false) | Err(_) => {
            term.write(&format!(
                "The authenticity of host '{}' can't be established.\r\n{} key fingerprint is {fingerprint}.\r\n",
                host_label(host, port),
                key.algorithm(),
            ));
            if !term.confirm("Are you sure you want to continue connecting (yes/no)? ").await {
                return false;
            }
            match keys::known_hosts::learn_known_hosts(host, port, key) {
                Ok(()) => term.write(&format!(
                    "Warning: Permanently added '{}' to the list of known hosts.\r\n",
                    host_label(host, port)
                )),
                Err(e) => term.error(&format!("Could not update known_hosts: {e}")),
            }
            true
        }
    }
}

fn local_user() -> String {
    std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_else(|_| "root".into())
}

fn hop_for(alias: &str, user: Option<&str>, port: Option<u16>) -> Result<Hop, String> {
    let config = ssh_config::resolve(alias)?;
    if config.proxy_command.is_some() {
        return Err(format!(
            "{alias} uses ProxyCommand, which is not supported; use ProxyJump instead."
        ));
    }
    Ok(Hop {
        alias: alias.to_string(),
        host: config.hostname.clone(),
        port: port.unwrap_or(config.port),
        user: user.map(String::from).or_else(|| config.user.clone()).unwrap_or_else(local_user),
        config,
    })
}

/// Parse one ProxyJump entry: `[user@]host[:port]`
fn parse_jump(spec: &str) -> Result<Hop, String> {
    let spec = spec.trim().trim_start_matches("ssh://");
    let (user, rest) = match spec.rsplit_once('@') {
        Some((u, r)) => (Some(u), r),
        None => (None, spec),
    };
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) if !h.contains(':') => {
            (h, Some(p.parse().map_err(|_| format!("Bad port in ProxyJump \"{spec}\""))?))
        }
        _ => (rest, None),
    };
    hop_for(host.trim_start_matches('[').trim_end_matches(']'), user, port)
}

/// The hops in connection order: jump hosts first, the target last
fn plan(alias: &str) -> Result<Vec<Hop>, String> {
    let target = hop_for(alias, None, None)?;
    let mut hops = match &target.config.proxy_jump {
        Some(jumps) => jumps.split(',').map(parse_jump).collect::<Result<Vec<_>, _>>()?,
        None => Vec::new(),
    };
    hops.push(target);
    Ok(hops)
}

fn expand_path(path: &str, hop: &Hop) -> PathBuf {
    let home = dirs::home_dir().unwrap_or_default();
    let path = path
        .replace("%d", &home.to_string_lossy())
        .replace("%u", &local_user())
        .replace("%r", &hop.user)
        .replace("%h", &hop.host)
        .replace("%%", "%");
    match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => home.join(rest),
        None => PathBuf::from(path),
    }
}

fn identity_files(hop: &Hop) -> Vec<PathBuf> {
    if hop.config.identity_files.is_empty() {
        let dir = dirs::home_dir().unwrap_or_default().join(".ssh");
        return KNOWN_DEFAULT_KEYS.iter().map(|k| dir.join(k)).filter(|p| p.exists()).collect();
    }
    hop.config.identity_files.iter().map(|f| expand_path(f, hop)).filter(|p| p.exists()).collect()
}

struct Auth<'a> {
    handle: &'a mut Handle<Client>,
    term: &'a Term,
    hop: &'a Hop,
    /// What the server said it still accepts; `None` before the first answer
    methods: Option<MethodSet>,
    /// The saved password, taken (and so tried at most once) by the first password prompt
    saved: Option<String>,
    /// The last password the user typed, offered for saving once the login succeeds
    typed: Option<String>,
}

impl Auth<'_> {
    /// The saved password for a hidden password prompt, once; announced in place of typing
    fn take_saved(&mut self, prompt: &str, echo: bool) -> Option<String> {
        if echo || !prompt.to_ascii_lowercase().contains("password") {
            return None;
        }
        let password = self.saved.take()?;
        self.term.write(&format!("{prompt}\x1b[2m(saved password)\x1b[0m\r\n"));
        Some(password)
    }

    /// Ask for a hidden password prompt, remembering a password the user typed
    async fn ask_secret(&mut self, prompt: &str, echo: bool) -> Option<String> {
        let answer = self.term.read_line(prompt, echo).await?;
        if !echo && prompt.to_ascii_lowercase().contains("password") {
            self.typed = Some(answer.clone());
        }
        Some(answer)
    }

    /// After a login with a typed password, offer to keep it for next time
    /// (unless the user asked never to be offered for this host)
    async fn offer_to_save(&mut self) {
        let Some(password) = self.typed.take().filter(|p| !p.is_empty()) else { return };
        let alias = &self.hop.alias;
        if crate::passwords::never_ask(alias) {
            return;
        }
        let prompt = format!("Remember the password for {alias} (y/N/never)? ");
        let answer = self.term.read_line(&prompt, true).await.unwrap_or_default().trim().to_ascii_lowercase();
        let result = match answer.as_str() {
            "y" | "yes" => crate::passwords::set(alias, &password).map(|()| "Password saved to the system credential store."),
            "never" => crate::passwords::set_never_ask(alias, true)
                .map(|()| "Won't ask again for this host. Saving a password in its host settings undoes this."),
            _ => return,
        };
        match result {
            Ok(note) => self.term.write(&format!("\x1b[2m{note}\x1b[0m\r\n")),
            Err(e) => self.term.error(&format!("Could not save: {e}")),
        }
    }

    fn allows(&self, kind: MethodKind) -> bool {
        self.methods.as_ref().is_none_or(|m| m.contains(&kind))
    }

    /// Record a failure; true on success
    fn settle(&mut self, result: russh::client::AuthResult) -> bool {
        match result {
            russh::client::AuthResult::Success => true,
            russh::client::AuthResult::Failure { remaining_methods, .. } => {
                self.methods = Some(remaining_methods);
                false
            }
        }
    }

    async fn rsa_hash(&self, key: &PublicKey) -> Option<HashAlg> {
        if !key.algorithm().is_rsa() {
            return None;
        }
        self.handle.best_supported_rsa_hash().await.ok().flatten().flatten()
    }

    async fn none(&mut self) -> Result<bool, String> {
        let r = self.handle.authenticate_none(&self.hop.user).await.map_err(|e| e.to_string())?;
        Ok(self.settle(r))
    }

    async fn agent(&mut self) -> bool {
        if !self.allows(MethodKind::PublicKey) {
            return false;
        }
        let Some(mut agent) = connect_agent().await else { return false };
        let Ok(identities) = agent.request_identities().await else { return false };
        for identity in identities {
            let AgentIdentity::PublicKey { key, .. } = identity else { continue };
            if self.hop.config.identities_only && !self.is_configured(&key) {
                continue;
            }
            let hash = self.rsa_hash(&key).await;
            let user = self.hop.user.clone();
            if let Ok(r) = self.handle.authenticate_publickey_with(user, key, hash, &mut agent).await {
                if self.settle(r) {
                    return true;
                }
            }
        }
        false
    }

    /// Whether `key` is one of the configured identity files (by its `.pub`)
    fn is_configured(&self, key: &PublicKey) -> bool {
        identity_files(self.hop).iter().any(|path| {
            keys::load_public_key(path.with_extension("pub")).is_ok_and(|k| k.key_data() == key.key_data())
        })
    }

    async fn load_key(&self, path: &PathBuf) -> Option<keys::PrivateKey> {
        match keys::load_secret_key(path, None) {
            Ok(key) => return Some(key),
            Err(keys::Error::KeyIsEncrypted) => {}
            Err(_) => return None,
        }
        let prompt = format!("Enter passphrase for key '{}': ", path.display());
        for _ in 0..MAX_PROMPT_TRIES {
            let passphrase = self.term.read_line(&prompt, false).await?;
            if passphrase.is_empty() {
                return None;
            }
            match keys::load_secret_key(path, Some(&passphrase)) {
                Ok(key) => return Some(key),
                Err(_) => self.term.write("Bad passphrase, try again.\r\n"),
            }
        }
        None
    }

    async fn key_files(&mut self) -> Result<bool, String> {
        for path in identity_files(self.hop) {
            if !self.allows(MethodKind::PublicKey) {
                break;
            }
            let Some(key) = self.load_key(&path).await else { continue };
            let hash = self.rsa_hash(key.public_key()).await;
            let key = PrivateKeyWithHashAlg::new(Arc::new(key), hash);
            let r = self.handle.authenticate_publickey(&self.hop.user, key).await.map_err(|e| e.to_string())?;
            if self.settle(r) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    async fn keyboard_interactive(&mut self) -> Result<bool, String> {
        for _ in 0..MAX_PROMPT_TRIES {
            if !self.allows(MethodKind::KeyboardInteractive) {
                break;
            }
            let user = self.hop.user.clone();
            let mut reply = self.handle.authenticate_keyboard_interactive_start(user, None).await.map_err(|e| e.to_string())?;
            loop {
                match reply {
                    KeyboardInteractiveAuthResponse::Success => return Ok(true),
                    KeyboardInteractiveAuthResponse::Failure { remaining_methods, .. } => {
                        self.methods = Some(remaining_methods);
                        break;
                    }
                    KeyboardInteractiveAuthResponse::InfoRequest { name, instructions, prompts } => {
                        for text in [name, instructions].iter().filter(|t| !t.is_empty()) {
                            self.term.write(&format!("{}\r\n", text.replace('\n', "\r\n")));
                        }
                        let mut answers = Vec::new();
                        let single = prompts.len() == 1;
                        for p in prompts {
                            let saved = if single { self.take_saved(&p.prompt, p.echo) } else { None };
                            let Some(answer) = (match saved {
                                Some(password) => Some(password),
                                None => self.ask_secret(&p.prompt, p.echo).await,
                            }) else {
                                return Ok(false);
                            };
                            answers.push(answer);
                        }
                        reply = self.handle.authenticate_keyboard_interactive_respond(answers).await.map_err(|e| e.to_string())?;
                    }
                }
            }
            self.term.write("Permission denied, please try again.\r\n");
        }
        Ok(false)
    }

    async fn password(&mut self) -> Result<bool, String> {
        let prompt = format!("{}@{}'s password: ", self.hop.user, self.hop.host);
        for _ in 0..MAX_PROMPT_TRIES {
            if !self.allows(MethodKind::Password) {
                break;
            }
            let password = match self.take_saved(&prompt, false) {
                Some(password) => password,
                None => match self.ask_secret(&prompt, false).await {
                    Some(password) => password,
                    None => return Ok(false),
                },
            };
            let r = self.handle.authenticate_password(&self.hop.user, password).await.map_err(|e| e.to_string())?;
            if self.settle(r) {
                return Ok(true);
            }
            self.term.write("Permission denied, please try again.\r\n");
        }
        Ok(false)
    }

    async fn run(mut self) -> Result<(), String> {
        let ok = self.none().await?
            || self.agent().await
            || self.key_files().await?
            || self.keyboard_interactive().await?
            || self.password().await?;
        if ok {
            self.offer_to_save().await;
            Ok(())
        } else {
            Err(format!("{}@{}: Permission denied.", self.hop.user, self.hop.host))
        }
    }
}

async fn connect_agent() -> Option<keys::agent::client::AgentClient<impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin>> {
    #[cfg(windows)]
    {
        keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await.ok()
    }
    #[cfg(not(windows))]
    {
        keys::agent::client::AgentClient::connect_env().await.ok()
    }
}

fn client_config() -> Arc<client::Config> {
    Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        ..Default::default()
    })
}

/// Connect hop by hop, tunnelling each through the previous one (ProxyJump).
/// Every handle is returned because the tunnels die with their sessions.
async fn connect(term: &Arc<Term>, hops: &[Hop]) -> Result<Vec<Handle<Client>>, String> {
    let mut handles: Vec<Handle<Client>> = Vec::new();
    for hop in hops {
        let client = Client { term: term.clone(), host: hop.host.clone(), port: hop.port };
        let mut handle = match handles.last() {
            None => {
                let addr = (hop.host.as_str(), hop.port);
                let tcp = tokio::time::timeout(Duration::from_secs(15), tokio::net::TcpStream::connect(addr))
                    .await
                    .map_err(|_| format!("ssh: connect to host {} port {}: timed out", hop.host, hop.port))?
                    .map_err(|e| format!("ssh: connect to host {} port {}: {e}", hop.host, hop.port))?;
                let _ = tcp.set_nodelay(true);
                client::connect_stream(client_config(), tcp, client).await
            }
            Some(jump) => {
                let channel = jump
                    .channel_open_direct_tcpip(hop.host.clone(), hop.port as u32, "127.0.0.1", 0)
                    .await
                    .map_err(|e| format!("Jump to {}:{} failed: {e}", hop.host, hop.port))?;
                client::connect_stream(client_config(), channel.into_stream(), client).await
            }
        }
        .map_err(|e| match e {
            russh::Error::UnknownKey => "Host key verification failed.".to_string(),
            e => format!("ssh: {}: {e}", hop.host),
        })?;
        let saved = crate::passwords::get(&hop.alias);
        Auth { handle: &mut handle, term, hop, methods: None, saved, typed: None }.run().await?;
        handles.push(handle);
    }
    Ok(handles)
}

/// `dir` quoted for a POSIX shell
pub(crate) fn shell_quote(dir: &str) -> String {
    format!("'{}'", dir.replace('\'', "'\\''"))
}

async fn run_shell(term: &Term, handle: &Handle<Client>, cwd: Option<&str>) -> Result<Option<u32>, String> {
    let mut channel = handle.channel_open_session().await.map_err(|e| e.to_string())?;
    let (cols, rows) = *term.size.lock().unwrap();
    channel
        .request_pty(false, "xterm-256color", cols, rows, 0, 0, &[])
        .await
        .map_err(|e| e.to_string())?;
    channel.request_shell(false).await.map_err(|e| e.to_string())?;
    // Typed once the shell runs, so login prompts never see it
    if let Some(dir) = cwd {
        let cd = format!("cd -- {}\r", shell_quote(dir));
        channel.data_bytes(cd.into_bytes()).await.map_err(|e| e.to_string())?;
    }

    let mut rx = term.rx.lock().await;
    let mut exit_status = None;
    loop {
        tokio::select! {
            cmd = rx.recv() => match cmd {
                Some(Cmd::Input(data)) => channel.data_bytes(data).await.map_err(|e| e.to_string())?,
                Some(Cmd::Resize(cols, rows)) => channel.window_change(cols, rows, 0, 0).await.map_err(|e| e.to_string())?,
                Some(Cmd::Close) | None => break,
            },
            msg = channel.wait() => match msg {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => term.write_bytes(&data),
                Some(ChannelMsg::ExitStatus { exit_status: code }) => exit_status = Some(code),
                Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
                Some(_) => {}
            },
        }
    }
    let _ = channel.close().await;
    Ok(exit_status)
}

/// Run a session; once authenticated the target connection is published on
/// `connected` so SFTP can open channels on it
async fn session(alias: String, term: Arc<Term>, connected: Connected, cwd: Option<String>) -> Result<Option<u32>, String> {
    let hops = plan(&alias)?;
    // Jump host connections must outlive the target, which is tunnelled through them
    let mut jumps = connect(&term, &hops).await?;
    let target = Arc::new(jumps.pop().expect("at least the target hop"));
    let _ = connected.send(Some(target.clone()));
    let status = run_shell(&term, &target, cwd.as_deref()).await;
    let _ = connected.send(None);
    for handle in std::iter::once(target.as_ref()).chain(jumps.iter().rev()) {
        let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    }
    status
}

/// Start a session; output streams through `on_data`, and `on_exit` fires once
/// with the exit code (or `null`) when it ends. Returns the session id.
#[tauri::command]
pub async fn shell_open(
    sessions: State<'_, Sessions>,
    alias: String,
    cols: u32,
    rows: u32,
    on_data: Channel<InvokeResponseBody>,
    on_exit: Channel<Option<u32>>,
    cwd: Option<String>,
) -> Result<u32, String> {
    if !is_safe_alias(&alias) {
        return Err(format!("Cannot connect to \"{alias}\": only plain aliases are supported"));
    }
    let (tx, rx) = unbounded_channel();
    let (connected, remote) = watch::channel(None);
    let id = sessions.next_id.fetch_add(1, Ordering::Relaxed);
    let entry = Entry { tx, remote, sftp: Default::default() };
    sessions.entries.lock().unwrap().insert(id, entry);

    let out = move |data: &[u8]| _ = on_data.send(InvokeResponseBody::Raw(data.to_vec()));
    let term = Arc::new(Term { out: Box::new(out), rx: tokio::sync::Mutex::new(rx), size: Mutex::new((cols, rows)) });
    let entries = sessions.entries.clone();
    tauri::async_runtime::spawn(async move {
        let status = match session(alias, term.clone(), connected, cwd).await {
            Ok(status) => status,
            Err(e) => {
                term.error(&e);
                None
            }
        };
        entries.lock().unwrap().remove(&id);
        let _ = on_exit.send(status);
    });
    Ok(id)
}

#[tauri::command]
pub fn shell_write(sessions: State<'_, Sessions>, id: u32, data: String) {
    sessions.send(id, Cmd::Input(data.into_bytes()));
}

#[tauri::command]
pub fn shell_resize(sessions: State<'_, Sessions>, id: u32, cols: u32, rows: u32) {
    sessions.send(id, Cmd::Resize(cols, rows));
}

#[tauri::command]
pub fn shell_close(sessions: State<'_, Sessions>, id: u32) {
    sessions.send(id, Cmd::Close);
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

    #[test]
    fn quotes_directories_for_the_shell() {
        assert_eq!(shell_quote("/var/lib/mysql"), "'/var/lib/mysql'");
        assert_eq!(shell_quote("/tmp/it's here"), "'/tmp/it'\\''s here'");
    }

    #[test]
    fn host_label_brackets_non_default_ports() {
        assert_eq!(host_label("10.0.0.1", 22), "10.0.0.1");
        assert_eq!(host_label("10.0.0.1", 2222), "[10.0.0.1]:2222");
    }
    /// Smoke test against a local sshd: connects, verifies the host key and
    /// reaches authentication. Run with `cargo test -- --ignored localhost`.
    #[tokio::test]
    #[ignore]
    async fn localhost_reaches_auth() {
        let (tx, rx) = unbounded_channel();
        let output = Arc::new(Mutex::new(Vec::<u8>::new()));
        let sink = output.clone();
        let term = Arc::new(Term {
            out: Box::new(move |d: &[u8]| sink.lock().unwrap().extend_from_slice(d)),
            rx: tokio::sync::Mutex::new(rx),
            size: Mutex::new((80, 24)),
        });
        // Decline the host key if asked, and cancel any password prompt
        let _ = tx.send(Cmd::Input(b"no\r".to_vec()));
        let _ = tx.send(Cmd::Input(b"\x03".to_vec()));
        let _ = tx.send(Cmd::Close);
        let result = session("localhost".into(), term, watch::channel(None).0, None).await;
        let text = String::from_utf8_lossy(&output.lock().unwrap()).to_string();
        println!("result: {result:?}\n--- terminal ---\n{text}");
        assert!(
            text.contains("authenticity of host") || text.contains("password") || result.is_ok(),
            "never reached host key check or auth"
        );
    }
}
