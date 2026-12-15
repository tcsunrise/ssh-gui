# SSH GUI

A desktop app for managing `~/.ssh/config`, SSH keys and `known_hosts`, with a built-in SSH terminal and SFTP file browser. Local VirtualBox VMs can be started, snapshotted and synced into the SSH config through VBoxManage. Consoles can be shared with Claude Code through a local MCP server (Settings → Claude). Built with Tauri 2, React and shadcn/ui.

## Screenshots

SSH hosts from `~/.ssh/config`, with IPs and user names hidden for screen sharing:

![SSH hosts](docs/screenshots/hosts.png)

Built-in SSH terminal docked under the page, with consoles grouped by connection:

![SSH terminal](docs/screenshots/terminal.png)

SFTP file browser over the same connection: multi-select, download, upload by drag and drop:

![SFTP file browser](docs/screenshots/sftp.png)

Share consoles with Claude Code through the local MCP server:

![Claude bridge settings](docs/screenshots/claude-bridge.png)

## Tech stack

| Layer | Technology |
|-------|------------|
| Desktop shell | [Tauri 2](https://tauri.app/) (Rust backend, system WebView) |
| SSH and SFTP | [russh](https://github.com/Eugeny/russh) and [russh-sftp](https://github.com/AspectUnk/russh-sftp), async on [Tokio](https://tokio.rs/) |
| Frontend | [React 19](https://react.dev/), TypeScript, [Vite](https://vite.dev/) |
| UI | [shadcn/ui](https://ui.shadcn.com/) on [Radix UI](https://www.radix-ui.com/), [Tailwind CSS 4](https://tailwindcss.com/), [lucide](https://lucide.dev/) icons, [sonner](https://sonner.emilkowal.ski/) toasts |
| Terminal | [xterm.js](https://xtermjs.org/) |
| Data and routing | [TanStack Query](https://tanstack.com/query), [React Router](https://reactrouter.com/) |
| Tauri plugins | dialog (file pickers), clipboard-manager |
| VirtualBox | `VBoxManage` command line |
| Claude integration | Local MCP server (streamable HTTP on 127.0.0.1, bearer token; see Settings → Claude) |

## Prerequisites

- [Node.js](https://nodejs.org/) 20+ and [pnpm](https://pnpm.io/)
- [Rust](https://rustup.rs/) (stable)
- Windows: Visual Studio Build Tools with the "Desktop development with C++" workload
- Linux: `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`

## Development

```bash
pnpm install
pnpm tauri dev
```

## Build

```bash
pnpm tauri build
```

Installers are written to `src-tauri/target/release/bundle/`.

## Test

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

## Release

Bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then push a tag:

```bash
git tag v0.1.1
git push origin v0.1.1
```

GitHub Actions builds the Windows, macOS and Linux installers and publishes the release.
