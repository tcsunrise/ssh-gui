//! Claude bridge: a small MCP server (streamable HTTP, JSON responses only)
//! on 127.0.0.1 that lets an AI agent such as Claude Code read and type into
//! the consoles the user has explicitly shared.
//!
//! The terminal state lives in xterm.js, so every tool call is relayed to the
//! frontend as a `bridge-request` event and answered through `bridge_respond`.
//! It is off until enabled on the Settings page. Requests must carry the
//! bearer token kept in `~/.sshgui/config.json`; a browser cannot send it without a
//! CORS preflight, which is never answered.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

use crate::config;

const DEFAULT_PORT: u16 = 47321;
const MAX_BODY: usize = 1 << 20;
const PROTOCOL_VERSION: &str = "2025-06-18";
/// `run_command` may wait up to this long; the relay allows a little more
const MAX_WAIT_SECS: u64 = 300;

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Settings {
    enabled: bool,
    port: u16,
    /// Share every console without asking per console
    auto_share: bool,
    token: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { enabled: false, port: DEFAULT_PORT, auto_share: false, token: String::new() }
    }
}

/// What the Settings page shows
#[derive(Serialize)]
pub struct BridgeStatus {
    enabled: bool,
    port: u16,
    auto_share: bool,
    token: String,
    url: String,
    /// Where the settings live
    config_path: String,
    running: bool,
    /// Why the server is not running although enabled
    error: Option<String>,
}

#[derive(Default)]
struct Server {
    settings: Settings,
    task: Option<JoinHandle<()>>,
    error: Option<String>,
}

/// A tool call waiting for the frontend
struct Reply {
    text: String,
    is_error: bool,
}

#[derive(Default)]
pub struct Bridge {
    server: tokio::sync::Mutex<Server>,
    next_id: AtomicU64,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>,
}

#[derive(Serialize, Clone)]
struct Request {
    id: u64,
    tool: String,
    args: Value,
}

/// The `bridge` section of the config file
const SECTION: &str = "bridge";

fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn save_settings(settings: &Settings) -> Result<(), String> {
    config::save(SECTION, settings)
}

/// The token survives restarts so the agent only has to be set up once
fn load_settings() -> Result<Settings, String> {
    let mut settings: Settings = config::load(SECTION);
    if settings.token.len() < 32 {
        settings.token = new_token()?;
        save_settings(&settings)?;
    }
    if settings.port == 0 {
        settings.port = DEFAULT_PORT;
    }
    Ok(settings)
}

fn tools() -> Value {
    let session = json!({ "type": "integer", "description": "Console id from list_sessions" });
    json!([
        {
            "name": "list_sessions",
            "description": "List the SSH GUI consoles the user has shared, with their ids, names, hosts and connection state.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "read_screen",
            "description": "Read a shared console as plain text: the visible screen, plus `scrollback` earlier lines.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": session,
                    "scrollback": { "type": "integer", "description": "Earlier lines to include (default 0)" }
                },
                "required": ["session"]
            }
        },
        {
            "name": "run_command",
            "description": "Type a shell command into a shared console, press Enter, wait until output stops for `idle_ms` (or `timeout_secs` passes) and return the output. The user watches the console live and keeps it as a record of the work: never clear the screen (`clear`, `reset`, Ctrl-L); a leading `clear` is dropped. For interactive programs (mysql, vim) prefer send_input + read_screen.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": session,
                    "command": { "type": "string" },
                    "timeout_secs": { "type": "integer", "description": "Default 30, at most 300" },
                    "idle_ms": { "type": "integer", "description": "Quiet time that counts as finished (default 800)" }
                },
                "required": ["session", "command"]
            }
        },
        {
            "name": "send_input",
            "description": "Send raw text and/or a key to a shared console without waiting. Keys: enter, tab, esc, backspace, up, down, left, right, ctrl-c, ctrl-d, ctrl-z. Do not clear the screen.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": session,
                    "text": { "type": "string" },
                    "key": { "type": "string" }
                },
                "required": ["session"]
            }
        }
    ])
}

impl Bridge {
    /// Hand a tool call to the frontend and wait for its answer
    async fn relay(&self, app: &AppHandle, tool: &str, args: Value) -> Reply {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let request = Request { id, tool: tool.to_string(), args };
        if let Err(e) = app.emit_to("main", "bridge-request", request) {
            self.pending.lock().unwrap().remove(&id);
            return Reply { text: e.to_string(), is_error: true };
        }
        match tokio::time::timeout(Duration::from_secs(MAX_WAIT_SECS + 15), rx).await {
            Ok(Ok(reply)) => reply,
            _ => {
                self.pending.lock().unwrap().remove(&id);
                Reply { text: "SSH GUI did not answer".into(), is_error: true }
            }
        }
    }

    /// One JSON-RPC message; `None` for notifications
    async fn handle(&self, app: &AppHandle, msg: Value) -> Option<Value> {
        let id = msg.get("id").cloned()?;
        let method = msg.get("method").and_then(Value::as_str).unwrap_or_default();
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        let result = match method {
            "initialize" => json!({
                "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL_VERSION),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "ssh-gui", "version": env!("CARGO_PKG_VERSION") },
                "instructions": "Consoles of the SSH GUI app that the user chose to share. Everything typed here runs in the user's real SSH session and is shown to them live; they keep the console as a record of the work, so never clear the screen."
            }),
            "ping" => json!({}),
            "tools/list" => json!({ "tools": tools() }),
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
                let args = params.get("arguments").cloned().unwrap_or(json!({}));
                let reply = self.relay(app, name, args).await;
                json!({ "content": [{ "type": "text", "text": reply.text }], "isError": reply.is_error })
            }
            _ => {
                return Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("Unknown method {method}") }
                }))
            }
        };
        Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
    }
}

struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_request(stream: &mut BufReader<TcpStream>) -> Option<HttpRequest> {
    let mut line = String::new();
    stream.read_line(&mut line).await.ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();
    let mut headers = HashMap::new();
    loop {
        line.clear();
        if stream.read_line(&mut line).await.ok()? == 0 {
            return None;
        }
        let header = line.trim_end();
        if header.is_empty() {
            break;
        }
        let (name, value) = header.split_once(':')?;
        headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
    }
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if len > MAX_BODY {
        return None;
    }
    let mut body = vec![0; len];
    stream.read_exact(&mut body).await.ok()?;
    Some(HttpRequest { method, path, headers, body })
}

async fn respond(stream: &mut BufReader<TcpStream>, status: &str, body: Option<Value>) {
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let content_type = if body.is_empty() { "" } else { "Content-Type: application/json\r\n" };
    let head = format!("HTTP/1.1 {status}\r\n{content_type}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len());
    let stream = stream.get_mut();
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(body.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn serve(app: AppHandle, token: String, stream: TcpStream) {
    let mut stream = BufReader::new(stream);
    let Some(req) = read_request(&mut stream).await else { return };
    let authorized = req.headers.get("authorization").is_some_and(|v| v == &format!("Bearer {token}"));
    if req.path != "/mcp" {
        return respond(&mut stream, "404 Not Found", None).await;
    }
    if !authorized {
        return respond(&mut stream, "401 Unauthorized", None).await;
    }
    if req.method != "POST" {
        // No server-initiated stream
        return respond(&mut stream, "405 Method Not Allowed", None).await;
    }
    let Ok(msg) = serde_json::from_slice::<Value>(&req.body) else {
        let error = json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } });
        return respond(&mut stream, "400 Bad Request", Some(error)).await;
    };
    let bridge = app.state::<Bridge>();
    let reply = if let Value::Array(batch) = msg {
        let mut replies = Vec::new();
        for m in batch {
            replies.extend(bridge.handle(&app, m).await);
        }
        (!replies.is_empty()).then_some(Value::Array(replies))
    } else {
        bridge.handle(&app, msg).await
    };
    match reply {
        Some(body) => respond(&mut stream, "200 OK", Some(body)).await,
        None => respond(&mut stream, "202 Accepted", None).await,
    }
}

impl Server {
    fn status(&self) -> BridgeStatus {
        let s = &self.settings;
        BridgeStatus {
            enabled: s.enabled,
            port: s.port,
            auto_share: s.auto_share,
            token: s.token.clone(),
            url: format!("http://127.0.0.1:{}/mcp", s.port),
            config_path: config::path().display().to_string(),
            running: self.task.is_some(),
            error: self.error.clone(),
        }
    }

    fn stop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
        self.error = None;
    }

    /// (Re)start with the current settings, or stay stopped when disabled
    async fn restart(&mut self, app: &AppHandle) {
        self.stop();
        if !self.settings.enabled {
            return;
        }
        let port = self.settings.port;
        let listener = match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(l) => l,
            Err(e) => {
                self.error = Some(format!("Cannot listen on 127.0.0.1:{port}: {e}"));
                return;
            }
        };
        let (app, token) = (app.clone(), self.settings.token.clone());
        self.task = Some(tauri::async_runtime::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tauri::async_runtime::spawn(serve(app.clone(), token.clone(), stream));
            }
        }));
    }
}

/// Load the settings and start the server if it was left enabled
pub fn init(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let bridge = app.state::<Bridge>();
        let mut server = bridge.server.lock().await;
        match load_settings() {
            Ok(settings) => server.settings = settings,
            Err(e) => server.error = Some(e),
        }
        server.restart(&app).await;
    });
}

#[tauri::command]
pub async fn bridge_status(bridge: State<'_, Bridge>) -> Result<BridgeStatus, String> {
    Ok(bridge.server.lock().await.status())
}

/// Change the settings; the server restarts to apply them
#[tauri::command]
pub async fn bridge_update(
    app: AppHandle,
    bridge: State<'_, Bridge>,
    enabled: bool,
    port: u16,
    auto_share: bool,
) -> Result<BridgeStatus, String> {
    if port < 1024 {
        return Err("Use a port from 1024 to 65535".into());
    }
    let mut server = bridge.server.lock().await;
    let restart = server.settings.enabled != enabled || server.settings.port != port || server.task.is_none();
    server.settings = Settings { enabled, port, auto_share, ..server.settings.clone() };
    save_settings(&server.settings)?;
    if restart {
        server.restart(&app).await;
    }
    Ok(server.status())
}

/// Replace the token; agents set up with the old one lose access
#[tauri::command]
pub async fn bridge_regenerate_token(app: AppHandle, bridge: State<'_, Bridge>) -> Result<BridgeStatus, String> {
    let mut server = bridge.server.lock().await;
    server.settings.token = new_token()?;
    save_settings(&server.settings)?;
    server.restart(&app).await;
    Ok(server.status())
}

/// The frontend's answer to a `bridge-request`
#[tauri::command]
pub fn bridge_respond(bridge: State<'_, Bridge>, id: u64, text: String, is_error: bool) {
    if let Some(tx) = bridge.pending.lock().unwrap().remove(&id) {
        let _ = tx.send(Reply { text, is_error });
    }
}
