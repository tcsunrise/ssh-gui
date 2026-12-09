import { useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DropdownMenu } from 'radix-ui'
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronUp,
  FolderOpen,
  Minus,
  Plus,
  Server,
  SquareTerminal,
  X,
} from 'lucide-react'
import SftpBrowser from '@/components/SftpBrowser'
import TerminalView from '@/components/TerminalView'
import { listHosts, type HostEntry } from '@/api'
import { useIpMask } from '@/lib/privacy'
import { useTerminals, type TerminalTab } from '@/lib/terminals'
import { cn } from '@/lib/utils'

const MIN_HEIGHT = 120
/** Space always left for the page above the panel */
const MIN_PAGE_HEIGHT = 160

function IconButton({ title, onClick, children, className }: { title: string; onClick?: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      title={title}
      onClick={(e) => {
        e.stopPropagation()
        onClick?.()
      }}
      className={cn(
        'text-muted-foreground hover:bg-accent hover:text-foreground rounded p-1 transition-colors [&_svg]:size-3.5',
        className,
      )}
    >
      {children}
    </button>
  )
}

/** "+" menu listing configured hosts */
function NewSessionMenu({ hosts }: { hosts?: HostEntry[] }) {
  const { open } = useTerminals()
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          title="New console"
          className="text-muted-foreground hover:bg-accent hover:text-foreground rounded p-1 transition-colors [&_svg]:size-4"
        >
          <Plus />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="bg-popover text-popover-foreground z-50 max-h-72 min-w-48 overflow-y-auto rounded-md border p-1 shadow-md"
        >
          {hosts?.length ? (
            hosts.map((h) => (
              <DropdownMenu.Item
                key={h.name}
                onSelect={() => open(h.name)}
                className="focus:bg-accent flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none"
              >
                <SquareTerminal className="text-muted-foreground size-4" /> {h.name}
              </DropdownMenu.Item>
            ))
          ) : (
            <div className="text-muted-foreground px-2 py-1.5 text-sm">No hosts configured</div>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** `user@host[:port]` as configured for the alias; consoles are grouped by it */
function connectionLabel(alias: string, hosts?: HostEntry[]) {
  const h = hosts?.find((x) => x.name === alias)
  const port = h?.port && h.port !== 22 ? `:${h.port}` : ''
  return `${h?.user ?? ''}@${h?.hostname ?? alias}${port}`
}

interface Group {
  label: string
  consoles: TerminalTab[]
}

function groupConsoles(tabs: TerminalTab[], hosts?: HostEntry[]): Group[] {
  const groups = new Map<string, Group>()
  for (const tab of tabs.filter((t) => t.kind === 'shell')) {
    const label = connectionLabel(tab.alias, hosts)
    if (!groups.has(label)) groups.set(label, { label, consoles: [] })
    groups.get(label)!.consoles.push(tab)
  }
  return [...groups.values()]
}

function TreeRow(props: {
  depth: number
  selected?: boolean
  onClick?: () => void
  icon: ReactNode
  children: ReactNode
  actions?: ReactNode
  expanded?: boolean
  onToggle?: () => void
}) {
  return (
    <div
      onClick={props.onClick ?? props.onToggle}
      className={cn(
        'group flex h-7 cursor-default items-center gap-1.5 rounded-md pr-1 text-sm select-none',
        props.selected ? 'bg-accent text-accent-foreground font-medium' : 'hover:bg-accent/50',
      )}
      style={{ paddingLeft: 4 + props.depth * 16 }}
    >
      {props.onToggle ? (
        <button
          onClick={(e) => {
            e.stopPropagation()
            props.onToggle!()
          }}
          className="text-muted-foreground shrink-0"
        >
          {props.expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
      ) : (
        <span className="w-3.5 shrink-0" />
      )}
      {props.icon}
      <span className="min-w-0 flex-1 truncate">{props.children}</span>
      <span className="hidden shrink-0 items-center group-hover:flex">{props.actions}</span>
    </div>
  )
}

/** Consoles grouped by connection, each with its SFTP browser nested under it */
function SessionTree({ hosts }: { hosts?: HostEntry[] }) {
  const { tabs, active, setActive, open, openFiles, close, closeAll, setPanelOpen } = useTerminals()
  const { mask } = useIpMask()
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const groups = groupConsoles(tabs, hosts)

  const toggle = (label: string) =>
    setCollapsed((c) => {
      const next = new Set(c)
      if (!next.delete(label)) next.add(label)
      return next
    })

  return (
    <div className="bg-sidebar flex w-64 shrink-0 flex-col border-r">
      <div className="flex shrink-0 items-center gap-0.5 border-b px-1 py-1">
        <NewSessionMenu hosts={hosts} />
        <IconButton title="Expand all" onClick={() => setCollapsed(new Set())}>
          <ChevronsUpDown />
        </IconButton>
        <IconButton title="Collapse all" onClick={() => setCollapsed(new Set(groups.map((g) => g.label)))}>
          <ChevronsDownUp />
        </IconButton>
        <span className="flex-1" />
        <IconButton title="Minimize" onClick={() => setPanelOpen(false)}>
          <Minus />
        </IconButton>
        <IconButton title="Close all sessions" onClick={closeAll}>
          <X />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {groups.map((g) => (
          <div key={g.label}>
            <TreeRow
              depth={0}
              expanded={!collapsed.has(g.label)}
              onToggle={() => toggle(g.label)}
              icon={<Server className="size-4 shrink-0 text-sky-500" />}
              actions={
                <IconButton title="New console" onClick={() => open(g.consoles[0].alias)}>
                  <Plus />
                </IconButton>
              }
            >
              {mask(g.label)}
            </TreeRow>
            {!collapsed.has(g.label) &&
              g.consoles.map((c, i) => {
                const files = tabs.find((t) => t.kind === 'sftp' && t.via === c.key)
                return (
                  <div key={c.key}>
                    <TreeRow
                      depth={1}
                      selected={active === c.key}
                      onClick={() => setActive(c.key)}
                      icon={
                        <SquareTerminal
                          className={cn('size-4 shrink-0', c.sessionId !== null ? 'text-emerald-500' : 'text-muted-foreground')}
                        />
                      }
                      actions={
                        <>
                          <IconButton title="Browse files (SFTP)" onClick={() => openFiles(c.key)}>
                            <FolderOpen />
                          </IconButton>
                          <IconButton title="Close console" onClick={() => close(c.key)}>
                            <X />
                          </IconButton>
                        </>
                      }
                    >
                      {i === 0 ? 'console' : `console ${i + 1}`}
                    </TreeRow>
                    {files && (
                      <TreeRow
                        depth={2}
                        selected={active === files.key}
                        onClick={() => setActive(files.key)}
                        icon={<FolderOpen className="size-4 shrink-0 text-amber-500" />}
                        actions={
                          <IconButton title="Close files" onClick={() => close(files.key)}>
                            <X />
                          </IconButton>
                        }
                      >
                        files
                      </TreeRow>
                    )}
                  </div>
                )
              })}
          </div>
        ))}
        {!groups.length && (
          <div className="text-muted-foreground px-2 py-3 text-xs">No sessions. Use + to connect.</div>
        )}
      </div>
    </div>
  )
}

/**
 * Terminal sessions docked under the page. Views stay mounted while the panel
 * is collapsed so sessions keep running.
 */
export function TerminalPanel() {
  const { tabs, active, update, panelOpen, panelHeight, setPanelHeight } = useTerminals()
  const { data: hosts } = useQuery({ queryKey: ['hosts'], queryFn: listHosts })
  const drag = useRef<{ y: number; height: number } | null>(null)

  const onPointerDown = (e: PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { y: e.clientY, height: panelHeight }
  }
  const onPointerMove = (e: PointerEvent) => {
    if (!drag.current) return
    const max = window.innerHeight - MIN_PAGE_HEIGHT
    setPanelHeight(Math.max(MIN_HEIGHT, Math.min(max, drag.current.height + drag.current.y - e.clientY)))
  }
  const onPointerUp = () => (drag.current = null)

  return (
    <div
      className={cn('relative flex shrink-0 border-t', !panelOpen && 'hidden')}
      style={{ height: Math.min(panelHeight, window.innerHeight - MIN_PAGE_HEIGHT) }}
    >
      <div
        title="Drag to resize"
        className="hover:bg-ring/40 absolute inset-x-0 -top-0.5 z-10 h-1.5 cursor-row-resize transition-colors"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      />
      <SessionTree hosts={hosts} />
      {/* Matches TERMINAL_BG in TerminalView */}
      <div className="relative min-w-0 flex-1 bg-[#fafafa] dark:bg-[#0a0a0a]">
        {!tabs.length && (
          <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
            No open sessions. Pick a host with + or connect from the Hosts page.
          </div>
        )}
        {tabs.map((tab) =>
          tab.kind === 'shell' ? (
            <div key={tab.key} className={cn('h-full p-2', active !== tab.key && 'hidden')}>
              <TerminalView
                alias={tab.alias}
                visible={panelOpen && tab.key === active}
                onSessionChange={(sessionId) => update(tab.key, { sessionId, alive: sessionId !== null })}
              />
            </div>
          ) : (
            <SftpBrowser
              key={tab.key}
              sessionId={tabs.find((t) => t.key === tab.via)?.sessionId ?? null}
              visible={panelOpen && tab.key === active}
            />
          ),
        )}
      </div>
    </div>
  )
}

/** Bottom status bar: toggles the terminal panel, like an IDE's tool window strip */
export function TerminalBar() {
  const { tabs, panelOpen, setPanelOpen } = useTerminals()
  const consoles = tabs.filter((t) => t.kind === 'shell')
  const alive = consoles.filter((t) => t.sessionId !== null).length
  return (
    <div className="bg-sidebar flex h-8 shrink-0 items-center border-t px-2">
      <button
        onClick={() => setPanelOpen(!panelOpen)}
        className={cn(
          'flex items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors',
          panelOpen ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-accent/60',
        )}
      >
        <SquareTerminal className="size-3.5" /> Terminal
        {consoles.length > 0 && (
          <span className="opacity-70">
            ({alive}/{consoles.length})
          </span>
        )}
        {panelOpen ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
      </button>
    </div>
  )
}
