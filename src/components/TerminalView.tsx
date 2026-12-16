import { useEffect, useRef } from 'react'
import { Channel } from '@tauri-apps/api/core'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { passwordGet, shellClose, shellOpen, shellResize, shellWrite } from '@/api'
import { errorText } from '@/lib/utils'

/** Backgrounds also used by the panel around the terminal (see TerminalPanel) */
export const TERMINAL_BG = { light: '#fafafa', dark: '#0a0a0a' }

// ANSI palettes after GitHub's light/dark terminal themes, tuned to stay readable on each background
const LIGHT_THEME = {
  background: TERMINAL_BG.light,
  foreground: '#24292f',
  cursor: '#24292f',
  cursorAccent: TERMINAL_BG.light,
  selectionBackground: '#add6ff',
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#4d2d00',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#633c01',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
}

const DARK_THEME = {
  background: TERMINAL_BG.dark,
  foreground: '#e6edf3',
  cursor: '#e6edf3',
  cursorAccent: TERMINAL_BG.dark,
  selectionBackground: '#264f78',
  black: '#484f58',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#b1bac4',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#ffffff',
}

/** A sudo password prompt at the end of the line, in English ("[sudo] password for tc:") or localized */
const SUDO_PROMPT = /\[sudo\].*[:：]\s*$/
const SUDO_HINT = '  🔑 Press Enter to paste saved password'

export const currentTheme = () => (document.documentElement.classList.contains('dark') ? DARK_THEME : LIGHT_THEME)

interface Props {
  alias: string
  visible: boolean
  /** Directory to `cd` into once the shell starts (first connection only) */
  cwd?: string
  /** Wait until first shown before connecting (consoles restored at startup) */
  lazy?: boolean
  /** Reports the backend session id while connected, `null` once it ends */
  onSessionChange: (sessionId: number | null) => void
  /** Hands out the xterm instance (for screenshots), `null` once disposed */
  onTerminal?: (term: Terminal | null) => void
}

/** One xterm.js terminal bound to a built-in SSH session; after the shell ends, Enter reconnects */
export default function TerminalView({ alias, visible, cwd, lazy, onSessionChange, onTerminal }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  /** Pending first connect of a lazy terminal */
  const startRef = useRef<(() => void) | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const sessionRef = useRef(onSessionChange)
  sessionRef.current = onSessionChange
  const terminalRef = useRef(onTerminal)
  terminalRef.current = onTerminal

  useEffect(() => {
    const term = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
      fontSize: 14,
      cursorBlink: true,
      scrollback: 10000,
      theme: currentTheme(),
    })
    // Follow the app's dark mode, which toggles a class on <html>
    const themeObserver = new MutationObserver(() => (term.options.theme = currentTheme()))
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(ref.current!)
    termRef.current = term
    fitRef.current = fit
    terminalRef.current?.(term)

    let id: number | null = null
    let startDir = cwd
    let ended = false
    let disposed = false

    /** The saved password on offer at a sudo prompt; its hint is drawn after the cursor */
    let offered: string | null = null
    /** Bumped by new output so a slow password lookup for an older prompt is dropped */
    let lookup = 0

    const textBeforeCursor = () => {
      const buf = term.buffer.active
      return buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true, 0, buf.cursorX) ?? ''
    }
    // Save the cursor, draw or erase the rest of the line, restore: the remote shell never sees it
    const clearOffer = () => {
      if (offered === null) return
      offered = null
      term.write('\x1b7\x1b[K\x1b8')
    }
    const offerSavedPassword = () => {
      if (offered !== null || !SUDO_PROMPT.test(textBeforeCursor())) return
      const ticket = ++lookup
      passwordGet(alias)
        .then((password) => {
          if (!password || disposed || id === null || ticket !== lookup || !SUDO_PROMPT.test(textBeforeCursor())) return
          offered = password
          // Cut to the room left (the key icon is two cells wide) so the hint never wraps onto a line `clearOffer` would not erase
          const room = term.cols - term.buffer.active.cursorX - 2
          term.write(`\x1b7\x1b[2m${SUDO_HINT.slice(0, Math.max(0, room))}\x1b[0m\x1b8`)
        })
        .catch(() => {})
    }

    const paste = () =>
      readText()
        .then((text) => {
          if (text && id !== null) shellWrite(id, text)
        })
        .catch(() => {})
    const copy = () => {
      const text = term.getSelection()
      if (text) writeText(text).catch(() => {})
      term.clearSelection()
    }

    const connect = () => {
      ended = false
      term.write(`\x1b[2mConnecting to ${alias}...\x1b[0m\r\n`)
      const onData = new Channel<ArrayBuffer | number[]>()
      onData.onmessage = (data) => {
        if (disposed) return
        clearOffer()
        lookup++
        term.write(new Uint8Array(data), offerSavedPassword)
      }
      const onExit = new Channel<number | null>()
      onExit.onmessage = (code) => {
        if (disposed) return
        id = null
        ended = true
        sessionRef.current(null)
        const status = code === null ? '' : ` (exit code ${code})`
        term.write(`\r\n\x1b[2m[Connection closed${status}. Press Enter to reconnect]\x1b[0m\r\n`)
      }
      const dir = startDir
      // Reconnects start in the home directory, like a fresh login
      startDir = undefined
      shellOpen(alias, term.cols, term.rows, onData, onExit, dir)
        .then((sid) => {
          // Unmounted while opening (or StrictMode's dev re-mount): drop the session
          if (disposed) shellClose(sid)
          else {
            id = sid
            sessionRef.current(sid)
          }
        })
        .catch((e) => {
          ended = true
          sessionRef.current(null)
          term.write(`\x1b[31m${errorText(e)}\x1b[0m\r\n`)
        })
    }

    term.onData((data) => {
      // Enter at a sudo prompt sends the saved password; any other key dismisses the offer
      if (offered !== null && id !== null) {
        const password = offered
        clearOffer()
        if (data === '\r') return shellWrite(id, password + '\r')
      }
      if (id !== null) shellWrite(id, data)
      else if (ended && data === '\r') {
        term.reset()
        connect()
      }
    })
    term.onResize(({ cols, rows }) => {
      if (id !== null) shellResize(id, cols, rows)
    })

    // Ctrl+Shift+C / Ctrl+Shift+V, right click copies a selection or pastes
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true
      if (e.code === 'KeyC') copy()
      else if (e.code === 'KeyV') paste()
      else return true
      e.preventDefault()
      return false
    })
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      if (term.hasSelection()) copy()
      else paste()
    }
    ref.current!.addEventListener('contextmenu', onContextMenu)

    // Hidden tabs have no size; fit only while laid out
    const observer = new ResizeObserver(() => {
      if (ref.current?.offsetWidth) fit.fit()
    })
    observer.observe(ref.current!)
    if (ref.current!.offsetWidth) fit.fit()

    if (lazy) startRef.current = connect
    else connect()

    const el = ref.current!
    return () => {
      disposed = true
      startRef.current = null
      observer.disconnect()
      themeObserver.disconnect()
      el.removeEventListener('contextmenu', onContextMenu)
      if (id !== null) shellClose(id)
      terminalRef.current?.(null)
      term.dispose()
      termRef.current = null
    }
  }, [alias])

  useEffect(() => {
    if (!visible) return
    if (ref.current?.offsetWidth) fitRef.current?.fit()
    termRef.current?.focus()
    const start = startRef.current
    startRef.current = null
    start?.()
  }, [visible])

  return <div ref={ref} className="size-full" style={{ display: visible ? undefined : 'none' }} />
}
