//! Clone a VM and give the copy its own host-only address, without it ever
//! showing up on the network with the source's address.
//!
//! The clone boots with its host-only cable unplugged. A temporary NAT port
//! forward (127.0.0.1:<port> → guest 22) lets us log in with the source's SSH
//! settings and rewrite the NetworkManager connection; then the cable goes
//! back in and the forward is removed.

use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::io::AsyncReadExt;

use super::*;
use crate::shell::shell_quote;

/// Name of the temporary NAT port forward
const SETUP_RULE: &str = "sshgui-setup";
/// Addresses below `.FIRST_HOST` are left for gateways and the like
const FIRST_HOST: u32 = 10;

#[derive(Serialize)]
pub struct IpSuggestion {
    /// First free address, if any
    ip: Option<String>,
    prefix: u32,
    /// e.g. `192.168.56.0/24`
    network: String,
    /// Addresses known to be taken
    used: Vec<String>,
}

/// The host-only network of a VM: (host adapter address, netmask)
fn host_only_network(exe: &PathBuf, info: &HashMap<String, String>) -> Result<(Ipv4Addr, Ipv4Addr), String> {
    let adapters: Vec<String> = reachable_macs(info).into_iter().filter_map(|(_, a)| a).collect();
    let adapter = adapters.first().ok_or("The VM has no host-only network adapter")?;
    let (_, ip, mask) = parse_hostonlyifs(&run(exe, &["list", "hostonlyifs"])?)
        .into_iter()
        .find(|(name, ..)| name == adapter)
        .ok_or_else(|| format!("Host-only adapter {adapter} not found"))?;
    match (ip.parse(), mask.parse()) {
        (Ok(ip), Ok(mask)) => Ok((ip, mask)),
        _ => Err(format!("{adapter} has no usable address ({ip}/{mask})")),
    }
}

/// The lowest address from `.FIRST_HOST` up that nobody uses
fn pick_free(host: Ipv4Addr, mask: Ipv4Addr, used: &HashSet<String>) -> Option<Ipv4Addr> {
    let network = u32::from(host) & u32::from(mask);
    subnet_hosts(&host.to_string(), &mask.to_string())
        .into_iter()
        .filter(|a| u32::from(*a) - network >= FIRST_HOST)
        .find(|a| !used.contains(&a.to_string()))
}

/// Every address that is or may be taken: live ones (ARP), the VMs' known
/// addresses (descriptions, ARP by MAC) and the hosts in ~/.ssh/config
async fn used_addresses(exe: PathBuf) -> Result<HashSet<String>, String> {
    let mut used: HashSet<String> = blocking(move || {
        let table = neighbors();
        let mut used: HashSet<String> = table.values().flatten().cloned().collect();
        for (_, id) in parse_list(&run(&exe, &["list", "vms"])?) {
            let Ok(info) = showvminfo(&exe, &id) else { continue };
            used.extend(ipv4s_in(info.get("description").map(String::as_str).unwrap_or("")));
            for (mac, _) in reachable_macs(&info) {
                used.extend(table.get(&mac).cloned().unwrap_or_default());
            }
        }
        Ok(used)
    })
    .await?;
    for host in crate::ssh_config::list_hosts().await.unwrap_or_default() {
        used.extend(host.hostname.into_iter().flat_map(|h| ipv4s_in(&h)));
    }
    Ok(used)
}

/// Scan the source VM's host-only network and suggest a free address for a clone
#[tauri::command]
pub async fn vbox_suggest_ip(id: String) -> Result<IpSuggestion, String> {
    check_id(&id)?;
    let exe = vboxmanage(&config::load(SECTION));
    let (host, mask) = {
        let exe = exe.clone();
        blocking(move || host_only_network(&exe, &showvminfo(&exe, &id)?)).await?
    };
    sweep(&subnet_hosts(&host.to_string(), &mask.to_string())).await;
    let used = used_addresses(exe).await?;
    let prefix = u32::from(mask).leading_ones();
    let network = Ipv4Addr::from(u32::from(host) & u32::from(mask));
    // Only this network's host addresses: the ARP table and ~/.ssh/config also hold other
    // networks, multicast and broadcast addresses
    let hosts: HashSet<Ipv4Addr> = subnet_hosts(&host.to_string(), &mask.to_string()).into_iter().chain([host]).collect();
    let mut used_list: Vec<Ipv4Addr> = used.iter().filter_map(|a| a.parse().ok()).filter(|a| hosts.contains(a)).collect();
    used_list.sort();
    let used_list: Vec<String> = used_list.into_iter().map(|a| a.to_string()).collect();
    Ok(IpSuggestion {
        ip: pick_free(host, mask, &used).map(|a| a.to_string()),
        prefix,
        network: format!("{network}/{prefix}"),
        used: used_list,
    })
}

