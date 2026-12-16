import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { GroupInput, KeyPathInput } from '@/components/pickers'
import { toast } from 'sonner'
import { passwordGet, passwordSet, type HostEntry } from '@/api'
import { useIpMask } from '@/lib/privacy'
import { errorText } from '@/lib/utils'

interface Props {
  open: boolean
  host?: HostEntry
  saving: boolean
  onClose: () => void
  onSave: (entry: HostEntry) => void
  /** The host belongs to this VM: its group is set in VirtualBox, not here */
  vm?: { name: string; group?: string }
}

const empty: HostEntry = { name: '', extra: [] }

export default function HostDialog({ open, host, saving, onClose, onSave, vm }: Props) {
  const [form, setForm] = useState<HostEntry>(empty)
  /** The saved password as loaded, to tell whether it was edited */
  const [savedPassword, setSavedPassword] = useState('')
  const [password, setPassword] = useState('')
  const { maskInput, maskUserInput } = useIpMask()

  useEffect(() => {
    if (!open) return
    setForm(host ?? empty)
    setSavedPassword('')
    setPassword('')
    if (host)
      passwordGet(host.name)
        .then((p) => {
          setSavedPassword(p ?? '')
          setPassword(p ?? '')
        })
        .catch(() => {})
  }, [open, host])

  const set = <K extends keyof HostEntry>(key: K, value: HostEntry[K]) => setForm((f) => ({ ...f, [key]: value }))
  const trim = (v?: string) => v?.trim() || undefined
  const valid = form.name.trim() !== ''

  /** Store the password under the (possibly renamed) alias; the credential store is separate from ~/.ssh/config */
  const storePassword = async (name: string) => {
    const renamed = !!host && host.name !== name
    if (password !== savedPassword || renamed) await passwordSet(name, password || null)
    if (renamed && savedPassword) await passwordSet(host.name, null)
  }

  const submit = () => {
    const name = form.name.trim()
    storePassword(name).catch((e) => toast.error(`Password not saved: ${errorText(e)}`))
    onSave({
      name,
      hostname: trim(form.hostname),
      user: trim(form.user),
      port: form.port && form.port !== 22 ? form.port : undefined,
      identity_file: trim(form.identity_file),
      proxy_jump: trim(form.proxy_jump),
      group: vm ? vm.group : trim(form.group),
      extra: form.extra,
    })
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{host ? 'Edit Host' : 'Add Host'}</DialogTitle>
          <DialogDescription>Saved to ~/.ssh/config. The previous file is backed up as config.bak.</DialogDescription>
        </DialogHeader>

        <form
          id="host-form"
          className="grid grid-cols-3 gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) submit()
          }}
        >
          <Field label="Alias (Host)" htmlFor="name" required className="col-span-3">
            <Input id="name" autoFocus value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="my-server" />
          </Field>
          <Field label="Group" htmlFor="group" className="col-span-3">
            {vm ? (
              <Input id="group" value={vm.group ?? ''} placeholder="(no group)" disabled title={`Set by VirtualBox for VM ${vm.name}; change it on the VirtualBox page`} />
            ) : (
              <GroupInput id="group" value={form.group ?? ''} onChange={(v) => set('group', v)} />
            )}
          </Field>
          <Field label="Address (HostName)" htmlFor="hostname" className="col-span-2">
            <Input id="hostname" className={maskInput} value={form.hostname ?? ''} onChange={(e) => set('hostname', e.target.value)} placeholder="192.168.1.10" />
          </Field>
          <Field label="Port" htmlFor="port">
            <Input
              id="port"
              type="number"
              min={1}
              max={65535}
              value={form.port ?? ''}
              placeholder="22"
              onChange={(e) => set('port', e.target.value ? Number(e.target.value) : undefined)}
            />
          </Field>
          <Field label="User" htmlFor="user" className="col-span-3">
            <Input id="user" className={maskUserInput} value={form.user ?? ''} onChange={(e) => set('user', e.target.value)} placeholder="root" />
          </Field>
          <Field
            label="Password"
            htmlFor="password"
            hint="Optional. Kept in the system credential store, tried at login and offered at sudo prompts"
            className="col-span-3"
          >
            <Input id="password" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Not saved" />
          </Field>
          <Field label="Identity File" htmlFor="identity" hint="Pick an existing key or type a path" className="col-span-3">
            <KeyPathInput id="identity" value={form.identity_file ?? ''} onChange={(v) => set('identity_file', v)} />
          </Field>
          <Field label="Jump Host (ProxyJump)" htmlFor="jump" className="col-span-3">
            <Input id="jump" className={maskInput} value={form.proxy_jump ?? ''} onChange={(e) => set('proxy_jump', e.target.value)} placeholder="bastion" />
          </Field>
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="host-form" disabled={!valid || saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
