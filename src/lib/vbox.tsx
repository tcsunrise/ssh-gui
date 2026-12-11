import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Box } from 'lucide-react'
import { saveHost, vboxList, vboxStatus, type HostEntry, type VmInfo } from '@/api'
import { cn } from '@/lib/utils'

export const VM_STATE_STYLE: Record<string, string> = {
  running: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  paused: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  saved: 'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  aborted: 'bg-destructive/15 text-destructive',
}

/** The last complete details of each VM, by id */
const lastKnown = new Map<string, VmInfo>()

/**
 * The VM list. A VM that is starting or being cloned is locked and comes back as a bare
 * "busy" entry; it keeps its last known details (group, OS, IPs) so it stays in place.
 */
async function listVms() {
  return (await vboxList()).map((vm) => {
    if (vm.state !== 'busy') {
      lastKnown.set(vm.id, vm)
      return vm
    }
    const known = lastKnown.get(vm.id)
    return known ? { ...known, state: 'busy', link: vm.link } : vm
  })
}

/** VBoxManage status and the VM list, refreshed every few seconds while mounted */
export function useVms() {
  const status = useQuery({ queryKey: ['vboxStatus'], queryFn: vboxStatus })
  const vms = useQuery({ queryKey: ['vms'], queryFn: listVms, enabled: !!status.data?.available, refetchInterval: 5000 })
  return { status, vms }
}

/** The SSH host for a VM: the user's link, else a host whose address is one of the VM's IPs */
export function hostFor(vm: VmInfo, hosts?: HostEntry[]): { alias: string; auto: boolean } | null {
  // A link to a host that has since been deleted no longer counts
  if (vm.link && (!hosts || hosts.some((h) => h.name === vm.link))) return { alias: vm.link, auto: false }
  const match = hosts?.find((h) => vm.ips.some((ip) => ip.address === h.hostname))
  return match ? { alias: match.name, auto: true } : null
}

/** The VM behind an SSH host, if any */
export function vmForHost(host: HostEntry, hosts?: HostEntry[], vms?: VmInfo[]) {
  return vms?.find((vm) => hostFor(vm, hosts)?.alias === host.name)
}

/** Marks a host as a VirtualBox VM, coloured by the VM's state; opens the VirtualBox page */
export function VmBadge({ vm, className }: { vm: VmInfo; className?: string }) {
  return (
    <Link
      to="/virtualbox"
      title={`VirtualBox VM ${vm.name} (${vm.state})`}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 align-middle text-xs font-medium [&_svg]:size-3',
        VM_STATE_STYLE[vm.state] ?? 'bg-secondary text-secondary-foreground',
        className,
      )}
    >
      <Box /> VB
    </Link>
  )
}

/** An SSH alias for a VM: its name lowercased, other characters as `-`, unique among `taken` */
export function vmAlias(vm: VmInfo, taken: Iterable<string> = []) {
  const base = vm.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'vm'
  const used = new Set(taken)
  let alias = base
  for (let n = 2; used.has(alias); n++) alias = `${base}-${n}`
  return alias
}

/** VMs with an address but no SSH host yet: what "Sync VirtualBox" offers to add */
export function unsyncedVms(vms?: VmInfo[], hosts?: HostEntry[]) {
  return (vms ?? []).filter((vm) => vm.ips.length > 0 && !hostFor(vm, hosts))
}

/** The ssh config group for a VM's hosts: its VirtualBox group without the leading `/` */
export const vmGroupName = (vm: VmInfo) => (vm.group && vm.group !== '/' ? vm.group.replace(/^\/+/, '') : undefined)

/**
 * VirtualBox owns the group of every host that belongs to a VM: rewrite the host's
 * `# group:` in ~/.ssh/config whenever it differs from the VM's VirtualBox group.
 */
export function useVmGroupSync(hosts?: HostEntry[], vms?: VmInfo[]) {
  const queryClient = useQueryClient()
  const saving = useRef(false)
  useEffect(() => {
    if (!hosts || !vms || saving.current) return
    const changes = new Map<string, HostEntry>()
    for (const vm of vms) {
      if (vm.state === 'busy') continue
      const host = hosts.find((h) => h.name === hostFor(vm, hosts)?.alias)
      const group = vmGroupName(vm)
      if (host && (host.group?.trim() || undefined) !== group) changes.set(host.name, { ...host, group })
    }
    if (!changes.size) return
    saving.current = true
    Promise.allSettled([...changes.values()].map((h) => saveHost(h.name, h))).finally(() => {
      saving.current = false
      queryClient.invalidateQueries({ queryKey: ['hosts'] })
    })
  }, [hosts, vms, queryClient])
}