#[derive(Deserialize)]
pub struct CloneRequest {
    source: String,
    name: String,
    /// Linked clone (shares the source's disk through a snapshot) instead of a full copy
    linked: bool,
    ip: String,
    prefix: u32,
    /// New guest hostname; empty keeps the source's
    hostname: String,
    regen_machine_id: bool,
    /// SSH host of the source: its user and keys log in to the clone
    login: String,
}

#[derive(Serialize)]
pub struct CloneResult {
    id: String,
    name: String,
}

/// Lowercase letters, digits and `-`, at most 63 characters
fn hostname_of(text: &str) -> String {
    let name: String = text.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let name = name.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    name.chars().take(63).collect::<String>().trim_end_matches('-').to_string()
}

/// The source's description with its address replaced by the clone's
fn clone_description(source: &str, old: &str, new: &str, prefix: u32) -> String {
    if !old.is_empty() && source.contains(old) {
        source.replace(old, new)
    } else if source.trim().is_empty() {
        format!("- IP: {new}/{prefix}")
    } else {
        format!("{}\n- IP: {new}/{prefix}", source.trim_end())
    }
}

/// Shell script that moves the NetworkManager connection of the NIC with `mac` to `address`
fn setup_script(mac: &str, old_ip: &str, address: &str, hostname: &str, regen_machine_id: bool) -> String {
    let mut script = format!(
        r#"set -e
MAC={mac}
OLD={old}
NEW={new}
IF=$(ip -o link | awk -v m="$MAC" 'tolower($0) ~ m {{ sub(/:$/, "", $2); print $2; exit }}')
[ -n "$IF" ] || {{ echo "No network interface with MAC $MAC" >&2; exit 1; }}
CON=$(nmcli -t -f NAME,DEVICE con show | awk -F: -v i="$IF" '$2 == i {{ print $1; exit }}')
if [ -z "$CON" ]; then
  for c in $(nmcli -t -f UUID con show); do
    if nmcli -t -f ipv4.addresses,connection.interface-name con show "$c" | grep -qE "^(ipv4.addresses:.*$OLD/|connection.interface-name:$IF\$)"; then
      CON=$c
      break
    fi
  done
fi
if [ -n "$CON" ]; then
  nmcli con modify "$CON" connection.interface-name "$IF" 802-3-ethernet.mac-address "" ipv4.method manual ipv4.addresses "$NEW" connection.autoconnect yes
else
  nmcli con add type ethernet ifname "$IF" con-name "$IF" ipv4.method manual ipv4.addresses "$NEW" connection.autoconnect yes >/dev/null
fi
echo "Configured $IF ($NEW)"
"#,
        mac = shell_quote(&mac.to_ascii_lowercase()),
        old = shell_quote(old_ip),
        new = shell_quote(address),
    );
    if !hostname.is_empty() {
        script += &format!("hostnamectl set-hostname {}\necho \"Hostname {hostname}\"\n", shell_quote(hostname));
    }
    if regen_machine_id {
        script += "rm -f /etc/machine-id /var/lib/dbus/machine-id\nsystemd-machine-id-setup >/dev/null\necho \"New machine-id\"\n";
    }
    script
}

/// Run a root script on the clone through the temporary port forward, logging in as `login`
fn run_over_forward(login: &str, port: u16, script: &str) -> Result<String, String> {
    use std::io::Write;
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut cmd = Command::new("ssh");
    cmd.args(["-o", "HostName=127.0.0.1", "-p", &port.to_string()])
        .args(["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", &format!("UserKnownHostsFile={null}")])
        .args(["-o", "LogLevel=ERROR", "-o", "ConnectTimeout=15", "-o", "ProxyJump=none"])
        .arg("--")
        .arg(login)
        .arg(r#"if [ "$(id -u)" = 0 ]; then exec sh -s; else exec sudo -n sh -s; fi"#)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Cannot run ssh: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(script.as_bytes());
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { format!("Setup script failed ({})", out.status) } else { err })
    }
}

