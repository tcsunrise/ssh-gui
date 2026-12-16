import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Channel } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog'
import { ContextMenu } from 'radix-ui'
import { toast } from 'sonner'
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Download,
  File,
  Folder,
  FolderPlus,
  FolderUp,
  House,
  Link2,
  LoaderCircle,
  RefreshCw,
  SquareTerminal,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  sftpDownload,
  sftpHome,
  sftpList,
  sftpMkdir,
  sftpRemove,
  sftpRename,
  sftpUpload,
  type RemoteFile,
  type TransferProgress,
} from '@/api'
import ConfirmDialog from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/form'
import { cn, errorText } from '@/lib/utils'

const parentOf = (path: string) => path.replace(/\/[^/]+\/?$/, '') || '/'
const joinPath = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`)

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}

const formatTime = (secs?: number) => (secs ? new Date(secs * 1000).toLocaleString() : '')

/** Run a transfer with a toast that tracks its progress */
async function withProgress(label: string, run: (channel: Channel<TransferProgress>) => Promise<void>) {
  const id = toast.loading(label)
  const channel = new Channel<TransferProgress>()
  channel.onmessage = ({ done, total }) => {
    const pct = total ? Math.floor((done / total) * 100) : 100
    toast.loading(`${label} ${pct}% (${formatSize(done)} / ${formatSize(total)})`, { id })
  }
  try {
    await run(channel)
    toast.success(`${label} done`, { id })
    return true
  } catch (e) {
    toast.error(`${label} failed: ${errorText(e)}`, { id })
    return false
  }
}

function NameDialog(props: { title: string; initial: string; onSubmit: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(props.initial)
  const valid = name.trim() && !name.includes('/')
  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) props.onSubmit(name.trim())
          }}
          className="grid gap-4"
        >
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              OK
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ToolButton({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      title={title}
      onClick={onClick}
      disabled={disabled}
      className="text-muted-foreground hover:bg-accent hover:text-foreground rounded p-1 transition-colors disabled:opacity-40 [&_svg]:size-4"
    >
      {children}
    </button>
  )
}

type SortKey = 'name' | 'size' | 'modified'
interface Sort {
  key: SortKey
  desc: boolean
}

const SORT_STORAGE = 'sftp:sort'

function loadSort(): Sort {
  try {
    const saved = JSON.parse(localStorage.getItem(SORT_STORAGE) ?? '')
    if (['name', 'size', 'modified'].includes(saved?.key)) return { key: saved.key, desc: !!saved.desc }
  } catch {
    // Nothing saved yet, or storage is unavailable
  }
  return { key: 'name', desc: false }
}

/** Folders first, then by the chosen column; ties fall back to the name */
function sortFiles(files: RemoteFile[], { key, desc }: Sort) {
  const byName = (a: RemoteFile, b: RemoteFile) => a.name.localeCompare(b.name, undefined, { numeric: true })
  const value = (f: RemoteFile) => (key === 'size' ? (f.is_dir ? 0 : f.size) : (f.modified ?? 0))
  return [...files].sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1
    const order = key === 'name' ? byName(a, b) : value(a) - value(b) || byName(a, b)
    return desc ? -order : order
  })
}

/** A column header that sorts by its column; clicking the active one flips the direction */
function SortHeader(props: { label: string; column: SortKey; sort: Sort; onSort: (sort: Sort) => void; className?: string; right?: boolean }) {
  const { label, column, sort, onSort, className, right } = props
  const active = sort.key === column
  const Arrow = sort.desc ? ArrowDown : ArrowUp
  return (
    <th className={className} aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}>
      <button
        title={`Sort by ${label.toLowerCase()}`}
        onClick={() => onSort({ key: column, desc: active ? !sort.desc : column !== 'name' })}
        className={cn('hover:text-foreground inline-flex items-center gap-1 transition-colors', right && 'flex-row-reverse', active && 'text-foreground')}
      >
        {label}
        <Arrow className={cn('size-3', !active && 'invisible')} />
      </button>
    </th>
  )
}

const MENU_ITEM = 'focus:bg-accent flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none [&_svg]:size-4'

interface Props {
  /** Session to run over; `null` while its console is not connected */
  sessionId: number | null
  visible: boolean
  /** Open a new console on the same host, starting in `dir` */
  onOpenTerminal: (dir: string) => void
}

/** Files dropped from the desktop, waiting for the user to confirm the upload */
interface PendingUpload {
  paths: string[]
  dir: string
}

const baseName = (local: string) => local.split(/[\\/]/).pop() ?? local

/** "a.txt" for one item, else "3 items (a.txt, b.txt, c)" listing the first few names */
function describe(names: string[]) {
  if (names.length === 1) return names[0]
  return `${names.length} items (${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''})`
}

/** The current directory as clickable breadcrumbs; click the empty part (or double-click) to type a path */
function PathBar({ path, onNavigate }: { path: string | null; onNavigate: (dir: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const edit = () => {
    setDraft(path ?? '')
    setEditing(true)
  }

  if (editing) {
    return (
      <form
        className="min-w-0 flex-1"
        onSubmit={(e) => {
          e.preventDefault()
          setEditing(false)
          if (draft.trim()) onNavigate(draft.trim())
        }}
      >
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
          spellCheck={false}
          className="bg-muted/50 focus:ring-ring/50 h-7 w-full rounded px-2 font-mono text-xs outline-none focus:ring-2"
        />
      </form>
    )
  }

  const parts = (path ?? '').split('/').filter(Boolean)
  const crumb = 'hover:bg-accent hover:text-foreground shrink-0 rounded px-1 py-0.5 transition-colors'
  return (
    <div
      title="Click a folder to open it; click the empty space to type a path"
      onClick={edit}
      className="bg-muted/50 text-muted-foreground flex h-7 min-w-0 flex-1 cursor-text items-center overflow-x-auto rounded px-1 font-mono text-xs whitespace-nowrap"
    >
      {path !== null && (
        <>
          <button
            className={cn(crumb, !parts.length && 'text-foreground')}
            onClick={(e) => {
              e.stopPropagation()
              onNavigate('/')
            }}
          >
            /
          </button>
          {parts.map((part, i) => {
            const dir = '/' + parts.slice(0, i + 1).join('/')
            return (
              <span key={dir} className="flex shrink-0 items-center">
                {i > 0 && <ChevronRight className="size-3 shrink-0 opacity-50" />}
                <button
                  className={cn(crumb, i === parts.length - 1 && 'text-foreground')}
                  onClick={(e) => {
                    e.stopPropagation()
                    onNavigate(dir)
                  }}
                >
                  {part}
                </button>
              </span>
            )
          })}
        </>
      )}
    </div>
  )
}

function deleteMessage(targets: RemoteFile[]) {
  if (targets.length === 1) return targets[0].is_dir ? `Delete ${targets[0].path} and everything in it?` : `Delete ${targets[0].path}?`
  const folders = targets.some((f) => f.is_dir) ? ' Folders are deleted with everything in them.' : ''
  return `Delete ${describe(targets.map((f) => f.name))}?${folders}`
}

/** Remote file browser over a console's SSH connection. Drop files from the desktop to upload them. */
export default function SftpBrowser({ sessionId, visible, onOpenTerminal }: Props) {
  const [path, setPath] = useState<string | null>(null)
  const [files, setFiles] = useState<RemoteFile[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Paths of the selected rows */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  /** Where a Shift+click range starts: the last row clicked without Shift */
  const [anchor, setAnchor] = useState<string | null>(null)
  const [naming, setNaming] = useState<{ title: string; initial: string; submit: (name: string) => void } | null>(null)
  const [deleting, setDeleting] = useState<RemoteFile[] | null>(null)
  /** Where a drag from the desktop would upload to; `null` when not dragging over */
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null)
  const [sort, setSort] = useState<Sort>(loadSort)
  const rootRef = useRef<HTMLDivElement>(null)
  const sorted = useMemo(() => sortFiles(files, sort), [files, sort])

  const changeSort = (next: Sort) => {
    setSort(next)
    try {
      localStorage.setItem(SORT_STORAGE, JSON.stringify(next))
    } catch {
      // Not remembered; the order still applies for now
    }
  }

  const load = useCallback(
    async (dir: string) => {
      if (sessionId === null) return
      setLoading(true)
      try {
        setFiles(await sftpList(sessionId, dir))
        setPath(dir)
        setError(null)
        setSelected(new Set())
        setAnchor(null)
      } catch (e) {
        setError(errorText(e))
      } finally {
        setLoading(false)
      }
    },
    [sessionId],
  )

  const goHome = useCallback(async () => {
    if (sessionId === null) return
    setLoading(true)
    try {
      await load(await sftpHome(sessionId))
    } catch (e) {
      setError(errorText(e))
      setLoading(false)
    }
  }, [sessionId, load])

  // A new connection (first open or a console reconnect) starts from home
  useEffect(() => {
    setFiles([])
    setPath(null)
    if (sessionId !== null) goHome()
  }, [sessionId, goHome])

  const refresh = () => path && load(path)

  const upload = useCallback(
    async (paths: string[], dir = path) => {
      if (sessionId === null || !dir || !paths.length) return
      const label = paths.length === 1 ? `Upload ${baseName(paths[0])}` : `Upload ${paths.length} items`
      if (await withProgress(label, (ch) => sftpUpload(sessionId, paths, dir, ch)) && path) load(path)
    },
    [sessionId, path, load],
  )

  // Files dragged in from the desktop go to the folder row under the cursor, else the current
  // directory, once the user confirms
  useEffect(() => {
    if (!visible || !path) return
    const targetAt = (pos: { x: number; y: number }) => {
      const x = pos.x / window.devicePixelRatio
      const y = pos.y / window.devicePixelRatio
      const rect = rootRef.current?.getBoundingClientRect()
      if (!rect || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null
      // A folder row under the cursor takes the files; hit testing may find nothing mid-drag
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-dir]')
      return row && rootRef.current?.contains(row) ? row.dataset.dir! : path
    }
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'over') setDropTarget(targetAt(payload.position))
      else if (payload.type === 'drop') {
        setDropTarget(null)
        const dir = targetAt(payload.position)
        if (dir && payload.paths.length) setPendingUpload({ paths: payload.paths, dir })
      } else setDropTarget(null)
    })
    return () => {
      unlisten.then((f) => f())
    }
  }, [visible, path])

  const pickUpload = async (directory: boolean) => {
    const picked = await openDialog({ multiple: true, directory })
    if (picked) upload(Array.isArray(picked) ? picked : [picked])
  }

  const selectedFiles = files.filter((f) => selected.has(f.path))

  /** The rows a row's context menu acts on: the whole selection if the row is part of it */
  const targetsOf = (file: RemoteFile) => (selected.has(file.path) ? selectedFiles : [file])

  const clickRow = (file: RemoteFile, e: MouseEvent) => {
    if (e.shiftKey && anchor) {
      const [from, to] = [sorted.findIndex((f) => f.path === anchor), sorted.findIndex((f) => f.path === file.path)]
      const range = sorted.slice(Math.min(from, to), Math.max(from, to) + 1).map((f) => f.path)
      setSelected(new Set(e.ctrlKey || e.metaKey ? [...selected, ...range] : range))
      return
    }
    setAnchor(file.path)
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (!next.delete(file.path)) next.add(file.path)
      setSelected(next)
    } else {
      setSelected(new Set([file.path]))
    }
  }

  // Right-clicking outside the selection selects just that row, like a file manager
  const rightClickRow = (file: RemoteFile) => {
    if (selected.has(file.path)) return
    setSelected(new Set([file.path]))
    setAnchor(file.path)
  }

  /** A single file asks where to save it; anything else asks for a folder to download into */
  const download = async (targets: RemoteFile[]) => {
    if (sessionId === null || !targets.length) return
    let items: [string, string][]
    if (targets.length === 1 && !targets[0].is_dir) {
      const local = await saveDialog({ defaultPath: targets[0].name })
      if (!local) return
      items = [[targets[0].path, local]]
    } else {
      const dir = await openDialog({ directory: true, title: `Download ${describe(targets.map((f) => f.name))} into` })
      if (typeof dir !== 'string') return
      // Keep the separator style of the picked folder (Windows or Unix)
      const sep = dir.includes('\\') ? '\\' : '/'
      items = targets.map((f) => [f.path, `${dir.replace(/[\\/]$/, '')}${sep}${f.name}`])
    }
    const label = targets.length === 1 ? `Download ${targets[0].name}` : `Download ${targets.length} items`
    await withProgress(label, (ch) => sftpDownload(sessionId, items, ch))
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSelected(new Set(files.map((f) => f.path)))
    } else if (e.key === 'Delete' && selectedFiles.length) {
      setDeleting(selectedFiles)
    } else if (e.key === 'Escape') {
      setSelected(new Set())
    } else if (e.key === 'Enter' && selectedFiles.length === 1) {
      open(selectedFiles[0])
    }
  }

  const act = async (run: () => Promise<void>) => {
    try {
      await run()
      refresh()
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  const newFolder = () =>
    setNaming({
      title: 'New folder',
      initial: '',
      submit: (name) => act(() => sftpMkdir(sessionId!, joinPath(path!, name))),
    })

  const rename = (file: RemoteFile) =>
    setNaming({
      title: `Rename ${file.name}`,
      initial: file.name,
      submit: (name) => act(() => sftpRename(sessionId!, file.path, joinPath(path!, name))),
    })

  const open = (file: RemoteFile) => (file.is_dir ? load(file.path) : download([file]))

  if (sessionId === null) {
    return (
      <div className={cn('text-muted-foreground h-full items-center justify-center text-sm', visible ? 'flex' : 'hidden')}>
        The console is not connected. Reconnect it to browse files.
      </div>
    )
  }

  return (
    <div ref={rootRef} className={cn('bg-background relative h-full flex-col', visible ? 'flex' : 'hidden')}>
      <div className="flex shrink-0 items-center gap-1 border-b p-1">
        <ToolButton title="Up" onClick={() => path && load(parentOf(path))} disabled={!path || path === '/'}>
          <ArrowUp />
        </ToolButton>
        <ToolButton title="Home" onClick={goHome}>
          <House />
        </ToolButton>
        <ToolButton title="Refresh" onClick={refresh} disabled={!path}>
          <RefreshCw />
        </ToolButton>
        <PathBar path={path} onNavigate={load} />
        {selectedFiles.length > 1 && (
          <span className="text-muted-foreground shrink-0 px-1 text-xs tabular-nums">{selectedFiles.length} selected</span>
        )}
        <ToolButton title="Download selected" onClick={() => download(selectedFiles)} disabled={!selectedFiles.length}>
          <Download />
        </ToolButton>
        <ToolButton title="Delete selected" onClick={() => setDeleting(selectedFiles)} disabled={!selectedFiles.length}>
          <Trash2 />
        </ToolButton>
        <ToolButton title="New folder" onClick={newFolder} disabled={!path}>
          <FolderPlus />
        </ToolButton>
        <ToolButton title="Upload files" onClick={() => pickUpload(false)} disabled={!path}>
          <Upload />
        </ToolButton>
        <ToolButton title="Upload folder" onClick={() => pickUpload(true)} disabled={!path}>
          <FolderUp />
        </ToolButton>
      </div>

      {error && <div className="text-destructive shrink-0 border-b px-3 py-1.5 text-xs break-all">{error}</div>}

      <ContextMenu.Root>
        <ContextMenu.Trigger asChild disabled={!path}>
          <div
            tabIndex={-1}
            onKeyDown={onKeyDown}
            // A click on the empty space below the rows clears the selection
            onClick={(e) => !(e.target as HTMLElement).closest('tbody tr') && setSelected(new Set())}
            className="min-h-0 flex-1 overflow-auto outline-none"
          >
            {!path && loading ? (
              <div className="text-muted-foreground flex h-full items-center justify-center gap-2 text-sm">
                <LoaderCircle className="size-4 animate-spin" /> Opening SFTP (finish logging in to the console if it asks)…
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-background text-muted-foreground sticky top-0 text-left text-xs">
                  <tr className="[&>th]:px-3 [&>th]:py-1.5 [&>th]:font-medium">
                    <SortHeader label="Name" column="name" sort={sort} onSort={changeSort} />
                    <SortHeader label="Size" column="size" sort={sort} onSort={changeSort} className="w-24 text-right" right />
                    <SortHeader label="Modified" column="modified" sort={sort} onSort={changeSort} className="w-44" />
                    <th className="w-28">Permissions</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((f) => {
                    const targets = targetsOf(f)
                    const many = targets.length > 1
                    return (
                      <ContextMenu.Root key={f.path}>
                        <ContextMenu.Trigger asChild>
                          <tr
                            data-dir={f.is_dir ? f.path : undefined}
                            onClick={(e) => clickRow(f, e)}
                            onContextMenu={() => rightClickRow(f)}
                            onDoubleClick={() => open(f)}
                            className={cn(
                              'cursor-default select-none [&>td]:px-3 [&>td]:py-1',
                              selected.has(f.path) ? 'bg-accent' : 'hover:bg-accent/50',
                              f.is_dir && dropTarget === f.path && 'bg-primary/10 outline-primary outline-2 -outline-offset-2',
                            )}
                          >
                            <td className="flex items-center gap-2">
                              {f.kind === 'link' ? (
                                <Link2 className="size-4 shrink-0 text-sky-500" />
                              ) : f.is_dir ? (
                                <Folder className="size-4 shrink-0 text-amber-500" />
                              ) : (
                                <File className="text-muted-foreground size-4 shrink-0" />
                              )}
                              <span className="truncate">{f.name}</span>
                            </td>
                            <td className="text-muted-foreground text-right tabular-nums">{f.is_dir ? '' : formatSize(f.size)}</td>
                            <td className="text-muted-foreground tabular-nums">{formatTime(f.modified)}</td>
                            <td className="text-muted-foreground font-mono text-xs">{f.permissions}</td>
                          </tr>
                        </ContextMenu.Trigger>
                        <ContextMenu.Portal>
                          <ContextMenu.Content className="bg-popover text-popover-foreground z-50 min-w-40 rounded-md border p-1 shadow-md">
                            {!many && f.is_dir && (
                              <ContextMenu.Item className={MENU_ITEM} onSelect={() => load(f.path)}>
                                <Folder /> Open
                              </ContextMenu.Item>
                            )}
                            {!many && (
                              <ContextMenu.Item className={MENU_ITEM} onSelect={() => onOpenTerminal(f.is_dir ? f.path : parentOf(f.path))}>
                                <SquareTerminal /> Open in terminal
                              </ContextMenu.Item>
                            )}
                            <ContextMenu.Item className={MENU_ITEM} onSelect={() => download(targets)}>
                              <Download /> {many ? `Download ${targets.length} items` : 'Download'}
                            </ContextMenu.Item>
                            {!many && (
                              <ContextMenu.Item className={MENU_ITEM} onSelect={() => rename(f)}>
                                Rename…
                              </ContextMenu.Item>
                            )}
                            <ContextMenu.Item className={MENU_ITEM} onSelect={() => writeText(targets.map((t) => t.path).join('\n'))}>
                              {many ? 'Copy paths' : 'Copy path'}
                            </ContextMenu.Item>
                            <ContextMenu.Separator className="bg-border my-1 h-px" />
                            <ContextMenu.Item className={cn(MENU_ITEM, 'text-destructive')} onSelect={() => setDeleting(targets)}>
                              {many ? `Delete ${targets.length} items…` : 'Delete…'}
                            </ContextMenu.Item>
                          </ContextMenu.Content>
                        </ContextMenu.Portal>
                      </ContextMenu.Root>
                      )
                  })}
                  {path && !files.length && !loading && (
                    <tr>
                      <td colSpan={4} className="text-muted-foreground px-3 py-6 text-center">
                        Empty folder. Drop files here to upload.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="bg-popover text-popover-foreground z-50 min-w-44 rounded-md border p-1 shadow-md">
            <ContextMenu.Item className={MENU_ITEM} onSelect={() => path && onOpenTerminal(path)}>
              <SquareTerminal /> Open terminal here
            </ContextMenu.Item>
            <ContextMenu.Separator className="bg-border my-1 h-px" />
            <ContextMenu.Item className={MENU_ITEM} onSelect={newFolder}>
              <FolderPlus /> New folder…
            </ContextMenu.Item>
            <ContextMenu.Item className={MENU_ITEM} onSelect={() => pickUpload(false)}>
              <Upload /> Upload files…
            </ContextMenu.Item>
            <ContextMenu.Item className={MENU_ITEM} onSelect={() => pickUpload(true)}>
              <FolderUp /> Upload folder…
            </ContextMenu.Item>
            <ContextMenu.Separator className="bg-border my-1 h-px" />
            <ContextMenu.Item className={MENU_ITEM} onSelect={refresh}>
              <RefreshCw /> Refresh
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {dropTarget && (
        <div className="border-primary bg-background/90 pointer-events-none absolute right-3 bottom-3 rounded-md border border-dashed px-3 py-1.5 text-sm font-medium shadow-sm">
          Drop to upload to <span className="font-mono">{dropTarget}</span>
        </div>
      )}

      {naming && (
        <NameDialog
          title={naming.title}
          initial={naming.initial}
          onClose={() => setNaming(null)}
          onSubmit={(name) => {
            naming.submit(name)
            setNaming(null)
          }}
        />
      )}
      <ConfirmDialog
        open={!!pendingUpload}
        title="Upload"
        message={
          pendingUpload
            ? `Upload ${describe(pendingUpload.paths.map(baseName))} to ${pendingUpload.dir}? Files with the same name are overwritten.`
            : ''
        }
        confirmLabel="Upload"
        destructive={false}
        onCancel={() => setPendingUpload(null)}
        onConfirm={() => {
          const { paths, dir } = pendingUpload!
          setPendingUpload(null)
          upload(paths, dir)
        }}
      />
      <ConfirmDialog
        open={!!deleting}
        title={deleting?.length !== 1 ? 'Delete items' : `Delete ${deleting[0].is_dir ? 'folder' : 'file'}`}
        message={deleteMessage(deleting ?? [])}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const targets = deleting!
          setDeleting(null)
          act(() => sftpRemove(sessionId, targets.map((f) => f.path)))
        }}
      />
    </div>
  )
}
