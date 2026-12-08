import { useQuery } from '@tanstack/react-query'
import SuggestInput from '@/components/SuggestInput'
import { listHosts, listKeys } from '@/api'

interface PickerProps {
  id?: string
  value: string
  onChange: (value: string) => void
}

/** Identity file path, with the keys found in ~/.ssh as suggestions */
export function KeyPathInput(props: PickerProps) {
  const { data: keys } = useQuery({ queryKey: ['keys'], queryFn: listKeys })
  const suggestions = (keys ?? []).map((k) => ({
    value: k.path,
    label: (
      <>
        {k.name} <span className="text-muted-foreground text-xs">{k.key_type}</span>
      </>
    ),
    description: k.path,
  }))
  return <SuggestInput {...props} placeholder="~/.ssh/id_ed25519" suggestions={suggestions} pickTitle="Choose a key" />
}

/** Group name, with the groups already in use as suggestions */
export function GroupInput(props: PickerProps) {
  const { data: hosts } = useQuery({ queryKey: ['hosts'], queryFn: listHosts })
  const groups = [...new Set((hosts ?? []).flatMap((h) => (h.group ? [h.group] : [])))].sort()
  const suggestions = groups.map((g) => ({ value: g, label: g }))
  return <SuggestInput {...props} placeholder="Optional, e.g. production" suggestions={suggestions} pickTitle="Choose a group" />
}
