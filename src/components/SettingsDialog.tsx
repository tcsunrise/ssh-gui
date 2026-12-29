import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AppWindow, Bot, Box, Copy, Eye, EyeOff, Palette, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/display'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input, Switch } from '@/components/ui/form'
import ConfirmDialog from '@/components/ConfirmDialog'
import { appSettingsGet, appSettingsSet, bridgeRegenerateToken, bridgeUpdate, vboxSetPath, vboxStatus, type BridgeStatus } from '@/api'
import { useBridgeStatus } from '@/lib/bridge'
import { usePrivacy } from '@/lib/privacy'
import { cn, copyText, errorText } from '@/lib/utils'

/** A setting: title and explanation on the left, its control on the right */
function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-t py-3 first:border-t-0 first:pt-0">
      <div className="grid min-w-40 flex-1 gap-1">
        <div className="text-sm font-medium">{title}</div>
        {hint && <div className="text-muted-foreground text-xs">{hint}</div>}
      </div>
      <div className="flex min-w-0 shrink items-center gap-1.5">{children}</div>
    </div>
  )
}

function StatusBadge({ status }: { status: BridgeStatus }) {
  if (status.running) return <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">Running</Badge>
  if (status.enabled) return <Badge className="bg-destructive/15 text-destructive">Not running</Badge>
  return <Badge>Off</Badge>
}

