import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Channel } from '@tauri-apps/api/core'
import { CircleCheck, CircleX, LoaderCircle, RefreshCw, SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { saveHost, vboxClone, vboxSetLink, vboxSuggestIp, type HostEntry, type VmInfo } from '@/api'
import { useIpMask } from '@/lib/privacy'
import { useTerminals } from '@/lib/terminals'
import { vmAlias, vmGroupName } from '@/lib/vbox'
import { cn, errorText } from '@/lib/utils'

const checkbox = 'accent-primary size-4 cursor-pointer'
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/

/** Mirrors `hostname_of` in vbox/clone.rs */
const hostnameOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '')

/** "MySQL 5.7_OL7" → "MySQL 5.7_OL7 2", or the next free number */
function cloneName(source: string, vms: VmInfo[]) {
  const names = new Set(vms.map((v) => v.name))
  const base = source.replace(/ \d+$/, '')
  for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`
}

type Phase = { kind: 'form' } | { kind: 'running'; lines: string[] } | { kind: 'done'; lines: string[]; alias?: string } | { kind: 'failed'; lines: string[]; error: string }

/**
 * Clone a VM onto a free host-only address: the clone boots unplugged, is reconfigured through a
 * temporary NAT forward with the source's SSH login, then plugged in under its new address.
 */
export default function CloneVmDialog(props: { vm: VmInfo; vms: VmInfo[]; login: HostEntry | undefined; hosts?: HostEntry[]; onClose: () => void }) {
  const { vm, vms, login, hosts, onClose } = props
  const queryClient = useQueryClient()
  const { open } = useTerminals()
  const { mask, maskText, maskInput } = useIpMask()
  const [name, setName] = useState(() => cloneName(vm.name, vms))
  const [linked, setLinked] = useState(true)
  const [ip, setIp] = useState('')
  const [hostname, setHostname] = useState(() => hostnameOf(cloneName(vm.name, vms)))
  const [alias, setAlias] = useState(() => vmAlias({ ...vm, name: cloneName(vm.name, vms) }, hosts?.map((h) => h.name)))
  const [addHost, setAddHost] = useState(true)
  const [regen, setRegen] = useState(true)
  const [phase, setPhase] = useState<Phase>({ kind: 'form' })

  const suggest = useQuery({ queryKey: ['suggestIp', vm.id], queryFn: () => vboxSuggestIp(vm.id), gcTime: 0, staleTime: 0 })
  useEffect(() => {
    if (suggest.data?.ip && !ip) setIp(suggest.data.ip)
  }, [suggest.data, ip])

  const onNameChange = (value: string) => {
    // Hostname and alias follow the name until edited by hand
    if (hostname === hostnameOf(name)) setHostname(hostnameOf(value))
    if (alias === vmAlias({ ...vm, name }, hosts?.map((h) => h.name))) setAlias(vmAlias({ ...vm, name: value }, hosts?.map((h) => h.name)))
    setName(value)
  }

  const taken = suggest.data?.used.includes(ip)
  const nameTaken = vms.some((v) => v.name === name.trim())
  const aliasTaken = addHost && hosts?.some((h) => h.name === alias)
  const valid =
    !!login && name.trim() && !name.trim().startsWith('-') && !nameTaken && IPV4.test(ip) && !!suggest.data && (!addHost || (/^[A-Za-z0-9._-]+$/.test(alias) && !aliasTaken))

  const clone = useMutation({
    mutationFn: async () => {
      const lines: string[] = []
      const progress = new Channel<string>()
      progress.onmessage = (line) => {
        lines.push(line)
        setPhase({ kind: 'running', lines: [...lines] })
      }
      setPhase({ kind: 'running', lines })
      try {
        const result = await vboxClone(
          { source: vm.id, name: name.trim(), linked, ip, prefix: suggest.data!.prefix, hostname, regen_machine_id: regen, login: login!.name },
          progress,
        )
        if (addHost) {
          await saveHost(null, {
            name: alias,
            hostname: ip,
            user: login!.user,
            identity_file: login!.identity_file,
            group: vmGroupName(vm),
            extra: [],
          })
          await vboxSetLink(result.id, alias)
          lines.push(`Added SSH host ${alias}`)
        }
        setPhase({ kind: 'done', lines: [...lines], alias: addHost ? alias : undefined })
      } catch (e) {
        setPhase({ kind: 'failed', lines: [...lines], error: errorText(e) })
      } finally {
        queryClient.invalidateQueries({ queryKey: ['vms'] })
        queryClient.invalidateQueries({ queryKey: ['hosts'] })
      }
    },
  })

  const busy = phase.kind === 'running'

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Clone {vm.name}</DialogTitle>
          <DialogDescription>
            The clone boots with its host-only network unplugged, gets the new address through a temporary NAT forward, then
            joins the network, so it never clashes with {vm.name}.
          </DialogDescription>
        </DialogHeader>

        {phase.kind === 'form' ? (
          <div className="grid gap-4">
            {!login && (
              <p className="text-destructive text-sm">
                Link {vm.name} to an SSH host first: its user and key are used to log in to the clone.
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Name">
                <Input autoFocus value={name} aria-invalid={nameTaken} onChange={(e) => onNameChange(e.target.value)} />
              </Field>
              <Field label="Clone type">
                <div className="flex h-9 items-center gap-4 text-sm">
                  <label className="flex items-center gap-1.5">
                    <input type="radio" className={checkbox} checked={linked} onChange={() => setLinked(true)} /> Linked
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" className={checkbox} checked={!linked} onChange={() => setLinked(false)} /> Full
                  </label>
                </div>
              </Field>
            </div>
            <p className="text-muted-foreground -mt-2 text-xs">
              {linked
                ? 'Linked: seconds, almost no disk; shares a new snapshot of the source, which must be kept.'
                : 'Full: copies the disks; independent of the source, takes longer.'}
            </p>

            <Field
              label="IP address"
              hint={
                suggest.isFetching
                  ? 'Scanning the host-only network…'
                  : suggest.error
                    ? errorText(suggest.error)
                    : suggest.data && (
                        <>
                          Network {suggest.data.network} · in use: {suggest.data.used.map(maskText).join(', ') || 'none'}
                        </>
                      )
              }
              error={taken ? `${maskText(ip)} is already in use` : undefined}
            >
              <div className="flex gap-2">
                <Input value={ip} className={cn('font-mono', maskInput)} aria-invalid={taken || (!!ip && !IPV4.test(ip))} onChange={(e) => setIp(e.target.value.trim())} />
                <Button
                  variant="outline"
                  title="Scan again and pick the first free address"
                  disabled={suggest.isFetching}
                  onClick={() => {
                    setIp('')
                    suggest.refetch()
                  }}
                >
                  <RefreshCw className={cn(suggest.isFetching && 'animate-spin')} />
                </Button>
              </div>
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Hostname" hint="Empty keeps the source's">
                <Input value={hostname} onChange={(e) => setHostname(e.target.value)} />
              </Field>
              <Field label="SSH host alias" error={aliasTaken ? 'Alias already used' : undefined}>
                <Input value={alias} disabled={!addHost} onChange={(e) => setAlias(e.target.value.trim())} />
              </Field>
            </div>

            <div className="grid gap-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" className={checkbox} checked={addHost} onChange={(e) => setAddHost(e.target.checked)} />
                Add to ~/.ssh/config{login ? ` (user and key of ${login.name}, VirtualBox group)` : ''}
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" className={checkbox} checked={regen} onChange={(e) => setRegen(e.target.checked)} />
                New /etc/machine-id
              </label>
            </div>
          </div>
        ) : (
          <div className="bg-muted/50 grid max-h-72 gap-1 overflow-y-auto rounded-md p-3 font-mono text-xs">
            {phase.lines.map((line, i) => (
              <div key={i} className="flex items-start gap-2">
                <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-500" /> {mask(line)}
              </div>
            ))}
            {phase.kind === 'running' && (
              <div className="text-muted-foreground flex items-center gap-2">
                <LoaderCircle className="size-3.5 animate-spin" /> Working…
              </div>
            )}
            {phase.kind === 'failed' && (
              <div className="text-destructive flex items-start gap-2 whitespace-pre-wrap">
                <CircleX className="mt-0.5 size-3.5 shrink-0" /> {mask(phase.error)}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {phase.kind === 'form' && (
            <>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={!valid} onClick={() => clone.mutate()}>
                Clone
              </Button>
            </>
          )}
          {phase.kind === 'done' && phase.alias && (
            <Button
              variant="outline"
              onClick={() => {
                open(phase.alias!)
                onClose()
              }}
            >
              <SquareTerminal /> Open console
            </Button>
          )}
          {(phase.kind === 'done' || phase.kind === 'failed') && <Button onClick={onClose}>Close</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
