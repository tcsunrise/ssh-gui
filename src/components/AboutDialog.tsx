import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { Bug, ExternalLink, House, ScrollText } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import AppLogo from '@/components/AppLogo'
import { openProjectPage, type AboutInfo, type ProjectPage } from '@/api'

const LINKS: { page: ProjectPage; label: string; icon: typeof House }[] = [
  { page: 'homepage', label: 'Homepage', icon: House },
  { page: 'releases', label: 'Release notes', icon: ScrollText },
  { page: 'issue', label: 'Report a bug', icon: Bug },
]

/** The About box, opened from Help → About SSH GUI in the window's menu bar */
export default function AboutDialog() {
  const [info, setInfo] = useState<AboutInfo | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const unlisten = listen<AboutInfo>('open-about', (e) => {
      setInfo(e.payload)
      setOpen(true)
    })
    return () => void unlisten.then((f) => f())
  }, [])

  if (!info) return null
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="gap-0 p-0 sm:max-w-sm">
        <div className="flex flex-col items-center px-6 pt-8 pb-6 text-center">
          <AppLogo className="mb-4 size-16 drop-shadow-md" />
          <DialogTitle className="text-xl">{info.name}</DialogTitle>
          <p className="text-muted-foreground mt-1.5 font-mono text-sm">Version {info.version}</p>
          <DialogDescription className="mt-4">
            Desktop SSH manager: ssh config, keys, terminal, SFTP, VirtualBox and Claude Code (MCP).
          </DialogDescription>
        </div>
        <div className="grid grid-cols-3 border-t">
          {LINKS.map(({ page, label, icon: Icon }) => (
            <button
              key={page}
              onClick={() => openProjectPage(page)}
              className="text-muted-foreground hover:bg-accent hover:text-foreground flex flex-col items-center gap-1.5 py-3 text-xs transition-colors not-last:border-r [&_svg]:size-4"
            >
              <Icon />
              <span className="flex items-center gap-0.5">
                {label} <ExternalLink className="!size-3 opacity-60" />
              </span>
            </button>
          ))}
        </div>
        <div className="bg-muted/40 text-muted-foreground flex justify-between rounded-b-lg border-t px-6 py-3 text-xs">
          <span>© Cheng TANG</span>
          <span className="font-mono">
            Tauri {info.tauri} · {info.os} {info.arch}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
