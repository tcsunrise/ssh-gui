import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ClipboardCopy, Import, KeySquare, Pencil, Plus, RefreshCw, SquareTerminal, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Badge,
  Card,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/display'
import PageHeader from '@/components/PageHeader'
import HostDialog from '@/components/HostDialog'
import ConfirmDialog from '@/components/ConfirmDialog'
import ImportDialog from '@/components/ImportDialog'
import DeployKeyDialog from '@/components/DeployKeyDialog'
import ListToolbar, { EmptyState, cardGrid } from '@/components/ListToolbar'
import { useViewMode } from '@/components/ViewToggle'
import { deleteHost, importHosts, listHosts, passwordSet, saveHost, type HostEntry } from '@/api'
import { cn, copyText, errorText } from '@/lib/utils'
import { useIpMask } from '@/lib/privacy'
import { useTerminals } from '@/lib/terminals'
import { useVmGroupSync, useVms, vmForHost, vmGroupName, VmBadge } from '@/lib/vbox'
import { SyncVmsButton } from '@/components/SyncVmsDialog'
import GroupHeader, { useCollapsedGroups } from '@/components/GroupHeader'

const UNGROUPED = 'Ungrouped'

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

/** Group filter values besides a group name */
const ALL_GROUPS = '__all__'
const NO_GROUP = '__none__'

/** Whether `h` contains the search text `q` (lowercase) and is in `group` */
function matches(h: HostEntry, q: string, group: string) {
  if (group !== ALL_GROUPS && (h.group?.trim() || NO_GROUP) !== group) return false
  return [h.name, h.hostname, h.user, String(h.port ?? 22), h.identity_file].some((v) => v?.toLowerCase().includes(q))
}

export default function HostsPage() {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState(ALL_GROUPS)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<HostEntry>()
  const [deleting, setDeleting] = useState<string>()
  const [importOpen, setImportOpen] = useState(false)
  const [deployOpen, setDeployOpen] = useState(false)
  const [view, setView] = useViewMode('hosts')
  const { isOpen, toggleGroup } = useCollapsedGroups('hosts:collapsed')
  const { mask, maskUser } = useIpMask()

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
    mutationFn: async (name: string) => {
      await deleteHost(name)
      await passwordSet(name, null).catch(() => {})
    },
    onSuccess: () => {
      refresh()
      toast.success('Deleted')
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const { open: openSession } = useTerminals()
  const { data: vms } = useVms().vms
  useVmGroupSync(hosts, vms)
  const editingVm = editing && vmForHost(editing, hosts, vms)

  const q = query.trim().toLowerCase()
  const filtered = (hosts ?? []).filter((h) => matches(h, q, group))
  // Cards are sectioned by group; the table lists `filtered` flat with a Group column
  const sections = groupHosts(filtered)
  // Without any groups, skip the section headers entirely
  const grouped = sections.some((s) => s.name !== UNGROUPED)
  const groupNames = groupHosts(hosts ?? []).map((s) => s.name).filter((n) => n !== UNGROUPED)

  const openDialog = (host?: HostEntry) => {
    setEditing(host)
    setDialogOpen(true)
  }

  const actions = (h: HostEntry) => (
    <>
      <Button variant="ghost" size="icon-sm" title="Connect" onClick={() => openSession(h.name)}>
        <SquareTerminal />
      </Button>
      <Button variant="ghost" size="icon-sm" title={`Copy "ssh ${h.name}"`} onClick={() => copyText(`ssh ${h.name}`, 'Command')}>
        <ClipboardCopy />
      </Button>
      <Button variant="ghost" size="icon-sm" title="Edit" onClick={() => openDialog(h)}>
        <Pencil />
      </Button>
      <Button variant="ghost" size="icon-sm" title="Delete" onClick={() => setDeleting(h.name)}>
        <Trash2 />
      </Button>
    </>
  )

  const vmBadge = (h: HostEntry, className?: string) => {
    const vm = vmForHost(h, hosts, vms)
    return vm && <VmBadge vm={vm} className={className} />
  }

  const empty = q || group !== ALL_GROUPS ? 'No matching hosts' : 'No hosts configured yet'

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
        placeholder="Search anything"
        view={view}
        onViewChange={setView}
      >
        <Select value={group} onValueChange={setGroup}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_GROUPS}>All groups</SelectItem>
            {groupNames.map((g) => (
              <SelectItem key={g} value={g}>
                {g}
              </SelectItem>
            ))}
            <SelectItem value={NO_GROUP}>{UNGROUPED}</SelectItem>
          </SelectContent>
        </Select>
      </ListToolbar>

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
                            {h.user && (
                              <>
                                {maskUser(h.user)}@
                              </>
                            )}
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
              <TableHead className="w-24">Port</TableHead>
              <TableHead className="w-40">Group</TableHead>
              <TableHead>Identity File</TableHead>
              <TableHead className="w-32">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((h) => (
              <TableRow key={h.name}>
                <TableCell>
                  <span className="font-medium">{h.name}</span>
                  {vmBadge(h, 'ml-2')}
                  {h.proxy_jump && <Badge className="ml-2">via {mask(h.proxy_jump)}</Badge>}
                </TableCell>
                <TableCell>{h.hostname ? mask(h.hostname) : '-'}</TableCell>
                <TableCell>{h.user ? maskUser(h.user) : '-'}</TableCell>
                <TableCell>{h.port ?? 22}</TableCell>
                <TableCell className="text-muted-foreground">{h.group?.trim() || '-'}</TableCell>
                <TableCell className="text-muted-foreground max-w-40 truncate" title={h.identity_file}>
                  {h.identity_file?.split(/[\\/]/).pop() ?? '-'}
                </TableCell>
                <TableCell>
                  {/* Pull the first icon in line with the header text */}
                  <div className="-ml-2 flex">{actions(h)}</div>
                </TableCell>
              </TableRow>
            ))}
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground h-24 text-center">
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
        vm={editingVm ? { name: editingVm.name, group: vmGroupName(editingVm) } : undefined}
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
