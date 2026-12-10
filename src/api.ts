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
export const sftpRemove = (id: number, path: string) => invoke<void>('sftp_remove', { id, path })
export const sftpDownload = (id: number, remote: string, local: string, onProgress: Channel<TransferProgress>) =>
  invoke<void>('sftp_download', { id, remote, local, onProgress })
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
