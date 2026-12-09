import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

export interface TerminalTab {
  key: number
  alias: string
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
  /** Start a new console for `alias` */
  open: (alias: string) => void
  /** Show the SFTP browser running over console `via` */
  openFiles: (via: number) => void
  close: (key: number) => void
  closeAll: () => void
  update: (key: number, patch: Partial<Pick<TerminalTab, 'alive' | 'sessionId'>>) => void
}

const TerminalsContext = createContext<TerminalsState | null>(null)

const HEIGHT_KEY = 'terminalHeight'
const DEFAULT_HEIGHT = 320

let nextKey = 1

function savedHeight() {
  try {
    return Number(localStorage.getItem(HEIGHT_KEY)) || DEFAULT_HEIGHT
  } catch {
    return DEFAULT_HEIGHT
  }
}

export function TerminalsProvider({ children }: { children: ReactNode }) {
  const [tabs, setTabs] = useState<TerminalTab[]>([])
  const [active, setActive] = useState<number | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelHeight, setPanelHeight] = useState(savedHeight)

  useEffect(() => {
    try {
      localStorage.setItem(HEIGHT_KEY, String(Math.round(panelHeight)))
    } catch {
      // storage unavailable; the height just won't persist
    }
  }, [panelHeight])

  const open = useCallback((alias: string) => {
    const key = nextKey++
    setTabs((t) => [...t, { key, alias, kind: 'shell', alive: true, sessionId: null }])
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
