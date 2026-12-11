import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Box } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { GroupInput, KeyPathInput } from '@/components/pickers'
import { listHosts, saveHost, vboxSetLink, type VmInfo } from '@/api'
import { useIpMask } from '@/lib/privacy'
import { unsyncedVms, useVms, vmAlias } from '@/lib/vbox'
import { cn, errorText } from '@/lib/utils'

const checkbox = 'accent-primary size-4 cursor-pointer'

interface Row {
  vm: VmInfo
  checked: boolean
  alias: string
  ip: string
}

const ALIAS = /^[A-Za-z0-9._-]+$/

/** Writes SSH hosts for VMs that have none, so `ssh <alias>` works in any program */
function SyncVmsDialog({ vms, onClose }: { vms: VmInfo[]; onClose: () => void }) {
  const queryClient = useQueryClient()
  const { mask, maskInput } = useIpMask()
  const { data: hosts } = useQuery({ queryKey: ['hosts'], queryFn: listHosts })
  const [rows, setRows] = useState<Row[]>([])
  const [common, setCommon] = useState({ user: '', identity: '', group: 'VirtualBox' })

  useEffect(() => {
    const taken = (hosts ?? []).map((h) => h.name)
    setRows(
      vms.map((vm) => {
        const alias = vmAlias(vm, taken)
        taken.push(alias)
        return { vm, checked: true, alias, ip: vm.ips[0].address }
      }),
    )
    // Only when the dialog opens: later list refreshes must not undo the user's edits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const set = (i: number, patch: Partial<Row>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)))
  const chosen = rows.filter((r) => r.checked)
  const existing = new Set((hosts ?? []).map((h) => h.name))
  const aliasError = (r: Row) =>
    !ALIAS.test(r.alias)
      ? 'Letters, digits, . _ - only'
      : existing.has(r.alias) || chosen.filter((o) => o.alias === r.alias).length > 1
        ? 'Alias already used'
        : null
  const valid = chosen.length > 0 && chosen.every((r) => !aliasError(r))

  const sync = useMutation({
    mutationFn: async () => {
      for (const r of chosen) {
        await saveHost(null, {
          name: r.alias,
          hostname: r.ip,
          user: common.user.trim() || undefined,
          identity_file: common.identity.trim() || undefined,
          group: common.group.trim() || undefined,
          extra: [],
        })
        await vboxSetLink(r.vm.id, r.alias)
      }
    },
    onSuccess: () => {
      toast.success(`Added ${chosen.length} host${chosen.length === 1 ? '' : 's'} to ~/.ssh/config`)
      onClose()
    },
    onError: (e) => toast.error(errorText(e)),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['hosts'] })
      queryClient.invalidateQueries({ queryKey: ['vms'] })
    },
  })

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Sync VirtualBox VMs</DialogTitle>
          <DialogDescription>
            Adds these VMs to ~/.ssh/config, so <code className="font-mono">ssh &lt;alias&gt;</code> works in any program, and links them.
          </DialogDescription>
        </DialogHeader>

        <div className="grid max-h-72 gap-1 overflow-y-auto">
          {rows.map((r, i) => {
            const error = r.checked ? aliasError(r) : null
            return (
              <div key={r.vm.id} className={cn('grid grid-cols-[auto_1fr_1fr_1fr] items-center gap-3 rounded-md border px-3 py-2', !r.checked && 'opacity-60')}>
                <input type="checkbox" className={checkbox} checked={r.checked} onChange={(e) => set(i, { checked: e.target.checked })} />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{r.vm.name}</div>
                  <div className="text-muted-foreground text-xs">{r.vm.state}</div>
                </div>
                <div>
                  <Input
                    value={r.alias}
                    disabled={!r.checked}
                    aria-invalid={!!error}
                    title={error ?? 'SSH alias'}
                    onChange={(e) => set(i, { alias: e.target.value.trim() })}
                    className="h-8 font-mono text-xs"
                  />
                  {error && <div className="text-destructive mt-0.5 text-xs">{error}</div>}
                </div>
                <select
                  value={r.ip}
                  disabled={!r.checked}
                  onChange={(e) => set(i, { ip: e.target.value })}
                  className={cn('border-input h-8 rounded-md border bg-transparent px-2 font-mono text-xs', maskInput)}
                >
                  {r.vm.ips.map((ip) => (
                    <option key={ip.address} value={ip.address}>
                      {mask(ip.address)} ({ip.source})
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Field label="User" hint="For all hosts above">
            <Input value={common.user} placeholder="root" onChange={(e) => setCommon({ ...common, user: e.target.value })} />
          </Field>
          <Field label="Identity File">
            <KeyPathInput value={common.identity} onChange={(v) => setCommon({ ...common, identity: v })} />
          </Field>
          <Field label="Group">
            <GroupInput value={common.group} onChange={(v) => setCommon({ ...common, group: v })} />
          </Field>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid || sync.isPending} onClick={() => sync.mutate()}>
            {sync.isPending ? 'Adding…' : `Add ${chosen.length} host${chosen.length === 1 ? '' : 's'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Header button that appears while some VMs have no SSH host */
export function SyncVmsButton() {
  const { data: vms } = useVms().vms
  const { data: hosts } = useQuery({ queryKey: ['hosts'], queryFn: listHosts })
  const [open, setOpen] = useState<VmInfo[] | null>(null)
  const pending = unsyncedVms(vms, hosts)
  if (!pending.length && !open) return null
  return (
    <>
      <Button variant="outline" title="Add VirtualBox VMs to ~/.ssh/config" onClick={() => setOpen(pending)}>
        <Box /> Sync VirtualBox
        <span className="bg-primary text-primary-foreground rounded-full px-1.5 text-xs">{pending.length}</span>
      </Button>
      {open && <SyncVmsDialog vms={open} onClose={() => setOpen(null)} />}
    </>
  )
}
