import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { DropdownMenu } from 'radix-ui'
import { toast } from 'sonner'
import {
  Camera,
  ChevronDown,
  History,
  Info,
  Link2,
  MoreHorizontal,
  Pause,
  Plus,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SquareTerminal,
  Unlink,
  Zap,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/display'
import { Input } from '@/components/ui/form'
import PageHeader from '@/components/PageHeader'
import ConfirmDialog from '@/components/ConfirmDialog'
import HostDialog from '@/components/HostDialog'
import VmDetailsDialog, { type VmTab } from '@/components/VmDetailsDialog'
import { SyncVmsButton } from '@/components/SyncVmsDialog'
import { EmptyState } from '@/components/ListToolbar'
import { listHosts, saveHost, vboxFindIp, vboxPower, vboxSetLink, waitTcp, type HostEntry, type VmAction, type VmInfo } from '@/api'
import { hostFor, useVms, vmAlias, VM_STATE_STYLE } from '@/lib/vbox'
import { useIpMask } from '@/lib/privacy'
import { useTerminals } from '@/lib/terminals'
import { cn, errorText } from '@/lib/utils'

const MENU_ITEM = 'focus:bg-accent flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none [&_svg]:size-4'
const MENU = 'bg-popover text-popover-foreground z-50 min-w-48 rounded-md border p-1 shadow-md'

/** Seconds to wait for a freshly started VM to accept SSH */
const BOOT_WAIT_SECS = 120

const IP_SOURCE: Record<VmInfo['ips'][number]['source'], string> = {
  guest: 'Reported by Guest Additions',
  arp: "Found in the host's ARP table by the VM's MAC address",
  description: 'Written in the VM description',
}

/** Actions that ask first; the destructive ones lose unsaved guest state */
const CONFIRM: Partial<Record<VmAction, { title: string; message: (vm: VmInfo) => string; label: string; destructive: boolean }>> = {
  acpi_shutdown: { title: 'Shut down', label: 'Shut down', destructive: false, message: (vm) => `Ask ${vm.name} to shut down (ACPI power button)?` },
  savestate: { title: 'Save state', label: 'Save state', destructive: false, message: (vm) => `Save the state of ${vm.name} and stop it?` },
  reset: { title: 'Reset', label: 'Reset', destructive: true, message: (vm) => `Hard-reset ${vm.name}? Unsaved data in the guest is lost.` },
  poweroff: { title: 'Power off', label: 'Power off', destructive: true, message: (vm) => `Cut the power of ${vm.name}? Unsaved data in the guest is lost.` },
}

const LABEL: Record<VmAction, string> = {
  start_headless: 'Start',
  start_gui: 'Start with window',
  acpi_shutdown: 'Shut down',
  savestate: 'Save state',
  pause: 'Pause',
  resume: 'Resume',
  reset: 'Reset',
  poweroff: 'Power off',
}

const formatTime = (iso: string) => {
  const d = new Date(iso.replace(/\.\d+$/, '') + 'Z')
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString()
}

/** A new SSH host for the VM: alias from its name, address from its first IP, group from its VirtualBox group */
function hostFromVm(vm: VmInfo, hosts?: HostEntry[]): HostEntry {
  const group = vm.group.replace(/^\/+/, '').trim()
  return { name: vmAlias(vm, hosts?.map((h) => h.name)), hostname: vm.ips[0]?.address, group: group || undefined, extra: [] }
}

function MenuItem({ icon, onSelect, children, className }: { icon: ReactNode; onSelect: () => void; children: ReactNode; className?: string }) {
  return (
    <DropdownMenu.Item className={cn(MENU_ITEM, className)} onSelect={onSelect}>
      {icon} {children}
    </DropdownMenu.Item>
  )
}

/** Shows the linked host; the menu links another one or goes back to automatic matching */
function HostCell(props: { vm: VmInfo; hosts?: HostEntry[]; onLink: (alias: string | null) => void; onAddHost: () => void }) {
  const { vm, hosts, onLink, onAddHost } = props
  const { mask } = useIpMask()
  const host = hostFor(vm, hosts)
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button className="hover:bg-accent flex items-center gap-1.5 rounded px-1.5 py-0.5 text-sm transition-colors">
          {host ? (
            <>
              <span className="font-medium">{host.alias}</span>
              {host.auto && <Badge className="px-1 py-0 text-[10px]">auto</Badge>}
            </>
          ) : (
            <span className="text-muted-foreground">Link host…</span>
          )}
          <ChevronDown className="text-muted-foreground size-3.5" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} className={cn(MENU, 'max-h-72 overflow-y-auto')}>
          {hosts?.length ? (
            hosts.map((h) => (
              <MenuItem key={h.name} icon={<Link2 />} onSelect={() => onLink(h.name)}>
                {h.name}
                {vm.link === h.name && <span className="text-muted-foreground ml-auto text-xs">linked</span>}
              </MenuItem>
            ))
          ) : (
            <div className="text-muted-foreground px-2 py-1.5 text-sm">No hosts configured</div>
          )}
          {vm.ips.length > 0 && (
            <>
              <DropdownMenu.Separator className="bg-border my-1 h-px" />
              <MenuItem icon={<Plus />} onSelect={onAddHost}>
                Add SSH host for {mask(vm.ips[0].address)}…
              </MenuItem>
            </>
          )}
          {vm.link && (
            <>
              <DropdownMenu.Separator className="bg-border my-1 h-px" />
              <MenuItem icon={<Unlink />} onSelect={() => onLink(null)}>
                Unlink (match by IP)
              </MenuItem>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function PowerMenu({ vm, onAction, onOpen }: { vm: VmInfo; onAction: (action: VmAction) => void; onOpen: (tab: VmTab) => void }) {
  const running = vm.state === 'running'
  const paused = vm.state === 'paused'
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon-sm" title="More actions">
          <MoreHorizontal />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className={MENU}>
          <MenuItem icon={<Info />} onSelect={() => onOpen('overview')}>
            Details…
          </MenuItem>
          <MenuItem icon={<History />} onSelect={() => onOpen('snapshots')}>
            Snapshots…
          </MenuItem>
          {running && (
            <MenuItem icon={<Camera />} onSelect={() => onOpen('screen')}>
              Screen…
            </MenuItem>
          )}
          <DropdownMenu.Separator className="bg-border my-1 h-px" />
          {!running && !paused ? (
            <>
              <MenuItem icon={<Play />} onSelect={() => onAction('start_headless')}>
                Start (headless)
              </MenuItem>
              <MenuItem icon={<Play />} onSelect={() => onAction('start_gui')}>
                Start with window
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem icon={<Power />} onSelect={() => onAction('acpi_shutdown')}>
                Shut down
              </MenuItem>
              <MenuItem icon={<Save />} onSelect={() => onAction('savestate')}>
                Save state
              </MenuItem>
              {running ? (
                <MenuItem icon={<Pause />} onSelect={() => onAction('pause')}>
                  Pause
                </MenuItem>
              ) : (
                <MenuItem icon={<Play />} onSelect={() => onAction('resume')}>
                  Resume
                </MenuItem>
              )}
              <DropdownMenu.Separator className="bg-border my-1 h-px" />
              <MenuItem icon={<RotateCcw />} onSelect={() => onAction('reset')} className="text-destructive">
                Reset
              </MenuItem>
              <MenuItem icon={<Zap />} onSelect={() => onAction('poweroff')} className="text-destructive">
                Power off
              </MenuItem>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export default function VirtualBoxPage() {
  const queryClient = useQueryClient()
  const { open } = useTerminals()
  const { mask } = useIpMask()
  const [query, setQuery] = useState('')
  const [confirming, setConfirming] = useState<{ vm: VmInfo; action: VmAction } | null>(null)
  const [details, setDetails] = useState<{ id: string; tab: VmTab } | null>(null)
  const [addingHost, setAddingHost] = useState<VmInfo | null>(null)

  const {
    status: { data: status },
    vms: { data: vms, isLoading, error, refetch, isFetching },
  } = useVms()
  const { data: hosts } = useQuery({ queryKey: ['hosts'], queryFn: listHosts })
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['vms'] })

  const power = useMutation({
    mutationFn: ({ vm, action }: { vm: VmInfo; action: VmAction }) => vboxPower(vm.id, action),
    onSuccess: (_, { vm, action }) => toast.success(`${LABEL[action]}: ${vm.name}`),
    onError: (e, { vm, action }) => toast.error(`${LABEL[action]} ${vm.name} failed: ${errorText(e)}`),
    onSettled: refresh,
  })

  const link = useMutation({
    mutationFn: ({ vm, alias }: { vm: VmInfo; alias: string | null }) => vboxSetLink(vm.id, alias),
    onError: (e) => toast.error(errorText(e)),
    onSettled: refresh,
  })

  const addHost = useMutation({
    mutationFn: async ({ vm, entry }: { vm: VmInfo; entry: HostEntry }) => {
      await saveHost(null, entry)
      await vboxSetLink(vm.id, entry.name)
    },
    onSuccess: (_, { vm, entry }) => {
      setAddingHost(null)
      toast.success(`Added ${entry.name} and linked it to ${vm.name}`)
      queryClient.invalidateQueries({ queryKey: ['hosts'] })
      refresh()
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const findIp = useMutation({
    mutationFn: (vm: VmInfo) => vboxFindIp(vm.id),
    onSuccess: (ips, vm) => toast.success(`${vm.name}: ${ips.map(mask).join(', ')}`),
    onError: (e, vm) => toast.error(`${vm.name}: ${errorText(e)}`),
    onSettled: refresh,
  })

  const act = (vm: VmInfo, action: VmAction) => (CONFIRM[action] ? setConfirming({ vm, action }) : power.mutate({ vm, action }))

  /** Open a console on the linked host, starting the VM first if needed */
  const connect = async (vm: VmInfo, alias: string) => {
    if (vm.state === 'running') return open(alias)
    const id = toast.loading(`Starting ${vm.name}…`)
    try {
      await vboxPower(vm.id, vm.state === 'paused' ? 'resume' : 'start_headless')
      refresh()
      toast.loading(`Waiting for ${alias} to accept SSH…`, { id })
      await waitTcp(alias, BOOT_WAIT_SECS)
      toast.success(`${vm.name} is up`, { id })
      open(alias)
    } catch (e) {
      toast.error(errorText(e), { id })
    }
  }

  const q = query.trim().toLowerCase()
  const filtered = (vms ?? []).filter(
    (vm) => !q || [vm.name, vm.group, vm.os, vm.link, ...vm.ips.map((i) => i.address)].some((v) => v?.toLowerCase().includes(q)),
  )

  return (
    <div>
      <PageHeader title="VirtualBox">
        <SyncVmsButton />
        <Button variant="outline" onClick={() => refetch()} disabled={!status?.available || isFetching}>
          <RefreshCw className={cn(isFetching && 'animate-spin')} /> Refresh
        </Button>
      </PageHeader>

      {status && !status.available ? (
        <EmptyState>
          VBoxManage was not found at <code className="font-mono">{status.path}</code>.
          <br />
          Install VirtualBox, or set its path in Settings → VirtualBox.
          {status.error && <div className="text-destructive mt-2 text-xs">{status.error}</div>}
        </EmptyState>
      ) : (
        <>
          <div className="mb-4 flex items-center gap-3">
            <div className="relative w-80">
              <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
              <Input className="pl-9" placeholder="Search name, group, OS, IP or host" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            {status?.version && <span className="text-muted-foreground ml-auto text-xs">VirtualBox {status.version}</span>}
          </div>

          {error && <p className="text-destructive mb-4 text-sm">{errorText(error)}</p>}

          {!isLoading && !filtered.length ? (
            <EmptyState>{q ? 'No matching virtual machines' : 'No virtual machines'}</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>OS</TableHead>
                  <TableHead>IP</TableHead>
                  <TableHead>SSH host</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((vm) => {
                  const host = hostFor(vm, hosts)
                  const stopped = vm.state !== 'running' && vm.state !== 'paused'
                  return (
                    <TableRow key={vm.id}>
                      <TableCell>
                        <button
                          className="font-medium hover:underline"
                          title="Details, snapshots and screen"
                          onClick={() => setDetails({ id: vm.id, tab: 'overview' })}
                        >
                          {vm.name}
                        </button>
                        {vm.group && vm.group !== '/' && <div className="text-muted-foreground text-xs">{vm.group}</div>}
                      </TableCell>
                      <TableCell>
                        <Badge className={VM_STATE_STYLE[vm.state]}>{vm.state}</Badge>
                        <div className="text-muted-foreground mt-0.5 text-xs">{formatTime(vm.state_since)}</div>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        <div>{vm.os}</div>
                        <div className="text-xs tabular-nums">
                          {vm.cpus} CPU · {vm.memory_mb >= 1024 ? `${vm.memory_mb / 1024} GB` : `${vm.memory_mb} MB`}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {vm.ips.map((ip) => (
                          <div key={ip.address} title={IP_SOURCE[ip.source]} className="flex items-center gap-1.5">
                            {mask(ip.address)}
                            <span className="text-muted-foreground font-sans text-[10px]">{ip.source}</span>
                          </div>
                        ))}
                        {vm.state === 'running' && !vm.ips.some((ip) => ip.source !== 'description') && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="-ml-2 font-sans"
                            disabled={findIp.isPending}
                            title="Scan the VM's host-only network and look its MAC up in the ARP table"
                            onClick={() => findIp.mutate(vm)}
                          >
                            <Search className={cn(findIp.isPending && findIp.variables?.id === vm.id && 'animate-pulse')} /> Find IP
                          </Button>
                        )}
                      </TableCell>
                      <TableCell>
                        <HostCell vm={vm} hosts={hosts} onLink={(alias) => link.mutate({ vm, alias })} onAddHost={() => setAddingHost(vm)} />
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1">
                          {host && (
                            <Button
                              variant="outline"
                              size="sm"
                              title={stopped ? `Start ${vm.name} and open a console on ${host.alias}` : `Open a console on ${host.alias}`}
                              onClick={() => connect(vm, host.alias)}
                            >
                              <SquareTerminal /> Connect
                            </Button>
                          )}
                          {stopped && !host && (
                            <Button variant="outline" size="sm" onClick={() => act(vm, 'start_headless')}>
                              <Play /> Start
                            </Button>
                          )}
                          <PowerMenu vm={vm} onAction={(action) => act(vm, action)} onOpen={(tab) => setDetails({ id: vm.id, tab })} />
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </>
      )}

      <VmDetailsDialog
        vm={(details && vms?.find((v) => v.id === details.id)) || null}
        tab={details?.tab ?? 'overview'}
        onTabChange={(tab) => setDetails((d) => d && { ...d, tab })}
        onClose={() => setDetails(null)}
      />
      <HostDialog
        open={!!addingHost}
        host={addingHost ? hostFromVm(addingHost, hosts) : undefined}
        saving={addHost.isPending}
        onClose={() => setAddingHost(null)}
        onSave={(entry) => addHost.mutate({ vm: addingHost!, entry })}
      />
      <ConfirmDialog
        open={!!confirming}
        title={confirming ? CONFIRM[confirming.action]!.title : ''}
        message={confirming ? CONFIRM[confirming.action]!.message(confirming.vm) : ''}
        confirmLabel={confirming ? CONFIRM[confirming.action]!.label : undefined}
        destructive={confirming ? CONFIRM[confirming.action]!.destructive : true}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          power.mutate(confirming!)
          setConfirming(null)
        }}
      />
    </div>
  )
}
