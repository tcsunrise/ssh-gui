import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { toast } from 'sonner'
import { Copy, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/display'
import PageHeader from '@/components/PageHeader'
import KeyDialog, { type KeyForm } from '@/components/KeyDialog'
import ConfirmDialog from '@/components/ConfirmDialog'
import ListToolbar, { EmptyState, cardGrid } from '@/components/ListToolbar'
import { useViewMode } from '@/components/ViewToggle'
import { deleteKey, generateKey, listKeys, readPublicKey, type KeyInfo } from '@/api'
import { errorText } from '@/lib/utils'
import { useIpMask } from '@/lib/privacy'

export default function KeysPage() {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [deleting, setDeleting] = useState<KeyInfo>()
  const [view, setView] = useViewMode('keys', 'cards')
  const { mask } = useIpMask()

  const { data: keys, isLoading, error, refetch } = useQuery({ queryKey: ['keys'], queryFn: listKeys })
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['keys'] })

  const generate = useMutation({
    mutationFn: (f: KeyForm) => generateKey(f.keyType, f.name, f.comment, f.passphrase),
    onSuccess: () => {
      refresh()
      setDialogOpen(false)
      toast.success('Key generated')
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const remove = useMutation({
    mutationFn: deleteKey,
    onSuccess: () => {
      refresh()
      toast.success('Deleted')
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const copy = async (key: KeyInfo) => {
    try {
      await writeText(await readPublicKey(key.path))
      toast.success('Public key copied')
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  const q = query.trim().toLowerCase()
  const filtered = (keys ?? []).filter((k) => [k.name, k.key_type, k.comment].some((v) => v.toLowerCase().includes(q)))
  const empty = q ? 'No matching keys' : 'No keys found in ~/.ssh'

  const actions = (k: KeyInfo) => (
    <>
      <Button variant="ghost" size="icon" title="Copy public key" onClick={() => copy(k)}>
        <Copy />
      </Button>
      <Button variant="ghost" size="icon" title="Delete" onClick={() => setDeleting(k)}>
        <Trash2 />
      </Button>
    </>
  )

  return (
    <>
      <PageHeader title="SSH Keys">
        <Button variant="outline" onClick={() => refetch()}>
          <RefreshCw /> Refresh
        </Button>
        <Button onClick={() => setDialogOpen(true)}>
          <Plus /> Generate Key
        </Button>
      </PageHeader>

      <ListToolbar
        query={query}
        onQueryChange={setQuery}
        placeholder="Search name, type or comment"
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
          <div className={cardGrid}>
            {filtered.map((k) => (
              <Card key={k.path} className="flex-row items-center gap-3 py-3 pr-2">
                <div className="bg-muted shrink-0 rounded-lg p-2">
                  <KeyRound className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{k.name}</div>
                  <div className="text-muted-foreground text-xs">{k.key_type}</div>
                </div>
                <div className="flex shrink-0">{actions(k)}</div>
              </Card>
            ))}
          </div>
        )
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Comment</TableHead>
              <TableHead>Fingerprint</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((k) => (
              <TableRow key={k.path}>
                <TableCell className="font-medium" title={k.path}>{k.name}</TableCell>
                <TableCell>
                  <Badge>{k.key_type}</Badge>
                </TableCell>
                <TableCell className="text-muted-foreground max-w-48 truncate">{mask(k.comment) || '-'}</TableCell>
                <TableCell className="text-muted-foreground max-w-72 truncate font-mono text-xs">{k.fingerprint}</TableCell>
                <TableCell className="text-right">{actions(k)}</TableCell>
              </TableRow>
            ))}
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="text-muted-foreground h-24 text-center">
                  {empty}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}

      <KeyDialog
        open={dialogOpen}
        generating={generate.isPending}
        onClose={() => setDialogOpen(false)}
        onGenerate={(f) => generate.mutate(f)}
      />

      <ConfirmDialog
        open={deleting !== undefined}
        title="Delete Key"
        message={`Both the private and public key files will be deleted: ${deleting?.path}`}
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => {
          remove.mutate(deleting!.path)
          setDeleting(undefined)
        }}
      />
    </>
  )
}
