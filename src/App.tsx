import { useEffect, useState, type ReactNode } from 'react'
import { HashRouter, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import { Toaster } from 'sonner'
import { Box, EyeOff, FileText, KeyRound, Monitor, Moon, PanelLeftClose, PanelLeftOpen, ShieldCheck, UserX } from 'lucide-react'
import { Switch } from '@/components/ui/form'
import AboutDialog from '@/components/AboutDialog'
import AppLogo from '@/components/AppLogo'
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
  { to: '/keys', label: 'SSH Keys', icon: KeyRound },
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
  const { hideIps, setHideIps, hideUsers, setHideUsers } = usePrivacy()
  const [collapsed, setCollapsed] = useStoredFlag('sidebarCollapsed', () => false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Opened from the Settings item in the window's menu bar
  useEffect(() => {
    const unlisten = listen('open-settings', () => setSettingsOpen(true))
    return () => void unlisten.then((f) => f())
  }, [])
  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose
  const navItem = (active: boolean) =>
    cn(
      'flex items-center gap-2 rounded-md py-2 text-sm transition-colors',
      collapsed ? 'justify-center' : 'px-3',
      active ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-accent/60',
    )

  return (
    <aside className={cn('bg-sidebar flex shrink-0 flex-col gap-6 border-r pt-5 pb-4 transition-[width]', collapsed ? 'w-14 px-2' : 'w-44 px-3')}>
      <div className={cn('flex items-center', collapsed ? 'justify-center' : 'justify-between pl-2')}>
        {!collapsed && (
          <span className="flex items-center gap-2 font-semibold">
            <AppLogo className="size-6" /> SSH GUI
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
            className={({ isActive }) => navItem(isActive)}
          >
            <Icon className="size-4" /> {!collapsed && label}
          </NavLink>
        ))}
      </nav>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} dark={dark} setDark={setDark} />
      <AboutDialog />
      <div className="mt-auto grid gap-3">
        <SidebarToggle icon={<EyeOff />} label="Hide IPs" checked={hideIps} onChange={setHideIps} collapsed={collapsed} />
        <SidebarToggle icon={<UserX />} label="Hide users" checked={hideUsers} onChange={setHideUsers} collapsed={collapsed} />
        <SidebarToggle icon={<Moon />} label="Dark mode" checked={dark} onChange={setDark} collapsed={collapsed} />
      </div>
    </aside>
  )
}

/** Pages that work with hosts and so show the terminal panel; the others hide it */
const TERMINAL_PAGES = ['/', '/virtualbox']

/** Page on top, terminal panel docked below it, status bar at the bottom */
function Workspace() {
  const showTerminal = TERMINAL_PAGES.includes(useLocation().pathname)
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <main className="min-h-0 flex-1 overflow-auto px-8 pt-4 pb-8">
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
            <div className="flex h-full">
              <Sidebar dark={dark} setDark={setDark} />
              <Workspace />
            </div>
          </TerminalsProvider>
        </HashRouter>
        <Toaster position="bottom-right" theme={dark ? 'dark' : 'light'} richColors />
      </PrivacyProvider>
    </QueryClientProvider>
  )
}
