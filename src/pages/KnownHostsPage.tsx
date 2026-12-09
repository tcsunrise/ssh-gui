import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/display'
import PageHeader from '@/components/PageHeader'
import ConfirmDialog from '@/components/ConfirmDialog'
import ListToolbar, { EmptyState, cardGrid } from '@/components/ListToolbar'
import { useViewMode } from '@/components/ViewToggle'
import { listKnownHosts, removeKnownHosts, type KnownHost } from '@/api'
import { cn, errorText } from '@/lib/utils'
import { useIpMask } from '@/lib/privacy'

const checkbox = 'accent-primary size-4 cursor-pointer align-middle'

export default function KnownHostsPage() {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [view, setView] = useViewMode('known-hosts')
  const { mask } = useIpMask()

  const { data: entries, isLoading, error, refetch } = useQuery({ queryKey: ['knownHosts'], queryFn: listKnownHosts })

  const remove = useMutation({
    mutationFn: () => removeKnownHosts([...selected]),
    onSuccess: (count) => {
      setSelected(new Set())
      queryClient.invalidateQueries({ queryKey: ['knownHosts'] })
      toast.success(`Removed ${count} entr${count === 1 ? 'y' : 'ies'}. Backup saved as known_hosts.bak`)
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const q = query.trim().toLowerCase()
  const filtered = (entries ?? []).filter(
    (e) => !q || e.hosts.some((h) => h.toLowerCase().includes(q)) || e.key_type.toLowerCase().includes(q),
  )
  const allChecked = filtered.length > 0 && filtered.every((e) => selected.has(e.line))

  const toggle = (line: string) =>
    setSelected((s) => {
      const next = new Set(s)
      if (!next.delete(line)) next.add(line)
      return next
    })

  const toggleAll = () =>
    setSelected((s) => {
      const next = new Set(s)
      filtered.forEach((e) => (allChecked ? next.delete(e.line) : next.add(e.line)))
      return next
    })

  const empty = q ? 'No matching entries' : 'known_hosts is empty'
  const hostLabel = (e: KnownHost) =>
    e.hashed ? <span className="text-muted-foreground italic">hashed entry</span> : <span className="font-mono text-sm">{mask(e.hosts.join(', '))}</span>

  return (
    <>
      <PageHeader title="Known Hosts">
        <Button variant="outline" onClick={() => refetch()}>
          <RefreshCw /> Refresh
        </Button>
        <Button variant="destructive" disabled={selected.size === 0 || remove.isPending} onClick={() => setConfirming(true)}>
          <Trash2 /> Remove {selected.size || ''}
        </Button>
      </PageHeader>

      <ListToolbar query={query} onQueryChange={setQuery} placeholder="Filter by host or key type" view={view} onViewChange={setView}>
        {view === 'cards' && filtered.length > 0 && (
          <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" className={checkbox} checked={allChecked} onChange={toggleAll} /> Select all
          </label>
        )}
      </ListToolbar>

      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : error ? (
        <p className="text-destructive">{errorText(error)}</p>
      ) : view === 'cards' ? (
        filtered.length === 0 ? (
          <EmptyState>{empty}</EmptyState>
        ) : (
          <div className={cardGrid}>
            {filtered.map((e, i) => (
              <Card
                key={`${i}-${e.line}`}
                onClick={() => toggle(e.line)}
                className={cn(
                  'cursor-pointer flex-row items-center gap-3 py-3 transition-colors',
                  selected.has(e.line) ? 'border-primary bg-accent' : 'hover:bg-muted/50',
                )}
              >
                <input type="checkbox" className={checkbox} checked={selected.has(e.line)} readOnly />
                <div className="min-w-0 flex-1 truncate">{hostLabel(e)}</div>
              </Card>
            ))}
          </div>
        )
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <input type="checkbox" className={checkbox} checked={allChecked} onChange={toggleAll} title="Select all" />
              </TableHead>
              <TableHead>Host</TableHead>
              <TableHead>Key Type</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((e, i) => (
              <TableRow key={`${i}-${e.line}`} className="cursor-pointer" onClick={() => toggle(e.line)}>
                <TableCell>
                  <input type="checkbox" className={checkbox} checked={selected.has(e.line)} readOnly />
                </TableCell>
                <TableCell className="whitespace-normal">
                  {e.marker && <Badge className="mr-2">{e.marker}</Badge>}
                  {hostLabel(e)}
                </TableCell>
                <TableCell className="text-muted-foreground">{e.key_type}</TableCell>
              </TableRow>
            ))}
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={3} className="text-muted-foreground h-24 text-center">
                  {empty}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}

      <ConfirmDialog
        open={confirming}
        title="Remove Known Hosts"
        message={`Remove ${selected.size} selected entr${selected.size === 1 ? 'y' : 'ies'} from ~/.ssh/known_hosts? The previous file is backed up as known_hosts.bak.`}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          remove.mutate()
          setConfirming(false)
        }}
      />
    </>
  )
}
