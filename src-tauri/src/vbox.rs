//! VirtualBox integration through `VBoxManage`: list the VMs, control their
//! power, and link each VM to an SSH host so it can be started and connected
//! to in one step.
//!
//! The VBoxManage path and the VM → host links live in the `vbox` section of
//! `~/.sshgui/config.json`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::config;
use crate::shell::is_safe_alias;
use crate::ssh_config;

pub mod clone;

const SECTION: &str = "vbox";

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Settings {
    /// VBoxManage executable; detected when empty
    path: Option<String>,
    /// VM uuid → SSH host alias
    links: HashMap<String, String>,
}

#[derive(Serialize)]
pub struct VboxStatus {
    available: bool,
    version: Option<String>,
    /// The executable in use
    path: String,
    /// The user's override, if any
    custom_path: Option<String>,
    error: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct VmIp {
    address: String,
    /// "guest" (Guest Additions), "arp" (the host's ARP table, by NIC MAC) or "description" (written in the VM's description)
    source: &'static str,
}

#[derive(Serialize)]
pub struct VmInfo {
    id: String,
    name: String,
    group: String,
    os: String,
    memory_mb: u32,
    cpus: u32,
    /// running, poweroff, saved, paused, aborted, ...
    state: String,
    state_since: String,
    description: String,
    ips: Vec<VmIp>,
    /// SSH host alias the user linked this VM to
    link: Option<String>,
}

fn default_path() -> PathBuf {
    let exe = if cfg!(windows) { "VBoxManage.exe" } else { "VBoxManage" };
    for var in ["VBOX_MSI_INSTALL_PATH", "VBOX_INSTALL_PATH"] {
        if let Ok(dir) = std::env::var(var) {
            let path = PathBuf::from(dir.trim_end_matches(['\\', '/'])).join(exe);
            if path.exists() {
                return path;
            }
        }
    }
    if cfg!(windows) {
        let path = PathBuf::from(r"C:\Program Files\Oracle\VirtualBox").join(exe);
        if path.exists() {
            return path;
        }
    }
    // Found on PATH, if at all
    PathBuf::from(exe)
}

fn vboxmanage(settings: &Settings) -> PathBuf {
    match settings.path.as_deref().map(str::trim) {
        Some(p) if !p.is_empty() => PathBuf::from(p),
        _ => default_path(),
    }
}

/// Run VBoxManage and return its stdout, or its stderr as the error
fn run(exe: &PathBuf, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().map_err(|e| format!("Cannot run {}: {e}", exe.display()))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        // Some failures (e.g. "does not have any snapshots") are printed on stdout
        let stream = if output.stderr.iter().all(u8::is_ascii_whitespace) { &output.stdout } else { &output.stderr };
        let err = String::from_utf8_lossy(stream);
        let err = err.lines().map(|l| l.trim_start_matches("VBoxManage.exe: ").trim_start_matches("VBoxManage: "));
        Err(err.filter(|l| !l.trim().is_empty()).collect::<Vec<_>>().join("\n"))
    }
}

/// `"name" {uuid}` lines of `VBoxManage list vms`
fn parse_list(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|line| {
            let (name, id) = line.trim().rsplit_once(" {")?;
            Some((name.trim_matches('"').to_string(), id.trim_end_matches('}').to_string()))
        })
        .collect()
}

/// `key="value"` / `key=value` pairs of `--machinereadable` output. Quoted
/// values may span lines (the description) and escape `"` and `\` with `\`.
fn parse_machinereadable(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut chars = text.chars().peekable();
    while chars.peek().is_some() {
        let key: String = chars.by_ref().take_while(|&c| c != '=' && c != '\n').collect();
        let key = key.trim().trim_matches('"').to_string();
        let mut value = String::new();
        if chars.peek() == Some(&'"') {
            chars.next();
            while let Some(c) = chars.next() {
                match c {
                    '\\' => value.extend(chars.next()),
                    '"' => break,
                    c => value.push(c),
                }
            }
            // Rest of the line
            for c in chars.by_ref() {
                if c == '\n' {
                    break;
                }
            }
        } else {
            for c in chars.by_ref() {
                if c == '\n' {
                    break;
                }
                value.push(c);
            }
        }
        if !key.is_empty() {
            out.insert(key, value.trim_end_matches('\r').to_string());
        }
    }
    out
}

