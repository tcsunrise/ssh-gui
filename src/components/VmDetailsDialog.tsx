import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { toast } from 'sonner'
import { Camera, Copy, History, Info, LoaderCircle, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/display'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, Switch } from '@/components/ui/form'
import ConfirmDialog from '@/components/ConfirmDialog'
import {
  vboxDetails,
  vboxModify,
  vboxScreenshot,
  vboxSnapshotDelete,
  vboxSnapshotRestore,
  vboxSnapshots,
  vboxSnapshotTake,
  type VmInfo,
  type VmSnapshot,
} from '@/api'
import { copyImage } from '@/lib/snapshot'
import { cn, errorText } from '@/lib/utils'

export type VmTab = 'overview' | 'snapshots' | 'screen'

const TABS: { id: VmTab; label: string; icon: typeof Info }[] = [
  { id: 'overview', label: 'Overview', icon: Info },
  { id: 'snapshots', label: 'Snapshots', icon: History },
  { id: 'screen', label: 'Screen', icon: Camera },
]

const textarea =
  'border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 min-h-20 w-full rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px] disabled:opacity-60'

const isOff = (state: string) => state === 'poweroff' || state === 'aborted'
const isOn = (state: string) => state === 'running' || state === 'paused'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{title}</h3>
      {children}
    </section>
  )
}

