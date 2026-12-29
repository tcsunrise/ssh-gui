import { Channel, invoke } from '@tauri-apps/api/core'

export interface HostEntry {
  name: string
  hostname?: string
  user?: string
  port?: number
  identity_file?: string
  proxy_jump?: string
  group?: string
  /** Unstructured options, kept verbatim */
  extra: [string, string][]
}

export interface KeyInfo {
  name: string
  path: string
  key_type: string
  fingerprint: string
  comment: string
}

export const listHosts = () => invoke<HostEntry[]>('list_hosts')
export const saveHost = (original: string | null, entry: HostEntry) =>
  invoke<void>('save_host', { original, entry })
export const deleteHost = (name: string) => invoke<void>('delete_host', { name })

export interface AppSettings {
  /** The window's close button hides it to the tray instead of quitting */
  close_to_tray: boolean
  /** Start at login, hidden in the tray */
  autostart: boolean
}

export const appSettingsGet = () => invoke<AppSettings>('app_settings_get')
export const appSettingsSet = (s: AppSettings) => invoke<AppSettings>('app_settings_set', { closeToTray: s.close_to_tray, autostart: s.autostart })

/** The login password saved for an alias in the OS credential store */
export const passwordGet = (alias: string) => invoke<string | null>('password_get', { alias })
/** Save the alias's password; empty or null forgets it */
export const passwordSet = (alias: string, password: string | null) => invoke<void>('password_set', { alias, password })

export interface ImportResult {
  added: number
  skipped: string[]
}

export const importHosts = (entries: HostEntry[]) => invoke<ImportResult>('import_hosts', { entries })

export const listKeys = () => invoke<KeyInfo[]>('list_keys')
export const generateKey = (keyType: string, name: string, comment: string, passphrase: string) =>
  invoke<void>('generate_key', { keyType, name, comment, passphrase })
export const readPublicKey = (path: string) => invoke<string>('read_public_key', { path })
export const deleteKey = (path: string) => invoke<void>('delete_key', { path })


export interface KnownHost {
  line: string
  hosts: string[]
  hashed: boolean
  key_type: string
  marker?: string
}

export const listKnownHosts = () => invoke<KnownHost[]>('list_known_hosts')
export const removeKnownHosts = (lines: string[]) => invoke<number>('remove_known_hosts', { lines })

export type SshFileName = 'config' | 'known_hosts'

export interface SshFile {
  path: string
  exists: boolean
  content: string
}

export const readSshFile = (name: SshFileName) => invoke<SshFile>('read_ssh_file', { name })
export const revealSshFile = (name: SshFileName) => invoke<void>('reveal_ssh_file', { name })

export type DeployOutcome = 'added' | 'exists'

export const deployKey = (host: string, keyPath: string, user: string | null, password: string) =>
  invoke<DeployOutcome>('deploy_key', { host, keyPath, user, password })

/** Built-in terminal: output arrives as raw bytes on `onData`, `onExit` fires once with the exit code */
export const shellOpen = (
  alias: string,
  cols: number,
  rows: number,
  onData: Channel<ArrayBuffer | number[]>,
  onExit: Channel<number | null>,
  cwd?: string,
) => invoke<number>('shell_open', { alias, cols, rows, onData, onExit, cwd: cwd ?? null })
export const shellWrite = (id: number, data: string) => invoke<void>('shell_write', { id, data })
export const shellResize = (id: number, cols: number, rows: number) => invoke<void>('shell_resize', { id, cols, rows })
export const shellClose = (id: number) => invoke<void>('shell_close', { id })

export interface RemoteFile {
  name: string
  path: string
  kind: 'dir' | 'file' | 'link'
  /** True for directories and links to directories */
  is_dir: boolean
  size: number
  /** Seconds since the Unix epoch */
  modified?: number
  permissions: string
}

export interface TransferProgress {
  done: number
  total: number
}

/** SFTP over a built-in terminal session; calls wait while that session is still logging in */
export const sftpHome = (id: number) => invoke<string>('sftp_home', { id })
export const sftpList = (id: number, path: string) => invoke<RemoteFile[]>('sftp_list', { id, path })
export const sftpMkdir = (id: number, path: string) => invoke<void>('sftp_mkdir', { id, path })
export const sftpRename = (id: number, from: string, to: string) => invoke<void>('sftp_rename', { id, from, to })
export const sftpRemove = (id: number, paths: string[]) => invoke<void>('sftp_remove', { id, paths })
/** Download each `[remote, local]` pair to its local path */
export const sftpDownload = (id: number, items: [string, string][], onProgress: Channel<TransferProgress>) =>
  invoke<void>('sftp_download', { id, items, onProgress })
export const sftpUpload = (id: number, local: string[], remoteDir: string, onProgress: Channel<TransferProgress>) =>
  invoke<void>('sftp_upload', { id, local, remoteDir, onProgress })

