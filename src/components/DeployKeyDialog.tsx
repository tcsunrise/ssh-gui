import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, CircleAlert, Equal, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/display'
import { deployKey, listKeys, type HostEntry } from '@/api'
import { cn, errorText } from '@/lib/utils'
import { useIpMask } from '@/lib/privacy'

interface Props {
  open: boolean
  hosts: HostEntry[]
  onClose: () => void
}

type Status = { state: 'running' } | { state: 'added' } | { state: 'exists' } | { state: 'error'; message: string }

const CONCURRENCY = 4
const UNGROUPED = 'Ungrouped'
const checkbox = 'accent-primary size-4 cursor-pointer'

/** Same rule the backend applies; wildcard patterns like `Host *` cannot be connected to */
const isConnectable = (name: string) => /^[A-Za-z0-9._@:-]+$/.test(name) && !name.startsWith('-')

async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await worker(item)
    }),
  )
}

function StatusIcon({ status }: { status?: Status }) {
  if (!status) return null
  switch (status.state) {
    case 'running':
      return <LoaderCircle className="text-muted-foreground size-4 animate-spin" />
    case 'added':
      return <Check className="size-4 text-green-600" />
    case 'exists':
      return <Equal className="text-muted-foreground size-4" />
    case 'error':
      return <CircleAlert className="text-destructive size-4" />
  }
}

export default function DeployKeyDialog({ open, hosts, onClose }: Props) {
  const { data: keys } = useQuery({ queryKey: ['keys'], queryFn: listKeys, enabled: open })
  const [keyPath, setKeyPath] = useState('')
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [statuses, setStatuses] = useState<Record<string, Status>>({})
  const [running, setRunning] = useState(false)
  const { mask, maskText, maskUser, maskUserInput } = useIpMask()

  const targets = useMemo(() => hosts.filter((h) => isConnectable(h.name)), [hosts])
  const groups = useMemo(() => {
    const map = new Map<string, HostEntry[]>()
    for (const h of targets) {
      const g = h.group?.trim() || UNGROUPED
      map.set(g, [...(map.get(g) ?? []), h])
    }
    return [...map.entries()].sort(([a], [b]) => (a === UNGROUPED ? 1 : b === UNGROUPED ? -1 : a.localeCompare(b)))
  }, [targets])

  useEffect(() => {
    if (!open) return
    setUser('')
    setPassword('')
    setSelected(new Set())
    setStatuses({})
  }, [open])

  useEffect(() => {
    if (open && !keyPath && keys?.length) setKeyPath(keys[0].path)
  }, [open, keys, keyPath])

  const toggle = (names: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      names.forEach((n) => (on ? next.add(n) : next.delete(n)))
      return next
    })

  const allNames = targets.map((h) => h.name)
  const allChecked = allNames.length > 0 && allNames.every((n) => selected.has(n))
  const done = Object.values(statuses).filter((s) => s.state !== 'running')
  const failed = Object.entries(statuses).filter(([, s]) => s.state === 'error').map(([n]) => n)
  const canRun = !running && !!keyPath && password !== '' && selected.size > 0

  const run = async (names: string[]) => {
    setRunning(true)
    setStatuses((s) => ({ ...s, ...Object.fromEntries(names.map((n) => [n, { state: 'running' } as Status])) }))
    await runPool(names, CONCURRENCY, async (name) => {
      let status: Status
      try {
        status = { state: await deployKey(name, keyPath, user.trim() || null, password) }
      } catch (e) {
        status = { state: 'error', message: errorText(e) }
      }
      setStatuses((s) => ({ ...s, [name]: status }))
    })
    setRunning(false)
  }

  const summary = () => {
    const count = (state: Status['state']) => done.filter((s) => s.state === state).length
    return `${count('added')} added · ${count('exists')} already present · ${count('error')} failed`
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !running && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Deploy Public Key</DialogTitle>
          <DialogDescription>
            Logs in with the password and appends the key to ~/.ssh/authorized_keys. The password is not stored.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Public Key" className="col-span-2">
            <Select value={keyPath} onValueChange={setKeyPath} disabled={running}>
              <SelectTrigger>
                <SelectValue placeholder="No keys found in ~/.ssh" />
              </SelectTrigger>
              <SelectContent>
                {keys?.map((k) => (
                  <SelectItem key={k.path} value={k.path}>
                    {k.name} <span className="text-muted-foreground text-xs">{k.key_type}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="User" htmlFor="deploy-user" hint="Leave empty to use each host's configured user">
            <Input id="deploy-user" className={maskUserInput} value={user} onChange={(e) => setUser(e.target.value)} disabled={running} placeholder="root" />
          </Field>
          <Field label="Password" htmlFor="deploy-pass" required>
            <Input
              id="deploy-pass"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={running}
            />
          </Field>
        </div>

        <div className="grid gap-2">
          <div className="flex items-center justify-between text-sm">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                className={checkbox}
                checked={allChecked}
                disabled={running}
                onChange={() => toggle(allNames, !allChecked)}
              />
              Hosts ({selected.size}/{targets.length})
            </label>
            {done.length > 0 && <span className="text-muted-foreground text-xs">{summary()}</span>}
          </div>
          <div className="max-h-64 overflow-y-auto rounded-md border">
            {groups.map(([group, members]) => {
              const names = members.map((h) => h.name)
              const groupChecked = names.every((n) => selected.has(n))
              return (
                <div key={group}>
                  {groups.length > 1 && (
                    <label className="bg-muted/50 text-muted-foreground flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs font-medium">
                      <input
                        type="checkbox"
                        className={checkbox}
                        checked={groupChecked}
                        disabled={running}
                        onChange={() => toggle(names, !groupChecked)}
                      />
                      {group}
                    </label>
                  )}
                  {members.map((h) => {
                    const status = statuses[h.name]
                    return (
                      <label
                        key={h.name}
                        className={cn('hover:bg-muted/40 flex cursor-pointer items-center gap-3 px-3 py-2 text-sm', groups.length > 1 && 'pl-8')}
                      >
                        <input
                          type="checkbox"
                          className={checkbox}
                          checked={selected.has(h.name)}
                          disabled={running}
                          onChange={(e) => toggle([h.name], e.target.checked)}
                        />
                        <span className="w-40 truncate font-medium">{h.name}</span>
                        <span className="text-muted-foreground w-36 truncate font-mono text-xs">
                          {(user.trim() || h.user) && <>{maskUser(user.trim() || h.user!)}@</>}
                          {mask(h.hostname ?? h.name)}
                        </span>
                        <span
                          className={cn('min-w-0 flex-1 truncate text-xs', status?.state === 'error' ? 'text-destructive' : 'text-muted-foreground')}
                          title={status?.state === 'error' ? maskText(status.message) : undefined}
                        >
                          {status?.state === 'error' ? mask(status.message) : status?.state === 'exists' ? 'already present' : status?.state === 'added' ? 'added' : ''}
                        </span>
                        <StatusIcon status={status} />
                      </label>
                    )
                  })}
                </div>
              )
            })}
            {targets.length === 0 && <p className="text-muted-foreground p-4 text-center text-sm">No hosts configured yet</p>}
          </div>
        </div>

        <DialogFooter>
          {failed.length > 0 && !running && (
            <Button variant="outline" onClick={() => run(failed)} disabled={!password}>
              Retry {failed.length} failed
            </Button>
          )}
          <Button variant="outline" onClick={onClose} disabled={running}>
            Close
          </Button>
          <Button onClick={() => run([...selected])} disabled={!canRun}>
            {running ? 'Deploying…' : `Deploy to ${selected.size} host${selected.size === 1 ? '' : 's'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
