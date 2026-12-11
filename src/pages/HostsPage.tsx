import { Fragment, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronRight, Folder, Import, KeySquare, Pencil, Plus, RefreshCw, SquareTerminal, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/display'
import PageHeader from '@/components/PageHeader'
import HostDialog from '@/components/HostDialog'
import ConfirmDialog from '@/components/ConfirmDialog'
import ImportDialog from '@/components/ImportDialog'
import DeployKeyDialog from '@/components/DeployKeyDialog'
import ListToolbar, { EmptyState, cardGrid } from '@/components/ListToolbar'
import { useViewMode } from '@/components/ViewToggle'
import { deleteHost, importHosts, listHosts, saveHost, type HostEntry } from '@/api'
import { cn, errorText } from '@/lib/utils'
import { useIpMask } from '@/lib/privacy'
import { useTerminals } from '@/lib/terminals'
import { useVms, vmForHost, VmBadge } from '@/lib/vbox'
import { SyncVmsButton } from '@/components/SyncVmsDialog'

const UNGROUPED = 'Ungrouped'
const COLLAPSED_KEY = 'hosts:collapsed'

/** Sections sorted by group name, with ungrouped hosts last */
function groupHosts(hosts: HostEntry[]) {
  const map = new Map<string, HostEntry[]>()
  for (const h of hosts) {
    const name = h.group?.trim() || UNGROUPED
    map.set(name, [...(map.get(name) ?? []), h])
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a === UNGROUPED ? 1 : b === UNGROUPED ? -1 : a.localeCompare(b)))
    .map(([name, hosts]) => ({ name, hosts }))
}

function useCollapsedGroups() {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]'))
    } catch {
      return new Set()
    }
  })

  const toggleGroup = (name: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
      } catch {
        // storage unavailable; collapse state just won't persist
      }
      return next
    })

  return { isOpen: (name: string) => !collapsed.has(name), toggleGroup }
}

function GroupHeader({ name, count, open, onToggle }: { name: string; count: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="hover:text-foreground text-muted-foreground flex items-center gap-1.5 text-sm font-medium"
    >
      <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />
      <Folder className="size-4" />
      <span className="text-foreground">{name}</span>
      <span className="text-xs">({count})</span>
    </button>
  )
}