/// Wait until an SSH server answers with its banner (a NAT forward accepts connections before the guest listens)
async fn wait_ssh(host: &str, port: u16, secs: u64) -> bool {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < deadline {
        if let Ok(Ok(mut stream)) = tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect((host, port))).await {
            let mut banner = [0u8; 4];
            if let Ok(Ok(_)) = tokio::time::timeout(Duration::from_secs(5), stream.read_exact(&mut banner)).await {
                if &banner == b"SSH-" {
                    return true;
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    false
}

/// UUID printed by `snapshot take`, else the VM's current snapshot
fn take_snapshot(exe: &PathBuf, id: &str, name: &str, live: bool) -> Result<String, String> {
    let mut args = vec!["snapshot", id, "take", name, "--description", "Taken by SSH GUI to clone the VM"];
    if live {
        args.push("--live");
    }
    let out = run(exe, &args)?;
    if let Some(uuid) = out.split(|c: char| !(c.is_ascii_hexdigit() || c == '-')).find(|t| is_uuid(t)) {
        return Ok(uuid.to_string());
    }
    let list = parse_machinereadable(&run(exe, &["snapshot", id, "list", "--machinereadable"])?);
    list.get("CurrentSnapshotUUID").cloned().ok_or_else(|| "Cannot find the snapshot just taken".into())
}

/// A free TCP port on the host for the temporary forward
fn free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener.local_addr().map(|a| a.port()).map_err(|e| e.to_string())
}

fn check_request(req: &CloneRequest) -> Result<Ipv4Addr, String> {
    check_id(&req.source)?;
    let name = req.name.trim();
    if name.is_empty() || name.starts_with('-') {
        return Err("Give the clone a name (not starting with -)".into());
    }
    if !is_safe_alias(&req.login) {
        return Err(format!("Not a host alias: {}", req.login));
    }
    if !(8..=30).contains(&req.prefix) {
        return Err(format!("Bad network prefix /{}", req.prefix));
    }
    req.ip.parse::<Ipv4Addr>().map_err(|_| format!("Not an IPv4 address: {}", req.ip))
}

/// Clone `source` as `name`, give it `ip`, and return the new VM. Progress lines go to `on_progress`.
#[tauri::command]
pub async fn vbox_clone(request: CloneRequest, on_progress: Channel<String>) -> Result<CloneResult, String> {
    let ip = check_request(&request)?;
    let say = |msg: &str| _ = on_progress.send(msg.to_string());
    let exe = vboxmanage(&config::load(SECTION));
    let name = request.name.trim().to_string();
    let old_ip = crate::ssh_config::resolve(&request.login)?.hostname;
    let address = format!("{ip}/{}", request.prefix);
    let hostname = hostname_of(&request.hostname);

    // 1. Snapshot the source (also lets a running VM be cloned) and clone from it
    say(if request.linked { "Taking a base snapshot…" } else { "Taking a temporary snapshot…" });
    let source = showvminfo(&exe, &request.source)?;
    if parse_list(&run(&exe, &["list", "vms"])?).iter().any(|(n, _)| n == &name) {
        return Err(format!("A VM named {name} already exists"));
    }
    let running = matches!(source.get("VMState").map(String::as_str), Some("running" | "paused"));
    let snap_name = if request.linked { format!("Base for {name}") } else { format!("SSH GUI clone {name}") };
    let snapshot = {
        let (exe, id) = (exe.clone(), request.source.clone());
        blocking(move || take_snapshot(&exe, &id, &snap_name, running)).await?
    };
    say(if request.linked { "Creating linked clone…" } else { "Copying disks (full clone)…" });
    let cloned = {
        let (exe, id, name, snapshot, linked) = (exe.clone(), request.source.clone(), name.clone(), snapshot.clone(), request.linked);
        let group = source.get("groups").cloned().unwrap_or_default();
        blocking(move || {
            let mut args = vec!["clonevm", &id, "--snapshot", &snapshot, "--name", &name, "--register", "--mode", "machine"];
            if linked {
                args.extend(["--options", "link"]);
            }
            let groups = format!("--groups={group}");
            if !group.is_empty() && group != "/" {
                args.push(&groups);
            }
            run(&exe, &args).map(|_| ())
        })
        .await
    };
    if !request.linked {
        // A full clone no longer needs the snapshot
        let (exe, id, snapshot) = (exe.clone(), request.source.clone(), snapshot.clone());
        let _ = blocking(move || run(&exe, &["snapshot", &id, "delete", &snapshot]).map(|_| ())).await;
    }
    cloned?;

    // 2. Unplug the host-only cable, add the setup forward, update the description, boot
    let info = showvminfo(&exe, &name)?;
    let id = info.get("UUID").cloned().ok_or("Cannot find the clone")?;
    let all = nics(&info);
    let host_only = all.iter().find(|n| n.kind == "hostonly").ok_or("The VM has no host-only network adapter")?;
    let nat = all.iter().find(|n| n.kind == "nat").ok_or("The VM needs a NAT adapter to be set up")?;
    let port = free_port()?;
    say("Booting the clone (host-only network unplugged)…");
    {
        let (exe, id) = (exe.clone(), id.clone());
        let (hslot, nslot) = (host_only.slot, nat.slot);
        let description = clone_description(source.get("description").map(String::as_str).unwrap_or(""), &old_ip, &ip.to_string(), request.prefix);
        blocking(move || {
            let cable = format!("--cableconnected{hslot}");
            let natpf = format!("--natpf{nslot}");
            let rule = format!("{SETUP_RULE},tcp,127.0.0.1,{port},,22");
            run(&exe, &["modifyvm", &id, &cable, "off", &natpf, &rule, "--description", &description])?;
            run(&exe, &["startvm", &id, "--type", "headless"]).map(|_| ())
        })
        .await?;
    }

    // 3. Log in through the forward and move the connection to the new address
    say("Waiting for SSH on the clone…");
    if !wait_ssh("127.0.0.1", port, 180).await {
        return Err(format!("{name} did not answer SSH within 3 minutes; it is left running for you to check"));
    }
    say(&format!("Setting {address}{}…", if hostname.is_empty() { String::new() } else { format!(", hostname {hostname}") }));
    let script = setup_script(&host_only.mac, &old_ip, &address, &hostname, request.regen_machine_id);
    let login = request.login.clone();
    let output = blocking(move || run_over_forward(&login, port, &script)).await?;
    for line in output.lines() {
        say(line);
    }

    // 4. Plug the cable back in, wait for the new address, drop the forward
    say("Connecting the host-only network…");
    {
        let (exe, id, slot) = (exe.clone(), id.clone(), host_only.slot);
        blocking(move || run(&exe, &["controlvm", &id, &format!("setlinkstate{slot}"), "on"]).map(|_| ())).await?;
    }
    let mut up = wait_ssh(&ip.to_string(), 22, 45).await;
    if !up {
        say("Bringing the connection up…");
        let login = request.login.clone();
        let mac = host_only.mac.to_ascii_lowercase();
        let script = format!(
            "IF=$(ip -o link | awk -v m={} 'tolower($0) ~ m {{ sub(/:$/, \"\", $2); print $2; exit }}')\nnmcli device connect \"$IF\" >/dev/null\n",
            shell_quote(&mac)
        );
        let _ = blocking(move || run_over_forward(&login, port, &script)).await;
        up = wait_ssh(&ip.to_string(), 22, 30).await;
    }
    {
        let (exe, id, slot) = (exe.clone(), id.clone(), nat.slot);
        let _ = blocking(move || run(&exe, &["controlvm", &id, &format!("natpf{slot}"), "delete", SETUP_RULE]).map(|_| ())).await;
    }
    if !up {
        return Err(format!("{name} was set to {address} but does not answer SSH there yet"));
    }
    say(&format!("{name} is up at {ip}"));
    Ok(CloneResult { id, name })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_first_free_address_from_ten() {
        let host: Ipv4Addr = "192.168.56.1".parse().unwrap();
        let mask: Ipv4Addr = "255.255.255.0".parse().unwrap();
        let used: HashSet<String> = ["192.168.56.10", "192.168.56.11", "192.168.56.21"].iter().map(|s| s.to_string()).collect();
        assert_eq!(pick_free(host, mask, &used), Some("192.168.56.12".parse().unwrap()));
        let full: HashSet<String> = (10..255).map(|n| format!("192.168.56.{n}")).collect();
        assert_eq!(pick_free(host, mask, &full), None);
    }

    #[test]
    fn makes_hostnames_and_descriptions() {
        assert_eq!(hostname_of("MySQL 5.7_OL7 clone"), "mysql-5-7-ol7-clone");
        assert_eq!(hostname_of("--"), "");
        assert_eq!(clone_description("- IP: 192.168.56.21/24", "192.168.56.21", "192.168.56.12", 24), "- IP: 192.168.56.12/24");
        assert_eq!(clone_description("", "192.168.56.21", "192.168.56.12", 24), "- IP: 192.168.56.12/24");
        assert_eq!(clone_description("lab box", "10.0.0.1", "192.168.56.12", 24), "lab box\n- IP: 192.168.56.12/24");
    }

    #[test]
    fn quotes_everything_in_the_setup_script() {
        let script = setup_script("08:00:27:AB:CD:EF", "192.168.56.21", "192.168.56.12/24", "lab-2", true);
        assert!(script.contains("MAC='08:00:27:ab:cd:ef'"));
        assert!(script.contains("NEW='192.168.56.12/24'"));
        assert!(script.contains("hostnamectl set-hostname 'lab-2'"));
        assert!(script.contains("systemd-machine-id-setup"));
        assert!(!setup_script("m", "o", "n", "", false).contains("hostnamectl"));
    }
}
