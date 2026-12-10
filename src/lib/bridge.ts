import { useEffect, useRef } from 'react'
import { listen } from '@tauri-apps/api/event'
import { useQuery } from '@tanstack/react-query'
import type { Terminal } from '@xterm/xterm'
import { bridgeRespond, bridgeStatus, shellWrite } from '@/api'
import { type TerminalTab, useTerminals } from '@/lib/terminals'
import { errorText } from '@/lib/utils'

/** xterm instances by console key; read by screenshots and the bridge */
export const xterms = new Map<number, Terminal>()

const MAX_LINES = 2000
const MAX_CHARS = 100_000

const KEYS: Record<string, string> = {
  enter: '\r',
  tab: '\t',
  esc: '\x1b',
  backspace: '\x7f',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  'ctrl-c': '\x03',
  'ctrl-d': '\x04',
  'ctrl-z': '\x1a',
}

interface BridgeRequest {
  id: number
  tool: string
  args: Record<string, unknown>
}

class ToolError extends Error {}

export function useBridgeStatus() {
  return useQuery({ queryKey: ['bridge'], queryFn: bridgeStatus })
}

/** Whether Claude may use this console */
export function isShared(tab: TerminalTab, autoShare: boolean) {
  return tab.kind === 'shell' && (autoShare || !!tab.shared)
}

/** Buffer lines [from, to) as text, wrapped lines joined, trailing blank lines dropped */
function bufferText(term: Terminal, from: number, to: number) {
  const buffer = term.buffer.active
  const out: string[] = []
  for (let y = Math.max(0, from); y < to; y++) {
    const line = buffer.getLine(y)
    if (!line) continue
    const text = line.translateToString(true)
    if (line.isWrapped && out.length) out[out.length - 1] += text
    else out.push(text)
  }
  while (out.length && !out[out.length - 1].trim()) out.pop()
  let text = out.slice(-MAX_LINES).join('\n')
  if (text.length > MAX_CHARS) text = '[...truncated]\n' + text.slice(-MAX_CHARS)
  return out.length > MAX_LINES ? `[...${out.length - MAX_LINES} earlier lines omitted]\n${text}` : text
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** `clear` at the start of a command: it would wipe the history the user wants to keep */
const LEADING_CLEAR = /^\s*clear\s*(;|&&|$)\s*/

/** Type a command, then wait until the output has been quiet for `idleMs` */
async function runCommand(term: Terminal, sessionId: number, command: string, timeoutSecs: number, idleMs: number) {
  while (LEADING_CLEAR.test(command)) command = command.replace(LEADING_CLEAR, '')
  if (!command.trim()) throw new ToolError('Clearing the screen is not allowed: the user keeps the whole session as a record')
  const marker = term.registerMarker(0)
  let last = Date.now()
  const sub = term.onWriteParsed(() => (last = Date.now()))
  const start = Date.now()
  try {
    await shellWrite(sessionId, command + '\r')
    let timedOut = false
    for (;;) {
      await sleep(100)
      const now = Date.now()
      if (now - start >= 300 && now - last >= idleMs) break
      if (now - start >= timeoutSecs * 1000) {
        timedOut = true
        break
      }
    }
    const buffer = term.buffer.active
    const from = marker && !marker.isDisposed ? marker.line : buffer.baseY
    const text = bufferText(term, from, buffer.length)
    return timedOut ? `${text}\n[still running after ${timeoutSecs}s; use read_screen to check later or send_input key=ctrl-c]` : text
  } finally {
    sub.dispose()
    marker?.dispose()
  }
}

function num(v: unknown, fallback: number, min: number, max: number) {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback
  return Math.min(max, Math.max(min, n))
}

/** Default console titles, numbered per host as in the session tree */
function titles(tabs: TerminalTab[]) {
  const count = new Map<string, number>()
  const out = new Map<number, string>()
  for (const t of tabs.filter((t) => t.kind === 'shell')) {
    const n = (count.get(t.alias) ?? 0) + 1
    count.set(t.alias, n)
    out.set(t.key, t.name ?? (n === 1 ? 'console' : `console ${n}`))
  }
  return out
}

/** Answers the bridge's tool calls against the shared consoles; mount once */
export function useBridgeHandler() {
  const { tabs, setActive, setPanelOpen } = useTerminals()
  const { data: status } = useBridgeStatus()
  const state = useRef({ tabs, autoShare: false, setActive, setPanelOpen })
  state.current = { tabs, autoShare: !!status?.auto_share, setActive, setPanelOpen }

  useEffect(() => {
    const shared = () => state.current.tabs.filter((t) => isShared(t, state.current.autoShare))

    const console_ = (args: Record<string, unknown>) => {
      const tab = shared().find((t) => t.key === args.session)
      if (!tab) throw new ToolError(`No shared console with id ${String(args.session)}; call list_sessions`)
      const term = xterms.get(tab.key)
      if (!term) throw new ToolError('The console is not ready yet')
      return { tab, term }
    }

    const connected = (tab: TerminalTab) => {
      if (tab.sessionId === null) throw new ToolError('The console is disconnected; ask the user to reconnect it (Enter in the console)')
      return tab.sessionId
    }

    /** Bring the console into view so the user sees what is typed */
    const reveal = (tab: TerminalTab) => {
      state.current.setActive(tab.key)
      state.current.setPanelOpen(true)
    }

    const call = async ({ tool, args }: BridgeRequest): Promise<string> => {
      switch (tool) {
        case 'list_sessions': {
          const names = titles(state.current.tabs)
          const list = shared().map((t) => ({
            id: t.key,
            name: names.get(t.key),
            host: t.alias,
            connected: t.sessionId !== null,
          }))
          return list.length ? JSON.stringify(list, null, 2) : 'No consoles are shared. Ask the user to right-click a console and choose "Share with Claude".'
        }
        case 'read_screen': {
          const { term } = console_(args)
          const buffer = term.buffer.active
          const scrollback = num(args.scrollback, 0, 0, MAX_LINES)
          return bufferText(term, buffer.viewportY - scrollback, buffer.viewportY + term.rows)
        }
        case 'run_command': {
          const { tab, term } = console_(args)
          if (typeof args.command !== 'string') throw new ToolError('command must be a string')
          reveal(tab)
          const timeout = num(args.timeout_secs, 30, 1, 300)
          const idle = num(args.idle_ms, 800, 200, 10_000)
          return runCommand(term, connected(tab), args.command, timeout, idle)
        }
        case 'send_input': {
          const { tab } = console_(args)
          const key = typeof args.key === 'string' ? args.key.toLowerCase() : undefined
          if (key && !(key in KEYS)) throw new ToolError(`Unknown key ${key}; use one of ${Object.keys(KEYS).join(', ')}`)
          const data = (typeof args.text === 'string' ? args.text : '') + (key ? KEYS[key] : '')
          if (!data) throw new ToolError('Give text and/or key')
          reveal(tab)
          await shellWrite(connected(tab), data)
          return 'Sent'
        }
        default:
          throw new ToolError(`Unknown tool ${tool}`)
      }
    }

    const unlisten = listen<BridgeRequest>('bridge-request', async ({ payload }) => {
      try {
        await bridgeRespond(payload.id, await call(payload), false)
      } catch (e) {
        await bridgeRespond(payload.id, errorText(e), true).catch(() => {})
      }
    })
    return () => {
      unlisten.then((f) => f())
    }
  }, [])
}
