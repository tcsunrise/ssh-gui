import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Box } from 'lucide-react'
import { vboxList, vboxStatus, type HostEntry, type VmInfo } from '@/api'
import { cn } from '@/lib/utils'

export const VM_STATE_STYLE: Record<string, string> = {
  running: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  paused: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  saved: 'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  aborted: 'bg-destructive/15 text-destructive',
}

/** VBoxManage status and the VM list, refreshed every few seconds while mounted */
export function useVms() {
  const status = useQuery({ queryKey: ['vboxStatus'], queryFn: vboxStatus })
  const vms = useQuery({ queryKey: ['vms'], queryFn: vboxList, enabled: !!status.data?.available, refetchInterval: 5000 })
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