export default function HostsPage() {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<HostEntry>()
  const [deleting, setDeleting] = useState<string>()
  const [importOpen, setImportOpen] = useState(false)
  const [deployOpen, setDeployOpen] = useState(false)
  const [view, setView] = useViewMode('hosts')
  const { isOpen, toggleGroup } = useCollapsedGroups()
  const { mask } = useIpMask()

  const { data: hosts, isLoading, error, refetch } = useQuery({ queryKey: ['hosts'], queryFn: listHosts })
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['hosts'] })

  const save = useMutation({
    mutationFn: (entry: HostEntry) => saveHost(editing?.name ?? null, entry),
    onSuccess: () => {
      refresh()
      setDialogOpen(false)
      toast.success('Saved')
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const bulkImport = useMutation({
    mutationFn: importHosts,
    onSuccess: ({ added, skipped }) => {
      refresh()
      setImportOpen(false)
      const msg = `Imported ${added} host${added === 1 ? '' : 's'}`
      if (skipped.length) toast.warning(`${msg}, skipped ${skipped.length} existing: ${skipped.join(', ')}`)
      else toast.success(msg)
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const remove = useMutation({
    mutationFn: deleteHost,
    onSuccess: () => {
      refresh()
      toast.success('Deleted')
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const { open: openSession } = useTerminals()
  const { data: vms } = useVms().vms

  const q = query.trim().toLowerCase()
  const filtered = (hosts ?? []).filter((h) =>
    [h.name, h.hostname, h.user, h.group].some((v) => v?.toLowerCase().includes(q)),
  )
  const sections = groupHosts(filtered)
  // Without any groups, skip the section headers entirely
  const grouped = sections.some((s) => s.name !== UNGROUPED)

  const openDialog = (host?: HostEntry) => {
    setEditing(host)
    setDialogOpen(true)
  }

  const actions = (h: HostEntry) => (
    <>
      <Button variant="ghost" size="icon" title="Connect" onClick={() => openSession(h.name)}>
        <SquareTerminal />
      </Button>
      <Button variant="ghost" size="icon" title="Edit" onClick={() => openDialog(h)}>
        <Pencil />
      </Button>
      <Button variant="ghost" size="icon" title="Delete" onClick={() => setDeleting(h.name)}>
        <Trash2 />
      </Button>
    </>
  )

  const vmBadge = (h: HostEntry, className?: string) => {
    const vm = vmForHost(h, hosts, vms)
    return vm && <VmBadge vm={vm} className={className} />
  }

  const empty = q ? 'No matching hosts' : 'No hosts configured yet'

  return (
    <>
      <PageHeader title="SSH Hosts">
        <SyncVmsButton />
        <Button variant="outline" onClick={() => refetch()}>
          <RefreshCw /> Refresh
        </Button>
        <Button variant="outline" onClick={() => setDeployOpen(true)} disabled={!hosts?.length}>
          <KeySquare /> Deploy Key
        </Button>
        <Button variant="outline" onClick={() => setImportOpen(true)}>
          <Import /> Import
        </Button>
        <Button onClick={() => openDialog()}>
          <Plus /> Add Host
        </Button>
      </PageHeader>

      <ListToolbar
        query={query}
        onQueryChange={setQuery}
        placeholder="Search alias, address, user or group"
        view={view}
        onViewChange={setView}
      />

      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : error ? (
        <p className="text-destructive">{errorText(error)}</p>
      ) : view === 'cards' ? (
        filtered.length === 0 ? (
          <EmptyState>{empty}</EmptyState>
        ) : (
          <div className="grid gap-5">
            {sections.map((s) => (
              <section key={s.name}>
                {grouped && (
                  <GroupHeader name={s.name} count={s.hosts.length} open={isOpen(s.name)} onToggle={() => toggleGroup(s.name)} />
                )}
                {(!grouped || isOpen(s.name)) && (
                  <div className={cn(cardGrid, grouped && 'mt-2')}>
                    {s.hosts.map((h) => (
                      <Card key={h.name} className="flex-row items-center gap-2 py-3 pr-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium">{h.name}</span>
                            {vmBadge(h)}
                          </div>
                          <div className="text-muted-foreground truncate font-mono text-xs">
                            {h.user ? `${h.user}@` : ''}
                            {mask(h.hostname ?? h.name)}
                            {h.port && h.port !== 22 ? `:${h.port}` : ''}
                          </div>
                        </div>
                        <div className="flex shrink-0">{actions(h)}</div>
                      </Card>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        )
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Alias</TableHead>
              <TableHead>Address</TableHead>
              <TableHead>User</TableHead>
              <TableHead>Port</TableHead>
              <TableHead>Identity File</TableHead>
              <TableHead className="w-36" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {sections.map((s) => (
              <Fragment key={s.name}>
                {grouped && (
                  <TableRow className="bg-muted/30 hover:bg-muted/30">
                    <TableCell colSpan={6} className="py-1.5">
                      <GroupHeader name={s.name} count={s.hosts.length} open={isOpen(s.name)} onToggle={() => toggleGroup(s.name)} />
                    </TableCell>
                  </TableRow>
                )}
                {(!grouped || isOpen(s.name)) &&
                  s.hosts.map((h) => (
                    <TableRow key={h.name}>
                      <TableCell className={cn(grouped && 'pl-8')}>
                        <span className="font-medium">{h.name}</span>
                        {vmBadge(h, 'ml-2')}
                        {h.proxy_jump && <Badge className="ml-2">via {mask(h.proxy_jump)}</Badge>}
                      </TableCell>
                      <TableCell>{h.hostname ? mask(h.hostname) : '-'}</TableCell>
                      <TableCell>{h.user ?? '-'}</TableCell>
                      <TableCell>{h.port ?? 22}</TableCell>
                      <TableCell className="text-muted-foreground max-w-60 truncate">{h.identity_file ?? '-'}</TableCell>
                      <TableCell className="text-right">{actions(h)}</TableCell>
                    </TableRow>
                  ))}
              </Fragment>
            ))}
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-muted-foreground h-24 text-center">
                  {empty}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}

      <HostDialog
        open={dialogOpen}
        host={editing}
        saving={save.isPending}
        onClose={() => setDialogOpen(false)}
        onSave={(entry) => save.mutate(entry)}
      />

      <ImportDialog
        open={importOpen}
        importing={bulkImport.isPending}
        onClose={() => setImportOpen(false)}
        onImport={(entries) => bulkImport.mutate(entries)}
      />

      <DeployKeyDialog open={deployOpen} hosts={hosts ?? []} onClose={() => setDeployOpen(false)} />

      <ConfirmDialog
        open={deleting !== undefined}
        title="Delete Host"
        message={`Delete host "${deleting}"?`}
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => {
          remove.mutate(deleting!)
          setDeleting(undefined)
        }}
      />
    </>
  )
}
