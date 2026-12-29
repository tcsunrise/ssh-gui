import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ContextMenu, DropdownMenu } from 'radix-ui'
import { toast } from 'sonner'
import {
  Bot,
  BotOff,
  Camera,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronUp,
  FolderOpen,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Server,
  SquareTerminal,
  X,
} from 'lucide-react'
import SftpBrowser from '@/components/SftpBrowser'
import TerminalView, { currentTheme } from '@/components/TerminalView'
import { listHosts, type HostEntry } from '@/api'
import { useIpMask } from '@/lib/privacy'
import { isShared, useBridgeHandler, useBridgeStatus, xterms } from '@/lib/bridge'
import { copyImage, snapshotTerminal } from '@/lib/snapshot'
import { useTerminals, type TerminalTab } from '@/lib/terminals'
import { cn, errorText } from '@/lib/utils'

const MENU_ITEM = 'focus:bg-accent flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none [&_svg]:size-4'

/** Copies a console's visible screen to the clipboard as an image */
async function screenshot(key: number | null) {
  const term = key === null ? undefined : xterms.get(key)
  if (!term) {
    toast.error('Select a console to take a screenshot')
    return
  }
  try {
    await copyImage(await snapshotTerminal(term, currentTheme()))
    toast.success('Screenshot copied to clipboard')
  } catch (e) {
    toast.error(`Screenshot failed: ${errorText(e)}`)
  }
}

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

/** Inline editor for a console's name: Enter or blur saves, Escape cancels */
function RenameInput({ value, onDone }: { value: string; onDone: (name: string | null) => void }) {
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  return (
    <input
      autoFocus
      defaultValue={value}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value)
        else if (e.key === 'Escape') finish(null)
      }}
      className="bg-background focus-visible:ring-ring h-5 w-full rounded-sm border px-1 text-sm font-normal outline-none focus-visible:ring-1"
    />
  )
}

function TreeRow(props: {
  /** Right-click menu items */
  menu?: ReactNode
  depth: number
  selected?: boolean
  onClick?: () => void
  onDoubleClick?: () => void
  icon: ReactNode
  children: ReactNode
  actions?: ReactNode
  expanded?: boolean
  onToggle?: () => void
}) {
  const row = (
    <div
      onClick={props.onClick ?? props.onToggle}
      onDoubleClick={props.onDoubleClick}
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
  if (!props.menu) return row
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{row}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        {/* No focus return: a rename picked here must keep focus in its input */}
        <ContextMenu.Content
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="bg-popover text-popover-foreground z-50 min-w-44 rounded-md border p-1 shadow-md"
        >
          {props.menu}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

function MenuItem({ icon, onSelect, children, destructive }: { icon: ReactNode; onSelect: () => void; children: ReactNode; destructive?: boolean }) {
  return (
    <ContextMenu.Item className={cn(MENU_ITEM, destructive && 'text-destructive')} onSelect={onSelect}>
      {icon} {children}
    </ContextMenu.Item>
  )
}

const MenuSeparator = () => <ContextMenu.Separator className="bg-border my-1 h-px" />

const TREE_COLLAPSED_KEY = 'sessionTreeCollapsed'

/** Whether the session tree is folded to an icon strip, remembered across runs */
function useTreeCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(TREE_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(TREE_COLLAPSED_KEY, collapsed ? '1' : '0')
    } catch {
      // storage unavailable; the choice just won't persist
    }
  }, [collapsed])
  return [collapsed, setCollapsed] as const
}