/// IPv4 addresses written anywhere in free text
fn ipv4s_in(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .map(|t| t.trim_matches('.'))
        .filter(|t| {
            let parts: Vec<_> = t.split('.').collect();
            parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.len() <= 3 && p.parse::<u8>().is_ok())
        })
        .map(String::from)
        .collect()
}

/// `Name: /VirtualBox/GuestInfo/Net/0/V4/IP, value: 10.0.2.15, ...` lines
fn guest_ips(text: &str) -> Vec<String> {
    text.lines()
        .filter(|l| l.contains("/GuestInfo/Net/") && l.contains("/V4/IP"))
        // Older versions print `value: 10.0.2.15, ...`, newer ones `= '10.0.2.15' @ ...`
        .filter_map(|l| ipv4s_in(l.split("value:").nth(1).or_else(|| l.split(" = ").nth(1))?).into_iter().next())
        .collect()
}

fn is_uuid(id: &str) -> bool {
    id.len() == 36
        && id.chars().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

fn vm_info(
    exe: &PathBuf,
    (name, id): (String, String),
    settings: &Settings,
    neighbors: &HashMap<String, Vec<String>>,
) -> Result<VmInfo, String> {
    let info = parse_machinereadable(&run(exe, &["showvminfo", &id, "--machinereadable"])?);
    let get = |k: &str| info.get(k).cloned().unwrap_or_default();
    let state = get("VMState");
    let description = get("description");
    let mut ips = Vec::new();
    if state == "running" {
        if let Ok(text) = run(exe, &["guestproperty", "enumerate", &id]) {
            ips.extend(guest_ips(&text).into_iter().map(|address| VmIp { address, source: "guest" }));
        }
        for (mac, _) in reachable_macs(&info) {
            for address in neighbors.get(&mac).into_iter().flatten() {
                if !ips.iter().any(|ip| &ip.address == address) {
                    ips.push(VmIp { address: address.clone(), source: "arp" });
                }
            }
        }
    }
    for address in ipv4s_in(&description) {
        if !ips.iter().any(|ip| ip.address == address) {
            ips.push(VmIp { address, source: "description" });
        }
    }
    Ok(VmInfo {
        name: info.get("name").cloned().unwrap_or(name),
        group: get("groups").split(',').next().unwrap_or_default().to_string(),
        os: get("ostype"),
        memory_mb: get("memory").parse().unwrap_or(0),
        cpus: get("cpus").parse().unwrap_or(0),
        state,
        state_since: get("VMStateChangeTime"),
        description,
        ips,
        link: settings.links.get(&id).cloned(),
        id,
    })
}

/// Placeholder for a VM whose details cannot be read right now (another process holds its lock)
fn busy_vm((name, id): (String, String), settings: &Settings) -> VmInfo {
    VmInfo {
        link: settings.links.get(&id).cloned(),
        id,
        name,
        group: String::new(),
        os: String::new(),
        memory_mb: 0,
        cpus: 0,
        state: "busy".into(),
        state_since: String::new(),
        description: String::new(),
        ips: Vec::new(),
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn vbox_status() -> Result<VboxStatus, String> {
    blocking(|| {
        let settings: Settings = config::load(SECTION);
        let exe = vboxmanage(&settings);
        let version = run(&exe, &["--version"]);
        Ok(VboxStatus {
            available: version.is_ok(),
            version: version.as_ref().ok().map(|v| v.trim().to_string()),
            error: version.err(),
            path: exe.display().to_string(),
            custom_path: settings.path,
        })
    })
    .await
}

/// Override the VBoxManage path; empty or `null` goes back to detection
#[tauri::command]
pub async fn vbox_set_path(path: Option<String>) -> Result<(), String> {
    let mut settings: Settings = config::load(SECTION);
    settings.path = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    config::save(SECTION, &settings)
}

#[tauri::command]
pub async fn vbox_list() -> Result<Vec<VmInfo>, String> {
    blocking(|| {
        let settings: Settings = config::load(SECTION);
        let exe = vboxmanage(&settings);
        let neighbors = neighbors();
        parse_list(&run(&exe, &["list", "vms"])?)
            .into_iter()
            .filter(|(_, id)| is_uuid(id))
            .map(|vm| {
                // A VM that is being started or cloned is locked for a moment; one failure
                // must not fail the whole list
                vm_info(&exe, vm.clone(), &settings, &neighbors).or_else(|_| {
                    std::thread::sleep(Duration::from_millis(500));
                    vm_info(&exe, vm.clone(), &settings, &neighbors)
                })
                .or_else(|_| Ok(busy_vm(vm, &settings)))
            })
            .collect()
    })
    .await
}

/// Power actions; anything else is refused
fn power_args(action: &str) -> Option<Vec<&'static str>> {
    Some(match action {
        "start_headless" => vec!["startvm", "--type", "headless"],
        "start_gui" => vec!["startvm", "--type", "gui"],
        "acpi_shutdown" => vec!["controlvm", "acpipowerbutton"],
        "poweroff" => vec!["controlvm", "poweroff"],
        "savestate" => vec!["controlvm", "savestate"],
        "pause" => vec!["controlvm", "pause"],
        "resume" => vec!["controlvm", "resume"],
        "reset" => vec!["controlvm", "reset"],
        _ => return None,
    })
}

#[tauri::command]
pub async fn vbox_power(id: String, action: String) -> Result<(), String> {
    if !is_uuid(&id) {
        return Err(format!("Not a VM id: {id}"));
    }
    let args = power_args(&action).ok_or_else(|| format!("Unknown action {action}"))?;
    blocking(move || {
        // The VM goes right after the subcommand: `startvm <id> --type ...`, `controlvm <id> pause`
        let mut args: Vec<&str> = args;
        args.insert(1, &id);
        run(&vboxmanage(&config::load(SECTION)), &args).map(|_| ())
    })
    .await
}

/// Link a VM to an SSH host alias, or unlink it with `null`
#[tauri::command]
pub async fn vbox_set_link(id: String, alias: Option<String>) -> Result<(), String> {
    if !is_uuid(&id) {
        return Err(format!("Not a VM id: {id}"));
    }
    let mut settings: Settings = config::load(SECTION);
    match alias {
        Some(alias) if is_safe_alias(&alias) => {
            settings.links.insert(id, alias);
        }
        Some(alias) => return Err(format!("Not a host alias: {alias}")),
        None => {
            settings.links.remove(&id);
        }
    }
    config::save(SECTION, &settings)
}

/// Wait until the host's SSH port accepts connections (a VM that is still booting)
#[tauri::command]
pub async fn wait_tcp(alias: String, secs: u64) -> Result<(), String> {
    let host = ssh_config::resolve(&alias)?;
    let deadline = Instant::now() + Duration::from_secs(secs.min(300));
    let addr = (host.hostname.clone(), host.port);
    loop {
        let attempt = tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(addr.clone())).await;
        if matches!(attempt, Ok(Ok(_))) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(format!("{}:{} is not reachable after {secs}s", host.hostname, host.port));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// `08-00-27-f6-2a-d9`, `8:0:27:f6:2a:d9` → `080027F62AD9` (VirtualBox's own format)
fn normalize_mac(text: &str) -> Option<String> {
    let parts: Vec<&str> = text.split(['-', ':']).collect();
    let valid = parts.len() == 6 && parts.iter().all(|p| (1..=2).contains(&p.len()) && p.chars().all(|c| c.is_ascii_hexdigit()));
    valid.then(|| parts.iter().map(|p| format!("{:0>2}", p.to_ascii_uppercase())).collect())
}

/// MAC → IPv4 addresses from `arp -a` (Windows, macOS) or `ip neigh` (Linux) output
fn parse_neighbors(text: &str) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for line in text.lines() {
        let tokens = line.split_whitespace().map(|t| t.trim_matches(['(', ')']));
        let (mut ip, mut mac) = (None, None);
        for token in tokens {
            if ip.is_none() && ipv4s_in(token).first().is_some_and(|a| a == token) {
                ip = Some(token.to_string());
            } else if mac.is_none() {
                mac = normalize_mac(token);
            }
        }
        if let (Some(ip), Some(mac)) = (ip, mac) {
            out.entry(mac).or_default().push(ip);
        }
    }
    out
}

/// The host's neighbour (ARP) table; empty when it cannot be read
fn neighbors() -> HashMap<String, Vec<String>> {
    let (program, args): (&str, &[&str]) = if cfg!(target_os = "linux") { ("ip", &["neigh"]) } else { ("arp", &["-a"]) };
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    // Labels may be in the OS language; only the ASCII addresses matter
    cmd.output().map(|o| parse_neighbors(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

/// MACs of the NICs the host can reach directly (host-only, bridged), with their host-only adapter
fn reachable_macs(info: &HashMap<String, String>) -> Vec<(String, Option<String>)> {
    nics(info)
        .into_iter()
        .filter(|n| n.kind == "hostonly" || n.kind == "bridged")
        .map(|n| (n.mac.replace(':', ""), (n.kind == "hostonly").then_some(n.attachment).flatten()))
        .collect()
}

/// `Name:` / `IPAddress:` / `NetworkMask:` blocks of `list hostonlyifs`
fn parse_hostonlyifs(text: &str) -> Vec<(String, String, String)> {
    text.split("\n\n")
        .filter_map(|block| {
            let field = |key: &str| {
                block.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k.trim() == key).map(|(_, v)| v.trim().to_string()))
            };
            Some((field("Name")?, field("IPAddress")?, field("NetworkMask")?))
        })
        .collect()
}

/// Every host address of a network small enough to sweep (/22 or narrower)
fn subnet_hosts(ip: &str, mask: &str) -> Vec<std::net::Ipv4Addr> {
    let (Ok(ip), Ok(mask)) = (ip.parse::<std::net::Ipv4Addr>(), mask.parse::<std::net::Ipv4Addr>()) else { return Vec::new() };
    let (ip, mask) = (u32::from(ip), u32::from(mask));
    if mask.leading_ones() < 22 || mask.leading_ones() > 30 {
        return Vec::new();
    }
    let network = ip & mask;
    let broadcast = network | !mask;
    (network + 1..broadcast).filter(|&a| a != ip).map(std::net::Ipv4Addr::from).collect()
}

fn showvminfo(exe: &PathBuf, id: &str) -> Result<HashMap<String, String>, String> {
    Ok(parse_machinereadable(&run(exe, &["showvminfo", id, "--machinereadable"])?))
}

fn check_id(id: &str) -> Result<(), String> {
    if is_uuid(id) {
        Ok(())
    } else {
        Err(format!("Not an id: {id}"))
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct VmNic {
    slot: u32,
    /// nat, hostonly, bridged, intnet, natnetwork, ...
    kind: String,
    /// Host-only or bridged adapter, NAT network, internal network name
    attachment: Option<String>,
    mac: String,
    connected: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct VmDisk {
    controller: String,
    /// `port-device`
    slot: String,
    path: String,
    /// An optical drive image rather than a hard disk
    optical: bool,
}

#[derive(Serialize)]
pub struct VmDetails {
    os: String,
    /// VirtualBox group, e.g. `/MySQL`; `/` when ungrouped
    group: String,
    cpus: u32,
    memory_mb: u32,
    description: String,
    state: String,
    nics: Vec<VmNic>,
    disks: Vec<VmDisk>,
}

/// `08002700A9D8` → `08:00:27:00:A9:D8`
fn format_mac(raw: &str) -> String {
    raw.as_bytes().chunks(2).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join(":")
}

fn nics(info: &HashMap<String, String>) -> Vec<VmNic> {
    (1..=8)
        .filter_map(|n| {
            let kind = info.get(&format!("nic{n}"))?;
            if kind == "none" {
                return None;
            }
            let attachment = ["hostonlyadapter", "bridgeadapter", "nat-network", "intnet"]
                .iter()
                .find_map(|k| info.get(&format!("{k}{n}")).cloned());
            Some(VmNic {
                slot: n,
                kind: kind.clone(),
                attachment,
                mac: format_mac(info.get(&format!("macaddress{n}")).map(String::as_str).unwrap_or("")),
                connected: info.get(&format!("cableconnected{n}")).is_some_and(|v| v == "on"),
            })
        })
        .collect()
}

/// Attached media: keys like `SATA-0-0` whose value is a path
fn disks(info: &HashMap<String, String>) -> Vec<VmDisk> {
    let controllers: Vec<&String> = (0..16).filter_map(|i| info.get(&format!("storagecontrollername{i}"))).collect();
    let mut out = Vec::new();
    for controller in controllers {
        for (key, path) in info {
            let Some(slot) = key.strip_prefix(&format!("{controller}-")) else { continue };
            let is_slot = slot.split('-').count() == 2 && slot.split('-').all(|p| p.parse::<u32>().is_ok());
            if !is_slot || path == "none" || path == "emptydrive" {
                continue;
            }
            let lower = path.to_ascii_lowercase();
            out.push(VmDisk {
                controller: controller.clone(),
                slot: slot.to_string(),
                path: path.clone(),
                optical: lower.ends_with(".iso") || lower.ends_with(".dmg"),
            });
        }
    }
    out.sort_by(|a, b| (&a.controller, &a.slot).cmp(&(&b.controller, &b.slot)));
    out
}

#[tauri::command]
pub async fn vbox_details(id: String) -> Result<VmDetails, String> {
    check_id(&id)?;
    blocking(move || {
        let info = showvminfo(&vboxmanage(&config::load(SECTION)), &id)?;
        let get = |k: &str| info.get(k).cloned().unwrap_or_default();
        Ok(VmDetails {
            os: get("ostype"),
            group: get("groups").split(',').next().unwrap_or("/").to_string(),
            cpus: get("cpus").parse().unwrap_or(0),
            memory_mb: get("memory").parse().unwrap_or(0),
            description: get("description"),
            state: get("VMState"),
            nics: nics(&info),
            disks: disks(&info),
        })
    })
    .await
}

/// `MySQL`, `/MySQL/`, `` → `/MySQL`, `/`
fn group_path(group: &str) -> String {
    let parts: Vec<&str> = group.split('/').map(str::trim).filter(|p| !p.is_empty()).collect();
    format!("/{}", parts.join("/"))
}

/// Change CPUs, memory, description and group of a powered-off VM
#[tauri::command]
pub async fn vbox_modify(id: String, cpus: u32, memory_mb: u32, description: String, group: String) -> Result<(), String> {
    check_id(&id)?;
    if !(1..=64).contains(&cpus) || memory_mb < 4 {
        return Err("CPUs must be 1-64 and memory at least 4 MB".into());
    }
    blocking(move || {
        let exe = vboxmanage(&config::load(SECTION));
        let state = showvminfo(&exe, &id)?.remove("VMState").unwrap_or_default();
        if state != "poweroff" && state != "aborted" {
            return Err(format!("Power off the VM first (it is {state})"));
        }
        let (cpus, memory) = (cpus.to_string(), memory_mb.to_string());
        let group = group_path(&group);
        run(&exe, &["modifyvm", &id, "--cpus", &cpus, "--memory", &memory, "--description", &description, "--groups", &group]).map(|_| ())
    })
    .await
}

#[derive(Serialize, Debug, PartialEq)]
pub struct VmSnapshot {
    uuid: String,
    name: String,
    description: String,
    /// 0 for the root snapshot, 1 for its children, ...
    depth: usize,
    current: bool,
}

/// Snapshot tree from `snapshot list --machinereadable`: `SnapshotName`, `SnapshotName-1`,
/// `SnapshotName-1-2`, ... where the suffix is the path from the root. Parents come first.
fn parse_snapshots(info: &HashMap<String, String>) -> Vec<VmSnapshot> {
    let current = info.get("CurrentSnapshotUUID").cloned().unwrap_or_default();
    let mut out: Vec<(Vec<u32>, VmSnapshot)> = info
        .iter()
        .filter_map(|(key, name)| {
            let suffix = key.strip_prefix("SnapshotName")?;
            let path: Vec<u32> = suffix.split('-').skip(1).map(str::parse).collect::<Result<_, _>>().ok()?;
            if !suffix.is_empty() && path.is_empty() {
                return None;
            }
            let uuid = info.get(&format!("SnapshotUUID{suffix}")).cloned().unwrap_or_default();
            let description = info.get(&format!("SnapshotDescription{suffix}")).cloned().unwrap_or_default();
            let snapshot = VmSnapshot { current: uuid == current, uuid, name: name.clone(), description, depth: path.len() };
            Some((path, snapshot))
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out.into_iter().map(|(_, s)| s).collect()
}

#[tauri::command]
pub async fn vbox_snapshots(id: String) -> Result<Vec<VmSnapshot>, String> {
    check_id(&id)?;
    blocking(move || {
        let exe = vboxmanage(&config::load(SECTION));
        match run(&exe, &["snapshot", &id, "list", "--machinereadable"]) {
            Ok(text) => Ok(parse_snapshots(&parse_machinereadable(&text))),
            // Without snapshots VBoxManage fails and says so
            Err(e) if e.contains("does not have any snapshots") => Ok(Vec::new()),
            Err(e) => Err(e),
        }
    })
    .await
}

#[tauri::command]
pub async fn vbox_snapshot_take(id: String, name: String, description: String) -> Result<(), String> {
    check_id(&id)?;
    let name = name.trim().to_string();
    if name.is_empty() || name.starts_with('-') {
        return Err("Give the snapshot a name (not starting with -)".into());
    }
    blocking(move || {
        let exe = vboxmanage(&config::load(SECTION));
        let state = showvminfo(&exe, &id)?.remove("VMState").unwrap_or_default();
        let mut args = vec!["snapshot", &id, "take", &name, "--description", &description];
        if state == "running" || state == "paused" {
            args.push("--live");
        }
        run(&exe, &args).map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn vbox_snapshot_restore(id: String, snapshot: String) -> Result<(), String> {
    check_id(&id)?;
    check_id(&snapshot)?;
    blocking(move || {
        let exe = vboxmanage(&config::load(SECTION));
        let state = showvminfo(&exe, &id)?.remove("VMState").unwrap_or_default();
        if state == "running" || state == "paused" {
            return Err("Shut down or save the VM before restoring a snapshot".into());
        }
        run(&exe, &["snapshot", &id, "restore", &snapshot]).map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn vbox_snapshot_delete(id: String, snapshot: String) -> Result<(), String> {
    check_id(&id)?;
    check_id(&snapshot)?;
    blocking(move || run(&vboxmanage(&config::load(SECTION)), &["snapshot", &id, "delete", &snapshot]).map(|_| ())).await
}

/// Make the OS resolve every address (a datagram to the discard port; nothing needs to answer),
/// so live machines show up in the ARP table
async fn sweep(targets: &[std::net::Ipv4Addr]) {
    if let Ok(socket) = tokio::net::UdpSocket::bind("0.0.0.0:0").await {
        for ip in targets {
            let _ = socket.send_to(&[0], (*ip, 9)).await;
        }
    }
    tokio::time::sleep(Duration::from_millis(1500)).await;
}

/// Find a running VM's IP on its host-only networks: poke every address of the network so the
/// host resolves them (ARP), then look the VM's MACs up. Needs no Guest Additions or open port.
#[tauri::command]
pub async fn vbox_find_ip(id: String) -> Result<Vec<String>, String> {
    check_id(&id)?;
    let (macs, targets) = blocking(move || {
        let exe = vboxmanage(&config::load(SECTION));
        let macs = reachable_macs(&showvminfo(&exe, &id)?);
        let adapters: Vec<String> = macs.iter().filter_map(|(_, a)| a.clone()).collect();
        let targets: Vec<_> = parse_hostonlyifs(&run(&exe, &["list", "hostonlyifs"]).unwrap_or_default())
            .into_iter()
            .filter(|(name, ..)| adapters.contains(name))
            .flat_map(|(_, ip, mask)| subnet_hosts(&ip, &mask))
            .collect();
        Ok((macs, targets))
    })
    .await?;
    if macs.is_empty() {
        return Err("The VM has no host-only or bridged network adapter".into());
    }
    sweep(&targets).await;
    blocking(move || {
        let table = neighbors();
        let found: Vec<String> = macs.iter().flat_map(|(mac, _)| table.get(mac).cloned().unwrap_or_default()).collect();
        if found.is_empty() {
            Err("No address found: the VM may not be up yet, or it uses a bridged network (not scanned)".into())
        } else {
            Ok(found)
        }
    })
    .await
}

/// The running VM's screen as PNG bytes
#[tauri::command]
pub async fn vbox_screenshot(id: String) -> Result<tauri::ipc::Response, String> {
    check_id(&id)?;
    blocking(move || {
        let file = std::env::temp_dir().join(format!("ssh-gui-screen-{id}.png"));
        let path = file.to_string_lossy().into_owned();
        run(&vboxmanage(&config::load(SECTION)), &["controlvm", &id, "screenshotpng", &path])?;
        let bytes = std::fs::read(&file).map_err(|e| e.to_string());
        let _ = std::fs::remove_file(&file);
        Ok(tauri::ipc::Response::new(bytes?))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn reads_nics_and_disks() {
        let info = map(&[
            ("nic1", "nat"),
            ("macaddress1", "08002700A9D8"),
            ("cableconnected1", "on"),
            ("nic2", "hostonly"),
            ("hostonlyadapter2", "VirtualBox Host-Only Ethernet Adapter"),
            ("macaddress2", "080027F62AD9"),
            ("cableconnected2", "off"),
            ("nic3", "none"),
            ("storagecontrollername0", "IDE"),
            ("storagecontrollername1", "SATA"),
            ("IDE-0-0", "emptydrive"),
            ("IDE-1-0", "C:\\iso\\ol7.iso"),
            ("IDE-IsEjected-0-0", "off"),
            ("SATA-0-0", "D:\\vms\\disk001.vdi"),
            ("SATA-ImageUUID-0-0", "d93ac38d-b364-4e86-8433-7de51fd7e393"),
            ("SATA-1-0", "none"),
        ]);
        let nics = nics(&info);
        assert_eq!(nics.len(), 2);
        assert_eq!(nics[0].mac, "08:00:27:00:A9:D8");
        assert_eq!(nics[1].attachment.as_deref(), Some("VirtualBox Host-Only Ethernet Adapter"));
        assert!(!nics[1].connected);
        let disks = disks(&info);
        assert_eq!(disks.len(), 2);
        assert_eq!((disks[0].controller.as_str(), disks[0].optical), ("IDE", true));
        assert_eq!((disks[1].path.as_str(), disks[1].slot.as_str()), ("D:\\vms\\disk001.vdi", "0-0"));
    }

    #[test]
    fn reads_neighbor_tables() {
        let windows = "接口: 192.168.56.1 --- 0x9
  Internet 地址         物理地址              类型
  192.168.56.21         08-00-27-f6-2a-d9     动态
  192.168.56.255        ff-ff-ff-ff-ff-ff     静态
";
        let macos = "? (192.168.56.21) at 8:0:27:f6:2a:d9 on vboxnet0 ifscope [ethernet]";
        let linux = "192.168.56.21 dev vboxnet0 lladdr 08:00:27:f6:2a:d9 REACHABLE";
        for text in [windows, macos, linux] {
            assert_eq!(parse_neighbors(text).get("080027F62AD9"), Some(&vec!["192.168.56.21".to_string()]), "{text}");
        }
        assert_eq!(normalize_mac("8:0:27:f6:2a:d9").as_deref(), Some("080027F62AD9"));
        assert_eq!(normalize_mac("0x9"), None);
    }

    #[test]
    fn plans_subnet_sweeps() {
        let ifs = "Name:            VirtualBox Host-Only Ethernet Adapter
GUID: x
IPAddress:       192.168.56.1
NetworkMask:     255.255.255.0
HardwareAddress: 0a:00:27:00:00:0b
";
        let ifs = parse_hostonlyifs(&ifs.replace("
", "
"));
        assert_eq!(ifs, vec![("VirtualBox Host-Only Ethernet Adapter".into(), "192.168.56.1".into(), "255.255.255.0".into())]);
        let hosts = subnet_hosts("192.168.56.1", "255.255.255.0");
        assert_eq!(hosts.len(), 253);
        assert_eq!(hosts.first().unwrap().to_string(), "192.168.56.2");
        assert!(subnet_hosts("10.0.0.1", "255.0.0.0").is_empty());
    }

    #[test]
    fn normalizes_group_paths() {
        assert_eq!(group_path("MySQL"), "/MySQL");
        assert_eq!(group_path(" /lab/ zk / "), "/lab/zk");
        assert_eq!(group_path(""), "/");
    }

    #[test]
    fn orders_snapshot_tree() {
        let info = map(&[
            ("SnapshotName", "base"),
            ("SnapshotUUID", "00000000-0000-0000-0000-000000000001"),
            ("SnapshotName-1", "after install"),
            ("SnapshotUUID-1", "00000000-0000-0000-0000-000000000002"),
            ("SnapshotName-1-1", "lab"),
            ("SnapshotUUID-1-1", "00000000-0000-0000-0000-000000000003"),
            ("SnapshotDescription-1-1", "innodb lab"),
            ("SnapshotName-2", "other branch"),
            ("SnapshotUUID-2", "00000000-0000-0000-0000-000000000004"),
            ("CurrentSnapshotName", "lab"),
            ("CurrentSnapshotUUID", "00000000-0000-0000-0000-000000000003"),
        ]);
        let tree: Vec<_> = parse_snapshots(&info).into_iter().map(|s| (s.name, s.depth, s.current)).collect();
        assert_eq!(
            tree,
            vec![
                ("base".to_string(), 0, false),
                ("after install".to_string(), 1, false),
                ("lab".to_string(), 2, true),
                ("other branch".to_string(), 1, false),
            ]
        );
    }

    #[test]
    fn parses_vm_list() {
        let list = "\"MySQL 5.7_OL7\" {8e22398b-d8bb-4dd3-b348-9b1d47c4c151}\r\n\"a {b}\" {00000000-0000-0000-0000-000000000001}\n";
        assert_eq!(
            parse_list(list),
            vec![
                ("MySQL 5.7_OL7".to_string(), "8e22398b-d8bb-4dd3-b348-9b1d47c4c151".to_string()),
                ("a {b}".to_string(), "00000000-0000-0000-0000-000000000001".to_string()),
            ]
        );
    }

    #[test]
    fn parses_machinereadable_with_multiline_and_escapes() {
        let text = "name=\"MySQL 5.7_OL7\"\r\nmemory=2048\r\ndescription=\"- IP: 192.168.56.21/24\n- say \\\"hi\\\"\"\r\nVMState=\"running\"\r\n\"storagecontrollername0\"=\"IDE\"\r\n";
        let info = parse_machinereadable(text);
        assert_eq!(info["name"], "MySQL 5.7_OL7");
        assert_eq!(info["memory"], "2048");
        assert_eq!(info["description"], "- IP: 192.168.56.21/24\n- say \"hi\"");
        assert_eq!(info["VMState"], "running");
        assert_eq!(info["storagecontrollername0"], "IDE");
    }

    #[test]
    fn finds_ips_in_descriptions() {
        assert_eq!(ipv4s_in("- IP: 192.168.56.21/24, gw 192.168.56.1."), vec!["192.168.56.21", "192.168.56.1"]);
        assert!(ipv4s_in("version 7.2.22 and 300.1.1.1").is_empty());
    }

    #[test]
    fn reads_guest_ips() {
        let text = "Name: /VirtualBox/GuestInfo/Net/0/V4/IP, value: 10.0.2.15, timestamp: 1, flags: \n\
                    Name: /VirtualBox/GuestInfo/Net/0/MAC, value: 0800, timestamp: 1, flags: \n\
                    /VirtualBox/GuestInfo/Net/1/V4/IP = '192.168.56.21' @ 2026-12-11";
        assert_eq!(guest_ips(text), vec!["10.0.2.15", "192.168.56.21"]);
    }

    #[test]
    fn validates_ids_and_actions() {
        assert!(is_uuid("8e22398b-d8bb-4dd3-b348-9b1d47c4c151"));
        assert!(!is_uuid("--type"));
        assert!(!is_uuid("8e22398b-d8bb-4dd3-b348-9b1d47c4c15z"));
        assert!(power_args("poweroff").is_some());
        assert!(power_args("unregistervm").is_none());
    }
}
