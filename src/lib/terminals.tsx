import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

export interface TerminalTab {
  key: number
  alias: string
  /** User-given console name; unnamed consoles are numbered per connection */
  name?: string
  /** Directory the console starts in (not restored) */
  cwd?: string
  /** Shared with Claude through the bridge (never restored: sharing is a per-run choice) */
  shared?: boolean
  /** Restored from the last run: connects when first shown rather than at once */
  restored?: boolean
  /** A console, or the SFTP browser of the console `via` */
  kind: 'shell' | 'sftp'
  via?: number
  /** False once the remote shell has ended (the console stays open for reconnecting) */
  alive: boolean
  /** Backend session id while connected; SFTP runs over it */
  sessionId: number | null
}

interface TerminalsState {
  tabs: TerminalTab[]
  active: number | null
  setActive: (key: number) => void
  /** Whether the docked panel is expanded (sessions keep running while it is collapsed) */
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  panelHeight: number
  setPanelHeight: (height: number) => void
  /** Start a new console for `alias`, optionally in directory `cwd` */
  open: (alias: string, cwd?: string) => void
  /** Show the SFTP browser running over console `via` */
  openFiles: (via: number) => void
  close: (key: number) => void
  closeAll: () => void
  update: (key: number, patch: Partial<Pick<TerminalTab, 'alive' | 'sessionId'>>) => void
  /** Rename a console; an empty name restores the default */
  rename: (key: number, name: string) => void
  setShared: (key: number, shared: boolean) => void
}

const TerminalsContext = createContext<TerminalsState | null>(null)

const HEIGHT_KEY = 'terminalHeight'
const SESSIONS_KEY = 'terminalSessions'
const DEFAULT_HEIGHT = 320

let nextKey = 1

/** What survives a restart: the open consoles and their names */
interface SavedSession {
  alias: string
  name?: string
}

function savedSessions(): TerminalTab[] {
  try {
    const saved: SavedSession[] = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? '[]')
    return saved
      .filter((s) => typeof s?.alias === 'string')
      .map((s) => ({
        key: nextKey++,
        alias: s.alias,
        name: typeof s.name === 'string' && s.name ? s.name : undefined,
        restored: true,
        kind: 'shell',
        alive: false,
        sessionId: null,
      }))
  } catch {
    return []
  }
}

function savedHeight() {
  try {
    return Number(localStorage.getItem(HEIGHT_KEY)) || DEFAULT_HEIGHT
  } catch {
    return DEFAULT_HEIGHT
  }
}

export function TerminalsProvider({ children }: { children: ReactNode }) {
  const [tabs, setTabs] = useState<TerminalTab[]>(savedSessions)
  const [active, setActive] = useState<number | null>(() => tabs[0]?.key ?? null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelHeight, setPanelHeight] = useState(savedHeight)

  useEffect(() => {
    try {
      localStorage.setItem(HEIGHT_KEY, String(Math.round(panelHeight)))
    } catch {
      // storage unavailable; the height just won't persist
    }
  }, [panelHeight])

  useEffect(() => {
    const saved: SavedSession[] = tabs.filter((t) => t.kind === 'shell').map(({ alias, name }) => ({ alias, name }))
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(saved))
    } catch {
      // storage unavailable; sessions just won't be restored
    }
  }, [tabs])

  const open = useCallback((alias: string, cwd?: string) => {
    const key = nextKey++
    setTabs((t) => [...t, { key, alias, cwd, kind: 'shell', alive: true, sessionId: null }])
    setActive(key)
    setPanelOpen(true)
  }, [])

  const openFiles = useCallback(
    (via: number) => {
      const existing = tabs.find((t) => t.kind === 'sftp' && t.via === via)
      const console = tabs.find((t) => t.key === via)
      if (!console) return
      const key = existing?.key ?? nextKey++
      if (!existing) setTabs((t) => [...t, { key, alias: console.alias, kind: 'sftp', via, alive: true, sessionId: null }])
      setActive(key)
      setPanelOpen(true)
    },
    [tabs],
  )

  const close = useCallback(
    (key: number) => {
      // A console takes its SFTP browser with it
      const gone = new Set(tabs.filter((t) => t.key === key || t.via === key).map((t) => t.key))
      const i = tabs.findIndex((tab) => tab.key === key)
      const rest = tabs.filter((tab) => !gone.has(tab.key))
      setTabs(rest)
      // Activate the neighbour, the way browser tabs do
      if (active !== null && gone.has(active)) setActive(rest[Math.min(i, rest.length - 1)]?.key ?? null)
      if (!rest.length) setPanelOpen(false)
    },
    [tabs, active],
  )

  const closeAll = useCallback(() => {
    setTabs([])
    setActive(null)
    setPanelOpen(false)
  }, [])

  const update = useCallback((key: number, patch: Partial<Pick<TerminalTab, 'alive' | 'sessionId'>>) => {
    setTabs((t) => t.map((tab) => (tab.key === key ? { ...tab, ...patch } : tab)))
  }, [])

  const rename = useCallback((key: number, name: string) => {
    const trimmed = name.trim()
    setTabs((t) => t.map((tab) => (tab.key === key ? { ...tab, name: trimmed || undefined } : tab)))
  }, [])

  const setShared = useCallback((key: number, shared: boolean) => {
    setTabs((t) => t.map((tab) => (tab.key === key ? { ...tab, shared } : tab)))
  }, [])

  return (
    <TerminalsContext.Provider
      value={{
        tabs,
        active,
        setActive,
        panelOpen,
        setPanelOpen,
        panelHeight,
        setPanelHeight,
        open,
        openFiles,
        close,
        closeAll,
        update,
        rename,
        setShared,
      }}
    >
      {children}
    </TerminalsContext.Provider>
  )
}

export function useTerminals() {
  const ctx = useContext(TerminalsContext)
  if (!ctx) throw new Error('useTerminals must be used inside TerminalsProvider')
  return ctx
}
