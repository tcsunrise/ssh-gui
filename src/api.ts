import { invoke } from '@tauri-apps/api/core'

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

export const openTerminal = (name: string) => invoke<void>('open_terminal', { name })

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
