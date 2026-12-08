import { useEffect, useState } from 'react'
import { LayoutGrid, List } from 'lucide-react'
import { cn } from '@/lib/utils'

export type ViewMode = 'table' | 'cards'

/** View mode remembered per page in localStorage */
export function useViewMode(page: string, fallback: ViewMode = 'table') {
  const key = `view:${page}`
  const [mode, setMode] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem(key)
      return saved === 'table' || saved === 'cards' ? saved : fallback
    } catch {
      return fallback
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(key, mode)
    } catch {
      // storage unavailable; the choice just won't persist
    }
  }, [key, mode])

  return [mode, setMode] as const
}

const OPTIONS = [
  { value: 'table', label: 'Table view', icon: List },
  { value: 'cards', label: 'Card view', icon: LayoutGrid },
] as const

export default function ViewToggle({ value, onChange }: { value: ViewMode; onChange: (v: ViewMode) => void }) {
  return (
    <div className="bg-muted inline-flex rounded-md p-0.5" role="radiogroup" aria-label="View">
      {OPTIONS.map(({ value: v, label, icon: Icon }) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          title={label}
          onClick={() => onChange(v)}
          className={cn(
            'rounded-sm p-1.5 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            value === v ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  )
}