function Overview({ vm }: { vm: VmInfo }) {
  const queryClient = useQueryClient()
  const { data, error } = useQuery({ queryKey: ['vmDetails', vm.id], queryFn: () => vboxDetails(vm.id) })
  const [form, setForm] = useState({ cpus: '', memory: '', description: '', group: '' })
  const groupOf = (group: string) => group.replace(/^\/+/, '')

  useEffect(() => {
    if (data) setForm({ cpus: String(data.cpus), memory: String(data.memory_mb), description: data.description, group: groupOf(data.group) })
  }, [data])

  const save = useMutation({
    mutationFn: () => vboxModify(vm.id, Number(form.cpus), Number(form.memory), form.description, form.group),
    onSuccess: () => {
      toast.success('Saved')
      queryClient.invalidateQueries({ queryKey: ['vmDetails', vm.id] })
      queryClient.invalidateQueries({ queryKey: ['vms'] })
      queryClient.invalidateQueries({ queryKey: ['hosts'] })
    },
    onError: (e) => toast.error(errorText(e)),
  })

  if (error) return <p className="text-destructive text-sm">{errorText(error)}</p>
  if (!data) return <LoaderCircle className="text-muted-foreground size-5 animate-spin" />

  const editable = isOff(data.state)
  const changed =
    form.cpus !== String(data.cpus) ||
    form.memory !== String(data.memory_mb) ||
    form.description !== data.description ||
    form.group !== groupOf(data.group)
  const valid = Number(form.cpus) >= 1 && Number(form.cpus) <= 64 && Number(form.memory) >= 4

  return (
    <div className="grid gap-6">
      <Section title="Hardware">
        {!editable && <p className="text-muted-foreground text-xs">Shut the VM down to change its group, CPUs, memory or description.</p>}
        <Field label="Group" hint="Its SSH hosts follow this group in ~/.ssh/config. Empty: no group.">
          <Input value={form.group} disabled={!editable} placeholder="e.g. MySQL" onChange={(e) => setForm({ ...form, group: e.target.value })} />
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="OS">
            <Input value={data.os} disabled />
          </Field>
          <Field label="CPUs">
            <Input value={form.cpus} disabled={!editable} onChange={(e) => setForm({ ...form, cpus: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="Memory (MB)">
            <Input value={form.memory} disabled={!editable} onChange={(e) => setForm({ ...form, memory: e.target.value.replace(/\D/g, '') })} />
          </Field>
        </div>
        <Field label="Description" hint="IP addresses written here are used to match an SSH host.">
          <textarea
            className={textarea}
            value={form.description}
            disabled={!editable}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </Field>
        {editable && (
          <div className="flex justify-end">
            <Button size="sm" disabled={!changed || !valid || save.isPending} onClick={() => save.mutate()}>
              Save
            </Button>
          </div>
        )}
      </Section>

      <Section title="Network">
        {data.nics.length ? (
          <div className="grid gap-1 text-sm">
            {data.nics.map((nic) => (
              <div key={nic.slot} className="flex items-center gap-3 rounded-md border px-3 py-2">
                <span className="text-muted-foreground w-14">NIC {nic.slot}</span>
                <Badge>{nic.kind}</Badge>
                <span className="min-w-0 flex-1 truncate">{nic.attachment}</span>
                <span className="text-muted-foreground font-mono text-xs">{nic.mac}</span>
                {!nic.connected && <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400">unplugged</Badge>}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">No network adapters</p>
        )}
      </Section>

      <Section title="Storage">
        {data.disks.length ? (
          <div className="grid gap-1 text-sm">
            {data.disks.map((disk) => (
              <div key={`${disk.controller}-${disk.slot}`} className="flex items-center gap-3 rounded-md border px-3 py-2">
                <span className="text-muted-foreground w-20 shrink-0">
                  {disk.controller} {disk.slot}
                </span>
                {disk.optical && <Badge>ISO</Badge>}
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={disk.path}>
                  {disk.path}
                </span>
                <Button variant="ghost" size="icon-sm" title="Copy path" onClick={() => writeText(disk.path).then(() => toast.success('Path copied'))}>
                  <Copy />
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">No disks attached</p>
        )}
      </Section>
    </div>
  )
}

const defaultSnapshotName = () => {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `snapshot-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

function TakeSnapshotDialog({ vm, onClose, onTake }: { vm: VmInfo; onClose: () => void; onTake: (name: string, description: string) => void }) {
  const [name, setName] = useState(defaultSnapshotName)
  const [description, setDescription] = useState('')
  const valid = name.trim() !== '' && !name.trim().startsWith('-')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Take snapshot</DialogTitle>
          <DialogDescription>
            {isOn(vm.state) ? `${vm.name} keeps running; its memory is saved too (live snapshot).` : `Snapshot of ${vm.name}.`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) onTake(name.trim(), description)
          }}
        >
          <Field label="Name">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
          </Field>
          <Field label="Description">
            <textarea className={textarea} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Take snapshot
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Snapshots({ vm }: { vm: VmInfo }) {
  const queryClient = useQueryClient()
  const { data, error, isLoading } = useQuery({ queryKey: ['vmSnapshots', vm.id], queryFn: () => vboxSnapshots(vm.id) })
  const [taking, setTaking] = useState(false)
  const [confirm, setConfirm] = useState<{ snapshot: VmSnapshot; kind: 'restore' | 'delete' } | null>(null)
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['vmSnapshots', vm.id] })
    queryClient.invalidateQueries({ queryKey: ['vms'] })
  }

  const run = useMutation({
    mutationFn: async (job: { label: string; run: () => Promise<void> }) => {
      const id = toast.loading(`${job.label}…`)
      try {
        await job.run()
        toast.success(`${job.label}: done`, { id })
      } catch (e) {
        toast.error(`${job.label} failed: ${errorText(e)}`, { id })
      }
    },
    onSettled: refresh,
  })

  const running = isOn(vm.state)

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between">
        <p className="text-muted-foreground text-sm">
          {running ? 'Restoring needs the VM shut down or saved first.' : 'Restore rolls the VM back to a snapshot.'}
        </p>
        <Button size="sm" disabled={run.isPending} onClick={() => setTaking(true)}>
          <Plus /> Take snapshot
        </Button>
      </div>

      {error && <p className="text-destructive text-sm">{errorText(error)}</p>}
      {isLoading ? (
        <LoaderCircle className="text-muted-foreground size-5 animate-spin" />
      ) : !data?.length ? (
        <div className="text-muted-foreground rounded-md border border-dashed py-8 text-center text-sm">No snapshots yet</div>
      ) : (
        <div className="grid gap-1">
          {data.map((s) => (
            <div key={s.uuid} className="flex items-center gap-2 rounded-md border px-3 py-2" style={{ marginLeft: s.depth * 20 }}>
              <History className="text-muted-foreground size-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span className="truncate">{s.name}</span>
                  {s.current && <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">current</Badge>}
                </div>
                {s.description && <div className="text-muted-foreground truncate text-xs">{s.description}</div>}
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={running || run.isPending}
                title={running ? 'Shut down or save the VM first' : 'Restore this snapshot'}
                onClick={() => setConfirm({ snapshot: s, kind: 'restore' })}
              >
                <RotateCcw /> Restore
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                title="Delete snapshot"
                disabled={run.isPending}
                className="text-destructive"
                onClick={() => setConfirm({ snapshot: s, kind: 'delete' })}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
        </div>
      )}

      {taking && (
        <TakeSnapshotDialog
          vm={vm}
          onClose={() => setTaking(false)}
          onTake={(name, description) => {
            setTaking(false)
            run.mutate({ label: `Take snapshot ${name}`, run: () => vboxSnapshotTake(vm.id, name, description) })
          }}
        />
      )}
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.kind === 'restore' ? 'Restore snapshot' : 'Delete snapshot'}
        message={
          confirm?.kind === 'restore'
            ? `Restore ${vm.name} to "${confirm.snapshot.name}"? Its current state is discarded unless you take a snapshot first.`
            : `Delete snapshot "${confirm?.snapshot.name}"? Its changes are merged and it can no longer be restored.`
        }
        confirmLabel={confirm?.kind === 'restore' ? 'Restore' : 'Delete'}
        destructive
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const { snapshot, kind } = confirm!
          setConfirm(null)
          run.mutate(
            kind === 'restore'
              ? { label: `Restore ${snapshot.name}`, run: () => vboxSnapshotRestore(vm.id, snapshot.uuid) }
              : { label: `Delete ${snapshot.name}`, run: () => vboxSnapshotDelete(vm.id, snapshot.uuid) },
          )
        }}
      />
    </div>
  )
}

function Screen({ vm }: { vm: VmInfo }) {
  const [auto, setAuto] = useState(false)
  const running = vm.state === 'running'
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['vmScreen', vm.id],
    queryFn: async () => new Blob([await vboxScreenshot(vm.id)], { type: 'image/png' }),
    enabled: running,
    refetchInterval: auto ? 3000 : false,
    gcTime: 0,
  })
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    const u = URL.createObjectURL(data)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [data])

  if (!running) return <p className="text-muted-foreground text-sm">Start the VM to see its screen.</p>

  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={isFetching} onClick={() => refetch()}>
          <RefreshCw className={cn(isFetching && 'animate-spin')} /> Refresh
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!data}
          onClick={() => data && copyImage(data).then(() => toast.success('Screenshot copied'), (e) => toast.error(errorText(e)))}
        >
          <Copy /> Copy
        </Button>
        <label className="text-muted-foreground ml-auto flex items-center gap-2 text-sm">
          Auto refresh <Switch checked={auto} onCheckedChange={setAuto} />
        </label>
      </div>
      {error && <p className="text-destructive text-sm">{errorText(error)}</p>}
      {url && <img src={url} alt={`${vm.name} screen`} className="w-full rounded-md border bg-black [image-rendering:pixelated]" />}
    </div>
  )
}

/** A VM's details, snapshots and screen, as tabs */
export default function VmDetailsDialog({ vm, tab, onTabChange, onClose }: { vm: VmInfo | null; tab: VmTab; onTabChange: (tab: VmTab) => void; onClose: () => void }) {
  return (
    <Dialog open={!!vm} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[min(680px,calc(100vh-4rem))] gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <nav className="bg-sidebar flex w-48 shrink-0 flex-col gap-0.5 border-r p-2">
          <div className="truncate px-2 pt-2 pb-3 text-sm font-semibold" title={vm?.name}>
            {vm?.name}
          </div>
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => onTabChange(id)}
              className={cn(
                'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors [&_svg]:size-4',
                tab === id ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-accent/60',
              )}
            >
              <Icon /> {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto p-6 [scrollbar-gutter:stable]">
          <DialogTitle className="mb-1">{TABS.find((t) => t.id === tab)?.label}</DialogTitle>
          <DialogDescription className="mb-6">
            {vm?.os} · {vm?.state}
          </DialogDescription>
          {vm && tab === 'overview' && <Overview vm={vm} />}
          {vm && tab === 'snapshots' && <Snapshots vm={vm} />}
          {vm && tab === 'screen' && <Screen vm={vm} />}
        </div>
      </DialogContent>
    </Dialog>
  )
}
