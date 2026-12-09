import { useEffect, useState } from 'react'
import { HashRouter, NavLink, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { EyeOff, FileText, KeyRound, Monitor, Moon, ShieldCheck, Terminal } from 'lucide-react'
import { Switch } from '@/components/ui/form'
import HostsPage from '@/pages/HostsPage'
import KeysPage from '@/pages/KeysPage'
import KnownHostsPage from '@/pages/KnownHostsPage'
import FilesPage from '@/pages/FilesPage'
import { cn } from '@/lib/utils'
import { PrivacyProvider, usePrivacy } from '@/lib/privacy'

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } },
})

const NAV = [
  { to: '/', label: 'Hosts', icon: Monitor },
  { to: '/keys', label: 'Keys', icon: KeyRound },
  { to: '/known-hosts', label: 'Known Hosts', icon: ShieldCheck },
  { to: '/files', label: 'Local Files', icon: FileText },
]

function useDarkMode() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('dark')
    return saved === null ? window.matchMedia('(prefers-color-scheme: dark)').matches : saved === '1'
  })

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('dark', dark ? '1' : '0')
  }, [dark])

  return [dark, setDark] as const
}

function HideIpsToggle() {
  const { hideIps, setHideIps } = usePrivacy()
  return (
    <label className="text-muted-foreground flex items-center justify-between px-2 text-sm">
      <span className="flex items-center gap-2">
        <EyeOff className="size-4" /> Hide IPs
      </span>
      <Switch checked={hideIps} onCheckedChange={setHideIps} />
    </label>
  )
}

export default function App() {
  const [dark, setDark] = useDarkMode()

  return (
    <QueryClientProvider client={queryClient}>
      <PrivacyProvider>
        <HashRouter>
          <div className="flex h-full">
            <aside className="bg-sidebar flex w-52 shrink-0 flex-col gap-6 border-r p-4">
              <div className="flex items-center gap-2 px-2 font-semibold">
                <Terminal className="size-5" /> SSH GUI
              </div>
              <nav className="grid gap-1">
                {NAV.map(({ to, label, icon: Icon }) => (
                  <NavLink
                    key={to}
                    to={to}
                    end
                    className={({ isActive }) =>
                      cn(
                        'flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
                        isActive ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-accent/60',
                      )
                    }
                  >
                    <Icon className="size-4" /> {label}
                  </NavLink>
                ))}
              </nav>
              <div className="mt-auto grid gap-3">
                <HideIpsToggle />
                <label className="text-muted-foreground flex items-center justify-between px-2 text-sm">
                  <span className="flex items-center gap-2">
                    <Moon className="size-4" /> Dark mode
                  </span>
                  <Switch checked={dark} onCheckedChange={setDark} />
                </label>
              </div>
            </aside>
            <main className="flex-1 overflow-auto p-8">
              <Routes>
                <Route path="/" element={<HostsPage />} />
                <Route path="/keys" element={<KeysPage />} />
                <Route path="/known-hosts" element={<KnownHostsPage />} />
                <Route path="/files" element={<FilesPage />} />
              </Routes>
            </main>
          </div>
        </HashRouter>
        <Toaster position="bottom-right" theme={dark ? 'dark' : 'light'} richColors />
      </PrivacyProvider>
    </QueryClientProvider>
  )
}