/** The folded session tree: one icon per console (and its files), names in tooltips */
function SessionStrip({ hosts, onExpand }: { hosts?: HostEntry[]; onExpand: () => void }) {
  const { tabs, active, setActive } = useTerminals()
  const { maskText } = useIpMask()
  const groups = groupConsoles(tabs, hosts)
  const button = (selected: boolean) =>
    cn(
      'flex justify-center rounded-md py-1.5 transition-colors [&_svg]:size-4',
      selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
    )
  return (
    <div className="bg-sidebar flex w-10 shrink-0 flex-col border-r">
      <div className="flex shrink-0 justify-center border-b py-1">
        <IconButton title="Expand session list" onClick={onExpand}>
          <PanelLeftOpen />
        </IconButton>
      </div>
      <div className="grid min-h-0 flex-1 content-start gap-0.5 overflow-y-auto p-1">
        {groups.map((g, gi) => (
          <div key={g.label} className={cn('grid gap-0.5', gi > 0 && 'mt-1 border-t pt-1')}>
            {g.consoles.map((c, i) => {
              const files = tabs.find((t) => t.kind === 'sftp' && t.via === c.key)
              const title = c.name ?? (i === 0 ? 'console' : `console ${i + 1}`)
              return (
                <div key={c.key} className="grid gap-0.5">
                  <button title={`${maskText(g.label)} / ${title}`} onClick={() => setActive(c.key)} className={button(active === c.key)}>
                    <SquareTerminal className={c.sessionId !== null ? 'text-emerald-500' : 'text-muted-foreground'} />
                  </button>
                  {files && (
                    <button title={`${maskText(g.label)} / ${title} / files`} onClick={() => setActive(files.key)} className={button(active === files.key)}>
                      <FolderOpen className="text-amber-500" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Consoles grouped by connection, each with its SFTP browser nested under it */
function SessionTree({ hosts, onCollapse }: { hosts?: HostEntry[]; onCollapse: () => void }) {
  const { tabs, active, setActive, open, openFiles, close, closeAll, setPanelOpen, rename, setShared } = useTerminals()
  const { data: bridge } = useBridgeStatus()
  const { mask } = useIpMask()
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<number | null>(null)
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
        <IconButton title="Collapse session list" onClick={onCollapse}>
          <PanelLeftClose />
        </IconButton>
        <IconButton title="Screenshot active console to clipboard" onClick={() => screenshot(active)}>
          <Camera />
        </IconButton>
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
              menu={
                <MenuItem icon={<Plus />} onSelect={() => open(g.consoles[0].alias)}>
                  New console
                </MenuItem>
              }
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
                const title = c.name ?? (i === 0 ? 'console' : `console ${i + 1}`)
                return (
                  <div key={c.key}>
                    <TreeRow
                      depth={1}
                      selected={active === c.key}
                      onClick={() => setActive(c.key)}
                      onDoubleClick={() => setEditing(c.key)}
                      menu={
                        <>
                          <MenuItem icon={<Pencil />} onSelect={() => setEditing(c.key)}>
                            Rename
                          </MenuItem>
                          <MenuItem icon={<FolderOpen />} onSelect={() => openFiles(c.key)}>
                            Browse files (SFTP)
                          </MenuItem>
                          <MenuItem icon={<Camera />} onSelect={() => screenshot(c.key)}>
                            Copy screenshot
                          </MenuItem>
                          {bridge?.enabled && !bridge.auto_share && (
                            <>
                              <MenuSeparator />
                              {c.shared ? (
                                <MenuItem icon={<BotOff />} onSelect={() => setShared(c.key, false)}>
                                  Stop sharing with Claude
                                </MenuItem>
                              ) : (
                                <MenuItem icon={<Bot />} onSelect={() => setShared(c.key, true)}>
                                  Share with Claude
                                </MenuItem>
                              )}
                            </>
                          )}
                          <MenuSeparator />
                          <MenuItem icon={<X />} destructive onSelect={() => close(c.key)}>
                            Close console
                          </MenuItem>
                        </>
                      }
                      icon={
                        <SquareTerminal
                          className={cn('size-4 shrink-0', c.sessionId !== null ? 'text-emerald-500' : 'text-muted-foreground')}
                        />
                      }
                      actions={
                        <>
                          <IconButton title="Copy screenshot" onClick={() => screenshot(c.key)}>
                            <Camera />
                          </IconButton>
                          <IconButton title="Rename" onClick={() => setEditing(c.key)}>
                            <Pencil />
                          </IconButton>
                          <IconButton title="Browse files (SFTP)" onClick={() => openFiles(c.key)}>
                            <FolderOpen />
                          </IconButton>
                          <IconButton title="Close console" onClick={() => close(c.key)}>
                            <X />
                          </IconButton>
                        </>
                      }
                    >
                      {editing === c.key ? (
                        <RenameInput
                          value={title}
                          onDone={(name) => {
                            if (name !== null) rename(c.key, name)
                            setEditing(null)
                          }}
                        />
                      ) : (
                        <span title={title} className="flex items-center gap-1.5">
                          <span className="truncate">{title}</span>
                          {bridge?.enabled && isShared(c, bridge.auto_share) && (
                            <Bot className="size-3.5 shrink-0 text-violet-500" aria-label="Shared with Claude" />
                          )}
                        </span>
                      )}
                    </TreeRow>
                    {files && (
                      <TreeRow
                        depth={2}
                        selected={active === files.key}
                        onClick={() => setActive(files.key)}
                        menu={
                          <MenuItem icon={<X />} destructive onSelect={() => close(files.key)}>
                            Close files
                          </MenuItem>
                        }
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
 * is collapsed or `hidden` (on pages unrelated to hosts) so sessions keep running.
 */
export function TerminalPanel({ hidden = false }: { hidden?: boolean }) {
  const { tabs, active, update, open, close, panelOpen: expanded, panelHeight, setPanelHeight, setShared } = useTerminals()
  const panelOpen = expanded && !hidden
  const { data: hosts } = useQuery({ queryKey: ['hosts'], queryFn: listHosts })
  const { data: bridge } = useBridgeStatus()
  const [treeCollapsed, setTreeCollapsed] = useTreeCollapsed()
  useBridgeHandler()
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
      {treeCollapsed ? (
        <SessionStrip hosts={hosts} onExpand={() => setTreeCollapsed(false)} />
      ) : (
        <SessionTree hosts={hosts} onCollapse={() => setTreeCollapsed(true)} />
      )}
      {/* Matches TERMINAL_BG in TerminalView */}
      <div className="relative min-w-0 flex-1 bg-[#fafafa] dark:bg-[#0a0a0a]">
        {!tabs.length && (
          <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
            No open sessions. Pick a host with + or connect from the Hosts page.
          </div>
        )}
        {tabs.map((tab) =>
          tab.kind === 'shell' ? (
            <div key={tab.key} className={cn('group/term relative h-full p-2', active !== tab.key && 'hidden')}>
              {/* Clear of xterm's scrollbar on the right */}
              {bridge?.enabled && (
                <button
                  title={
                    bridge.auto_share
                      ? 'Shared with Claude (all consoles are shared, see Settings)'
                      : tab.shared
                        ? 'Shared with Claude: click to stop sharing'
                        : 'Share with Claude'
                  }
                  disabled={bridge.auto_share}
                  onClick={() => setShared(tab.key, !tab.shared)}
                  className={cn(
                    'absolute top-2 right-28 z-10 rounded-md border p-1.5 shadow-sm backdrop-blur transition-opacity [&_svg]:size-4',
                    isShared(tab, bridge.auto_share)
                      ? 'border-violet-500/40 bg-violet-500/10 text-violet-600 opacity-80 group-hover/term:opacity-100 dark:text-violet-400'
                      : 'bg-background/80 text-muted-foreground hover:text-foreground opacity-40 group-hover/term:opacity-80 hover:!opacity-100',
                  )}
                >
                  <Bot />
                </button>
              )}
              <button
                title="Copy screenshot"
                onClick={() => screenshot(tab.key)}
                className="bg-background/80 text-muted-foreground hover:text-foreground absolute top-2 right-18 z-10 rounded-md border p-1.5 opacity-40 shadow-sm backdrop-blur transition-opacity group-hover/term:opacity-80 hover:!opacity-100 [&_svg]:size-4"
              >
                <Camera />
              </button>
              <button
                title="Close console"
                onClick={() => close(tab.key)}
                className="bg-background/80 text-muted-foreground hover:text-destructive absolute top-2 right-8 z-10 rounded-md border p-1.5 opacity-40 shadow-sm backdrop-blur transition-opacity group-hover/term:opacity-80 hover:!opacity-100 [&_svg]:size-4"
              >
                <X />
              </button>
              <TerminalView
                alias={tab.alias}
                cwd={tab.cwd}
                lazy={tab.restored}
                onTerminal={(term) => (term ? xterms.set(tab.key, term) : xterms.delete(tab.key))}
                visible={panelOpen && tab.key === active}
                onSessionChange={(sessionId) => update(tab.key, { sessionId, alive: sessionId !== null })}
              />
            </div>
          ) : (
            <SftpBrowser
              key={tab.key}
              sessionId={tabs.find((t) => t.key === tab.via)?.sessionId ?? null}
              onOpenTerminal={(dir) => open(tab.alias, dir)}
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