function BridgeSettings({ status }: { status: BridgeStatus }) {
  const queryClient = useQueryClient()
  const [port, setPort] = useState(String(status.port))
  const [showToken, setShowToken] = useState(false)
  const [regenerating, setRegenerating] = useState(false)

  useEffect(() => setPort(String(status.port)), [status.port])

  const onSaved = (s: BridgeStatus) => queryClient.setQueryData(['bridge'], s)
  const update = useMutation({
    mutationFn: (v: { enabled: boolean; port: number; autoShare: boolean }) => bridgeUpdate(v.enabled, v.port, v.autoShare),
    onSuccess: onSaved,
    onError: (e) => toast.error(errorText(e)),
  })
  const regenerate = useMutation({
    mutationFn: bridgeRegenerateToken,
    onSuccess: (s) => {
      onSaved(s)
      toast.success('New token generated. Run the setup command again.')
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const save = (patch: Partial<{ enabled: boolean; port: number; autoShare: boolean }>) =>
    update.mutate({ enabled: status.enabled, port: status.port, autoShare: status.auto_share, ...patch })

  const portNumber = Number(port)
  const portValid = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535
  // As long as the token, so the monospace command wraps the same either way
  const masked = '•'.repeat(status.token.length)
  const setupCommand = `claude mcp add --scope user --transport http ssh-gui ${status.url} --header "Authorization: Bearer ${status.token}"`

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div className="text-sm font-medium">Claude bridge (MCP server)</div>
        <StatusBadge status={status} />
      </div>
      <p className="text-muted-foreground mb-4 text-sm">
        A local MCP server that lets Claude Code read and type into the consoles you share. Everything it types runs in
        your real SSH session and shows up live in the console.
      </p>

      <Row title="Enable" hint={status.error ?? `Listens on 127.0.0.1 only; requests need the token below.`}>
        <Switch checked={status.enabled} disabled={update.isPending} onCheckedChange={(enabled) => save({ enabled })} />
      </Row>

      <Row title="Port" hint="1024–65535. The server restarts when this changes.">
        <Input
          value={port}
          onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && portValid && save({ port: portNumber })}
          aria-invalid={!portValid}
          className="h-7 w-20 px-2 font-mono text-xs"
        />
        <Button
          variant="outline"
          size="sm"
         
          disabled={!portValid || portNumber === status.port || update.isPending}
          onClick={() => save({ port: portNumber })}
        >
          Apply
        </Button>
      </Row>

      <Row
        title="Share all consoles"
        hint='On: Claude can use every console. Off: only consoles you right-click and "Share with Claude".'
      >
        <Switch checked={status.auto_share} disabled={update.isPending} onCheckedChange={(autoShare) => save({ autoShare })} />
      </Row>

      <Row title="Token" hint="Anyone with this token can use your shared consoles.">
        {/* Fixed width so showing the token doesn't shift the row */}
        <code className="bg-muted w-48 truncate rounded px-2 py-1 font-mono text-xs" title={showToken ? status.token : undefined}>
          {showToken ? status.token : masked}
        </code>
        <Button variant="ghost" size="icon-sm" title={showToken ? 'Hide' : 'Show'} onClick={() => setShowToken(!showToken)}>
          {showToken ? <EyeOff /> : <Eye />}
        </Button>
        <Button variant="ghost" size="icon-sm" title="Copy token" onClick={() => copyText(status.token, 'Token')}>
          <Copy />
        </Button>
        <Button variant="outline" size="sm" onClick={() => setRegenerating(true)}>
          <RefreshCw /> Regenerate
        </Button>
      </Row>

      <div className="grid gap-2 border-t pt-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-medium">Connect Claude Code</div>
          <Button variant="outline" size="sm" onClick={() => copyText(setupCommand, 'Setup command')}>
            <Copy /> Copy command
          </Button>
        </div>
        <div className="text-muted-foreground text-xs">Run once in a terminal, then restart Claude Code (or use /mcp).</div>
        <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs whitespace-pre-wrap break-all">
          {showToken ? setupCommand : setupCommand.replace(status.token, masked)}
        </pre>
      </div>

      <ConfirmDialog
        open={regenerating}
        title="Regenerate token?"
        message="Agents set up with the current token lose access until you run the new setup command."
        confirmLabel="Regenerate"
        onCancel={() => setRegenerating(false)}
        onConfirm={() => {
          setRegenerating(false)
          regenerate.mutate()
        }}
      />
      <p className="text-muted-foreground mt-4 text-xs">
        Saved in <code className="font-mono">{status.config_path}</code>
      </p>
    </div>
  )
}

function VirtualBoxSettings() {
  const queryClient = useQueryClient()
  const { data: status } = useQuery({ queryKey: ['vboxStatus'], queryFn: vboxStatus })
  const [path, setPath] = useState<string | null>(null)
  const value = path ?? status?.custom_path ?? ''
  const save = useMutation({
    mutationFn: (p: string | null) => vboxSetPath(p),
    onSuccess: () => {
      setPath(null)
      queryClient.invalidateQueries({ queryKey: ['vboxStatus'] })
      queryClient.invalidateQueries({ queryKey: ['vms'] })
    },
    onError: (e) => toast.error(errorText(e)),
  })
  if (!status) return null
  return (
    <div>
      <Row
        title="VBoxManage"
        hint={status.available ? `VirtualBox ${status.version} at ${status.path}` : (status.error ?? `Not found at ${status.path}`)}
      >
        <Badge className={status.available ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' : 'bg-destructive/15 text-destructive'}>
          {status.available ? 'Found' : 'Not found'}
        </Badge>
      </Row>
      <Row title="Custom path" hint="Leave empty to detect VBoxManage automatically.">
        <Input
          value={value}
          placeholder="C:\Program Files\Oracle\VirtualBox\VBoxManage.exe"
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save.mutate(value || null)}
          className="h-7 w-72 px-2 font-mono text-xs"
        />
        <Button variant="outline" size="sm" disabled={path === null || save.isPending} onClick={() => save.mutate(value || null)}>
          Apply
        </Button>
      </Row>
    </div>
  )
}

function ClaudeSettings() {
  const { data: status, error } = useBridgeStatus()
  if (error) return <p className="text-destructive text-sm">{errorText(error)}</p>
  return status ? <BridgeSettings status={status} /> : null
}

function GeneralSettings() {
  const queryClient = useQueryClient()
  const { data: settings, error } = useQuery({ queryKey: ['appSettings'], queryFn: appSettingsGet })
  const update = useMutation({
    mutationFn: appSettingsSet,
    onSuccess: (s) => queryClient.setQueryData(['appSettings'], s),
    onError: (e) => toast.error(errorText(e)),
  })
  if (error) return <p className="text-destructive text-sm">{errorText(error)}</p>
  if (!settings) return null
  return (
    <div>
      <Row title="Close to tray" hint="The window's close button hides SSH GUI in the system tray, keeping consoles connected. Quit from the tray icon's menu.">
        <Switch
          checked={settings.close_to_tray}
          disabled={update.isPending}
          onCheckedChange={(close_to_tray) => update.mutate({ ...settings, close_to_tray })}
        />
      </Row>
      <Row title="Launch at login" hint="Start SSH GUI when you sign in, hidden in the system tray.">
        <Switch checked={settings.autostart} disabled={update.isPending} onCheckedChange={(autostart) => update.mutate({ ...settings, autostart })} />
      </Row>
    </div>
  )
}

function AppearanceSettings({ dark, setDark }: { dark: boolean; setDark: (v: boolean) => void }) {
  const { hideIps, setHideIps, hideUsers, setHideUsers } = usePrivacy()
  return (
    <div>
      <Row title="Dark mode">
        <Switch checked={dark} onCheckedChange={setDark} />
      </Row>
      <Row title="Hide IPs" hint="Mask IP addresses everywhere, e.g. for screen sharing.">
        <Switch checked={hideIps} onCheckedChange={setHideIps} />
      </Row>
      <Row title="Hide users" hint="Mask SSH user names, including the user of user@host in key comments and console labels.">
        <Switch checked={hideUsers} onCheckedChange={setHideUsers} />
      </Row>
    </div>
  )
}

const SECTIONS = [
  { id: 'general', label: 'General', icon: AppWindow, description: 'How SSH GUI starts and closes.' },
  { id: 'appearance', label: 'Appearance', icon: Palette, description: 'How SSH GUI looks.' },
  { id: 'claude', label: 'Claude', icon: Bot, description: 'Let Claude Code work in the consoles you share.' },
  { id: 'virtualbox', label: 'VirtualBox', icon: Box, description: 'Manage local VirtualBox VMs through VBoxManage.' },
] as const

type SectionId = (typeof SECTIONS)[number]['id']

/** The settings window: categories on the left, the chosen one's settings on the right */
export default function SettingsDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  dark: boolean
  setDark: (v: boolean) => void
}) {
  const [section, setSection] = useState<SectionId>('appearance')
  const current = SECTIONS.find((s) => s.id === section)!
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex h-[min(640px,calc(100vh-4rem))] gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <nav className="bg-sidebar flex w-52 shrink-0 flex-col gap-0.5 border-r p-2">
          <div className="text-muted-foreground px-2 pt-2 pb-3 text-xs font-medium tracking-wide uppercase">Settings</div>
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setSection(id)}
              className={cn(
                'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors [&_svg]:size-4',
                section === id ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-accent/60',
              )}
            >
              <Icon /> {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto p-6 [scrollbar-gutter:stable]">
          <DialogTitle className="mb-1">{current.label}</DialogTitle>
          <DialogDescription className="mb-6">{current.description}</DialogDescription>
          {section === 'general' && <GeneralSettings />}
          {section === 'appearance' && <AppearanceSettings dark={props.dark} setDark={props.setDark} />}
          {section === 'claude' && <ClaudeSettings />}
          {section === 'virtualbox' && <VirtualBoxSettings />}
        </div>
      </DialogContent>
    </Dialog>
  )
}
