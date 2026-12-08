import type { ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/form'

export interface Suggestion {
  value: string
  label: ReactNode
  description?: ReactNode
}

interface Props {
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  suggestions: Suggestion[]
  pickTitle: string
}

/** Free-text input with an unfiltered dropdown of suggestions */
export default function SuggestInput({ id, value, onChange, placeholder, suggestions, pickTitle }: Props) {
  return (
    <div className="flex gap-2">
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <Button type="button" variant="outline" size="icon" title={pickTitle} disabled={!suggestions.length}>
            <ChevronDown />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={4}
            className="bg-popover text-popover-foreground z-50 max-h-64 min-w-56 overflow-y-auto rounded-md border p-1 shadow-md"
          >
            {suggestions.map((s) => (
              <DropdownMenu.Item
                key={s.value}
                onSelect={() => onChange(s.value)}
                className="focus:bg-accent flex cursor-default flex-col items-start rounded-sm px-2 py-1.5 text-sm outline-none select-none"
              >
                <span className="font-medium">{s.label}</span>
                {s.description && <span className="text-muted-foreground text-xs">{s.description}</span>}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}
