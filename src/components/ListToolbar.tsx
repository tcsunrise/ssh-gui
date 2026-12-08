import type { ReactNode } from 'react'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/form'
import ViewToggle, { type ViewMode } from '@/components/ViewToggle'

interface Props {
  query: string
  onQueryChange: (q: string) => void
  placeholder: string
  view: ViewMode
  onViewChange: (v: ViewMode) => void
  /** Extra controls placed between the search box and the view toggle */
  children?: ReactNode
}

export default function ListToolbar({ query, onQueryChange, placeholder, view, onViewChange, children }: Props) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <div className="relative w-80">
        <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input className="pl-9" placeholder={placeholder} value={query} onChange={(e) => onQueryChange(e.target.value)} />
      </div>
      {children}
      <div className="ml-auto">
        <ViewToggle value={view} onChange={onViewChange} />
      </div>
    </div>
  )
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground rounded-xl border border-dashed py-12 text-center text-sm">{children}</div>
}

export const cardGrid = 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3'
