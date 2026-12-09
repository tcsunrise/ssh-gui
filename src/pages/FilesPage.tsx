import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FolderOpen, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import PageHeader from '@/components/PageHeader'
import { readSshFile, revealSshFile, type SshFileName } from '@/api'
import { cn, errorText } from '@/lib/utils'
import { useIpMask } from '@/lib/privacy'

const FILES: SshFileName[] = ['config', 'known_hosts']

export default function FilesPage() {
  const [file, setFile] = useState<SshFileName>('config')
  const { mask } = useIpMask()
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['sshFile', file],
    queryFn: () => readSshFile(file),
  })

  const reveal = () => revealSshFile(file).catch((e) => toast.error(errorText(e)))
  const lines = data?.content.replace(/\n$/, '').split('\n') ?? []

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Local Files">
        <Button variant="outline" onClick={() => refetch()}>
          <RefreshCw /> Refresh
        </Button>
        <Button variant="outline" onClick={reveal}>
          <FolderOpen /> Open Folder
        </Button>
      </PageHeader>

      <div className="mb-3 flex items-center gap-3">
        <div className="bg-muted inline-flex rounded-md p-0.5" role="tablist">
          {FILES.map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={file === f}
              onClick={() => setFile(f)}
              className={cn(
                'rounded-sm px-3 py-1 font-mono text-sm transition-colors',
                file === f ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {f}
            </button>
          ))}
        </div>
        {data && (
          <span className="text-muted-foreground truncate text-xs">
            {data.path} · read-only{data.exists && ` · ${lines.length} lines`}
          </span>
        )}
      </div>

      <div className="bg-card min-h-0 flex-1 overflow-auto rounded-xl border">
        {isLoading ? (
          <p className="text-muted-foreground p-4 text-sm">Loading…</p>
        ) : error ? (
          <p className="text-destructive p-4 text-sm">{errorText(error)}</p>
        ) : !data?.exists ? (
          <p className="text-muted-foreground p-4 text-sm">This file does not exist yet.</p>
        ) : (
          <pre className="py-3 font-mono text-xs leading-5">
            {lines.map((line, i) => (
              <div key={i} className="hover:bg-muted/50 flex">
                <span className="text-muted-foreground w-12 shrink-0 pr-4 text-right select-none">{i + 1}</span>
                <span className="pr-4 whitespace-pre">{mask(line) || ' '}</span>
              </div>
            ))}
          </pre>
        )}
      </div>
    </div>
  )
}
