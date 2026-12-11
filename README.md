# SSH GUI

A desktop app for managing `~/.ssh/config`, SSH keys and `known_hosts`, with a built-in SSH terminal and SFTP file browser. Local VirtualBox VMs can be started, snapshotted and synced into the SSH config through VBoxManage. Consoles can be shared with Claude Code through a local MCP server (Settings → Claude). Built with Tauri 2, React and shadcn/ui.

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
