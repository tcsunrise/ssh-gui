import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { GroupInput, KeyPathInput } from '@/components/pickers'
import type { HostEntry } from '@/api'
import { useIpMask } from '@/lib/privacy'
import { cn } from '@/lib/utils'

interface Props {
  open: boolean
  importing: boolean
  onClose: () => void
  onImport: (entries: HostEntry[]) => void
}

interface Shared {
  ips: string
  alias: string
  user: string
  port: string
  identity: string
  jump: string
  group: string
}

const initial: Shared = { ips: '', alias: '{ip}', user: '', port: '', identity: '', jump: '', group: '' }

/** Split on whitespace, commas or semicolons and drop duplicates */
const parseIps = (text: string) => [...new Set(text.split(/[\s,;]+/).filter(Boolean))]

/** `{ip}` is the full address, `{last}` its last segment, `{n}` the 1-based index */
const aliasFor = (template: string, ip: string, index: number) =>
  template
    .replaceAll('{ip}', ip)
    .replaceAll('{last}', ip.split(/[.:]/).pop() ?? ip)
    .replaceAll('{n}', String(index + 1))

export default function ImportDialog({ open, importing, onClose, onImport }: Props) {
  const [form, setForm] = useState<Shared>(initial)
  const { mask, maskInput, maskUserInput } = useIpMask()

  useEffect(() => {
    if (open) setForm(initial)
  }, [open])

  const set = (key: keyof Shared, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const ips = useMemo(() => parseIps(form.ips), [form.ips])
  const aliases = ips.map((ip, i) => aliasFor(form.alias.trim(), ip, i))
  const port = Number(form.port)

  const error = !form.alias.trim()
    ? 'Alias template is required'
    : /\s/.test(form.alias)
      ? 'Alias template must not contain spaces'
      : new Set(aliases).size !== aliases.length
        ? 'Template produces duplicate aliases; include {ip}, {last} or {n}'
        : form.port && !(Number.isInteger(port) && port >= 1 && port <= 65535)
          ? 'Port must be between 1 and 65535'
          : undefined

  const submit = () =>
    onImport(
      ips.map((ip, i) => ({
        name: aliases[i],
        hostname: ip,
        user: form.user.trim() || undefined,
        port: form.port && port !== 22 ? port : undefined,
        identity_file: form.identity.trim() || undefined,
        proxy_jump: form.jump.trim() || undefined,
        group: form.group.trim() || undefined,
        extra: [],
      })),
    )

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import Hosts</DialogTitle>
          <DialogDescription>
            One host per address, all sharing the settings below. Existing aliases are skipped.
          </DialogDescription>
        </DialogHeader>

        <form
          id="import-form"
          className="grid grid-cols-2 gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (ips.length && !error) submit()
          }}
        >
          <Field
            label="Addresses"
            htmlFor="ips"
            required
            hint={`${ips.length} address${ips.length === 1 ? '' : 'es'} — separate with new lines, spaces or commas`}
            className="row-span-3"
          >
            <textarea
              id="ips"
              autoFocus
              value={form.ips}
              onChange={(e) => set('ips', e.target.value)}
              placeholder={'10.0.0.11\n10.0.0.12\n10.0.0.13'}
              spellCheck={false}
              className={cn(
                'border-input dark:bg-input/30 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 h-52 w-full resize-none rounded-md border bg-transparent px-3 py-2 font-mono text-sm shadow-xs outline-none focus-visible:ring-[3px]',
                maskInput,
              )}
            />
          </Field>
          <Field label="Alias Template" htmlFor="alias" required hint="Use {ip}, {last} or {n}, e.g. web-{last}" error={error}>
            <Input id="alias" value={form.alias} onChange={(e) => set('alias', e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="User" htmlFor="imp-user">
              <Input id="imp-user" className={maskUserInput} value={form.user} onChange={(e) => set('user', e.target.value)} placeholder="root" />
            </Field>
            <Field label="Port" htmlFor="imp-port">
              <Input id="imp-port" type="number" value={form.port} onChange={(e) => set('port', e.target.value)} placeholder="22" />
            </Field>
          </div>
          <Field label="Jump Host (ProxyJump)" htmlFor="imp-jump">
            <Input id="imp-jump" className={maskInput} value={form.jump} onChange={(e) => set('jump', e.target.value)} placeholder="Optional" />
          </Field>
          <Field label="Group" htmlFor="imp-group" className="col-span-2">
            <GroupInput id="imp-group" value={form.group} onChange={(v) => set('group', v)} />
          </Field>
          <Field label="Identity File" htmlFor="imp-identity" className="col-span-2">
            <KeyPathInput id="imp-identity" value={form.identity} onChange={(v) => set('identity', v)} />
          </Field>
        </form>

        {ips.length > 0 && !error && (
          <div className="bg-muted/50 max-h-28 overflow-y-auto rounded-md px-3 py-2 font-mono text-xs">
            {ips.map((ip, i) => (
              <div key={ip}>
                {aliases[i]} <span className="text-muted-foreground">→ {mask(ip)}</span>
              </div>
            ))}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="import-form" disabled={!ips.length || !!error || importing}>
            {importing ? 'Importing…' : `Import ${ips.length || ''}`.trim()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