/** Claude bridge: the local MCP server that lets an agent use shared consoles */
export interface BridgeStatus {
  enabled: boolean
  port: number
  auto_share: boolean
  token: string
  url: string
  config_path: string
  running: boolean
  error: string | null
}

export const bridgeStatus = () => invoke<BridgeStatus>('bridge_status')
export const bridgeUpdate = (enabled: boolean, port: number, autoShare: boolean) =>
  invoke<BridgeStatus>('bridge_update', { enabled, port, autoShare })
export const bridgeRegenerateToken = () => invoke<BridgeStatus>('bridge_regenerate_token')
export const bridgeRespond = (id: number, text: string, isError: boolean) =>
  invoke<void>('bridge_respond', { id, text, isError })

/** VirtualBox, through VBoxManage */
export interface VboxStatus {
  available: boolean
  version: string | null
  path: string
  custom_path: string | null
  error: string | null
}

export interface VmInfo {
  id: string
  name: string
  group: string
  os: string
  memory_mb: number
  cpus: number
  state: string
  state_since: string
  description: string
  ips: { address: string; source: 'guest' | 'arp' | 'description' }[]
  link: string | null
}

export type VmAction = 'start_headless' | 'start_gui' | 'acpi_shutdown' | 'poweroff' | 'savestate' | 'pause' | 'resume' | 'reset'

export const vboxStatus = () => invoke<VboxStatus>('vbox_status')
export const vboxSetPath = (path: string | null) => invoke<void>('vbox_set_path', { path })
export const vboxList = () => invoke<VmInfo[]>('vbox_list')
export const vboxPower = (id: string, action: VmAction) => invoke<void>('vbox_power', { id, action })
export const vboxSetLink = (id: string, alias: string | null) => invoke<void>('vbox_set_link', { id, alias })
/** Resolves once the host's SSH port accepts connections */
export const waitTcp = (alias: string, secs: number) => invoke<void>('wait_tcp', { alias, secs })

export interface VmNic {
  slot: number
  kind: string
  attachment: string | null
  mac: string
  connected: boolean
}

export interface VmDisk {
  controller: string
  slot: string
  path: string
  optical: boolean
}

export interface VmDetails {
  os: string
  /** VirtualBox group, e.g. `/MySQL`; `/` when ungrouped */
  group: string
  cpus: number
  memory_mb: number
  description: string
  state: string
  nics: VmNic[]
  disks: VmDisk[]
}

export interface VmSnapshot {
  uuid: string
  name: string
  description: string
  depth: number
  current: boolean
}

export const vboxDetails = (id: string) => invoke<VmDetails>('vbox_details', { id })
export const vboxModify = (id: string, cpus: number, memoryMb: number, description: string, group: string) =>
  invoke<void>('vbox_modify', { id, cpus, memoryMb, description, group })
export const vboxSnapshots = (id: string) => invoke<VmSnapshot[]>('vbox_snapshots', { id })
export const vboxSnapshotTake = (id: string, name: string, description: string) =>
  invoke<void>('vbox_snapshot_take', { id, name, description })
export const vboxSnapshotRestore = (id: string, snapshot: string) => invoke<void>('vbox_snapshot_restore', { id, snapshot })
export const vboxSnapshotDelete = (id: string, snapshot: string) => invoke<void>('vbox_snapshot_delete', { id, snapshot })
/** Sweeps the VM's host-only network so its IP shows up in the ARP table; returns the IPs found */
export const vboxFindIp = (id: string) => invoke<string[]>('vbox_find_ip', { id })
/** PNG of the running VM's screen */
export const vboxScreenshot = (id: string) => invoke<ArrayBuffer>('vbox_screenshot', { id })

export interface IpSuggestion {
  ip: string | null
  prefix: number
  network: string
  used: string[]
}

export interface CloneRequest {
  source: string
  name: string
  linked: boolean
  ip: string
  prefix: number
  hostname: string
  regen_machine_id: boolean
  /** SSH host of the source VM, used to log in to the clone */
  login: string
}

/** Scans the VM's host-only network and suggests a free address for a clone */
export const vboxSuggestIp = (id: string) => invoke<IpSuggestion>('vbox_suggest_ip', { id })
/** Clones a VM and moves the clone to its own host-only address; progress lines arrive on `onProgress` */
export const vboxClone = (request: CloneRequest, onProgress: Channel<string>) =>
  invoke<{ id: string; name: string }>('vbox_clone', { request, onProgress })

export interface AboutInfo {
  name: string
  version: string
  tauri: string
  os: string
  arch: string
  repo: string
}

export type ProjectPage = 'homepage' | 'releases' | 'issue'
/** Opens one of the project's GitHub pages in the browser */
export const openProjectPage = (page: ProjectPage) => invoke<void>('open_project_page', { page })
