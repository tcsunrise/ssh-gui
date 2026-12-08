import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/display'

export interface KeyForm {
  keyType: string
  name: string
  comment: string
  passphrase: string
}

interface Props {
  open: boolean
  generating: boolean
  onClose: () => void
  onGenerate: (form: KeyForm) => void
}

const KEY_TYPES = ['ed25519', 'rsa', 'ecdsa']
const initial: KeyForm = { keyType: 'ed25519', name: '', comment: '', passphrase: '' }

export default function KeyDialog({ open, generating, onClose, onGenerate }: Props) {
  const [form, setForm] = useState<KeyForm>(initial)

  useEffect(() => {
    if (open) setForm(initial)
  }, [open])

  const set = (key: keyof KeyForm, value: string) => setForm((f) => ({ ...f, [key]: value }))
  const valid = /^[\w.-]+$/.test(form.name)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Generate Key</DialogTitle>
        </DialogHeader>

        <form
          id="key-form"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) onGenerate(form)
          }}
        >
          <Field label="Type">
            <Select value={form.keyType} onValueChange={(v) => set('keyType', v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KEY_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>{t}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field
            label="File Name"
            htmlFor="key-name"
            required
            hint="Saved in ~/.ssh/"
            error={form.name && !valid ? 'Only letters, digits, dots, underscores and hyphens' : undefined}
          >
            <Input id="key-name" autoFocus value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="id_ed25519_work" />
          </Field>
          <Field label="Comment" htmlFor="key-comment">
            <Input id="key-comment" value={form.comment} onChange={(e) => set('comment', e.target.value)} placeholder="user@host" />
          </Field>
          <Field label="Passphrase" htmlFor="key-pass" hint="Optional">
            <Input id="key-pass" type="password" value={form.passphrase} onChange={(e) => set('passphrase', e.target.value)} />
          </Field>
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="key-form" disabled={!valid || generating}>
            {generating ? 'Generating…' : 'Generate'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
