import { useEffect, useState, type ReactNode } from 'react'
import { HashRouter, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { Box, EyeOff, FileText, KeyRound, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Settings, ShieldCheck, Terminal } from 'lucide-react'
import { Switch } from '@/components/ui/form'
import SettingsDialog from '@/components/SettingsDialog'
import { TerminalBar, TerminalPanel } from '@/components/TerminalPanel'
import HostsPage from '@/pages/HostsPage'
import KeysPage from '@/pages/KeysPage'
import KnownHostsPage from '@/pages/KnownHostsPage'
import FilesPage from '@/pages/FilesPage'
import VirtualBoxPage from '@/pages/VirtualBoxPage'
import { cn } from '@/lib/utils'
import { PrivacyProvider, usePrivacy } from '@/lib/privacy'
import { TerminalsProvider } from '@/lib/terminals'

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } },
})

const NAV = [
  { to: '/', label: 'Hosts', icon: Monitor },
  { to: '/virtualbox', label: 'VirtualBox', icon: Box },
  { to: '/keys', label: 'Keys', icon: KeyRound },
  { to: '/known-hosts', label: 'Known Hosts', icon: ShieldCheck },
  { to: '/files', label: 'Local Files', icon: FileText },
]

/** A boolean preference kept in localStorage */
function useStoredFlag(key: string, initial: () => boolean) {
  const [value, setValue] = useState(() => {
    try {
      const saved = localStorage.getItem(key)
      return saved === null ? initial() : saved === '1'
    } catch {
      return initial()
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(key, value ? '1' : '0')
    } catch {
      // storage unavailable; the choice just won't persist
    }
  }, [key, value])

  return [value, setValue] as const
}

function useDarkMode() {
  const [dark, setDark] = useStoredFlag('dark', () => window.matchMedia('(prefers-color-scheme: dark)').matches)

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  return [dark, setDark] as const
}

/** A sidebar on/off setting: a labelled switch, or an icon toggle when the sidebar is collapsed */
function SidebarToggle(props: { icon: ReactNode; label: string; checked: boolean; onChange: (v: boolean) => void; collapsed: boolean }) {
  const { icon, label, checked, onChange, collapsed } = props
  if (collapsed) {
    return (
      <button
        title={label}
        onClick={() => onChange(!checked)}
        className={cn(
          'flex justify-center rounded-md py-2 transition-colors [&_svg]:size-4',
          checked ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60',
        )}
      >
        {icon}
      </button>
    )
  }
  return (
    <label className="text-muted-foreground flex items-center justify-between px-2 text-sm [&_svg]:size-4">
      <span className="flex items-center gap-2">
        {icon} {label}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  )
}

function Sidebar({ dark, setDark }: { dark: boolean; setDark: (v: boolean) => void }) {
  const { hideIps, setHideIps } = usePrivacy()
  const [collapsed, setCollapsed] = useStoredFlag('sidebarCollapsed', () => false)
  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose

  return (
    <aside className={cn('bg-sidebar flex shrink-0 flex-col gap-6 border-r py-4 transition-[width]', collapsed ? 'w-14 px-2' : 'w-44 px-3')}>
      <div className={cn('flex items-center', collapsed ? 'justify-center' : 'justify-between pl-2')}>
        {!collapsed && (
          <span className="flex items-center gap-2 font-semibold">
            <Terminal className="size-5" /> SSH GUI
          </span>
        )}
        <button
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={() => setCollapsed(!collapsed)}
          className="text-muted-foreground hover:bg-accent hover:text-foreground rounded-md p-1.5 transition-colors"
        >
          <CollapseIcon className="size-4" />
        </button>
      </div>
      <nav className="grid gap-1">
        {NAV.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end
            title={collapsed ? label : undefined}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2 rounded-md py-2 text-sm transition-colors',
                collapsed ? 'justify-center' : 'px-3',
                isActive ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-accent/60',
              )
            }
          >
            <Icon className="size-4" /> {!collapsed && label}
          </NavLink>
        ))}
      </nav>
      <div className="mt-auto grid gap-3">
        <SidebarToggle icon={<EyeOff />} label="Hide IPs" checked={hideIps} onChange={setHideIps} collapsed={collapsed} />
        <SidebarToggle icon={<Moon />} label="Dark mode" checked={dark} onChange={setDark} collapsed={collapsed} />
      </div>
    </aside>
  )
}

/** Menu strip along the top of the window, under the title bar */
function MenuBar({ dark, setDark }: { dark: boolean; setDark: (v: boolean) => void }) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  return (
    <div className="bg-sidebar flex h-8 shrink-0 items-center gap-0.5 border-b px-2">
      <button
        onClick={() => setSettingsOpen(true)}
        className={cn(
          'flex items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors [&_svg]:size-3.5',
          settingsOpen ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
        )}
      >
        <Settings /> Settings
      </button>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} dark={dark} setDark={setDark} />
    </div>
  )
}

/** Pages that work with hosts and so show the terminal panel; the others hide it */
const TERMINAL_PAGES = ['/', '/virtualbox']

/** Page on top, terminal panel docked below it, status bar at the bottom */
function Workspace() {
  const showTerminal = TERMINAL_PAGES.includes(useLocation().pathname)
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <main className="min-h-0 flex-1 overflow-auto p-8">
        <Routes>
          <Route path="/" element={<HostsPage />} />
          <Route path="/keys" element={<KeysPage />} />
          <Route path="/known-hosts" element={<KnownHostsPage />} />
          <Route path="/files" element={<FilesPage />} />
          <Route path="/virtualbox" element={<VirtualBoxPage />} />
        </Routes>
      </main>
      {/* Kept mounted everywhere so sessions and the Claude bridge keep running */}
      <TerminalPanel hidden={!showTerminal} />
      {showTerminal && <TerminalBar />}
    </div>
  )
}

export default function App() {
  const [dark, setDark] = useDarkMode()

  return (
    <QueryClientProvider client={queryClient}>
      <PrivacyProvider>
        <HashRouter>
          <TerminalsProvider>
            <div className="flex h-full flex-col">
              <MenuBar dark={dark} setDark={setDark} />
              <div className="flex min-h-0 flex-1">
                <Sidebar dark={dark} setDark={setDark} />
                <Workspace />
              </div>
            </div>
          </TerminalsProvider>
        </HashRouter>
        <Toaster position="bottom-right" theme={dark ? 'dark' : 'light'} richColors />
      </PrivacyProvider>
    </QueryClientProvider>
  )
}
