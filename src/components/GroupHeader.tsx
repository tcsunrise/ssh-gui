import { useState } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Collapsed group names, remembered in localStorage under `key` */
export function useCollapsedGroups(key: string) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) ?? '[]'))
    } catch {
      return new Set()
    }
  })

  const toggleGroup = (name: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      try {
        localStorage.setItem(key, JSON.stringify([...next]))
      } catch {
        // storage unavailable; collapse state just won't persist
      }
      return next
    })

  return { isOpen: (name: string) => !collapsed.has(name), toggleGroup }
}

export default function GroupHeader({ name, count, open, onToggle }: { name: string; count: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="hover:text-foreground text-muted-foreground flex items-center gap-1.5 text-sm font-medium"
    >
      <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />
      <Folder className="size-4" />
      <span className="text-foreground">{name}</span>
      <span className="text-xs">({count})</span>
    </button>
  )
}
