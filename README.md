# ![Ingot — Minecraft launcher and server host](docs/hero.png)

[![Latest release](https://img.shields.io/github/v/release/0deans/ingot?label=&color=8250df)](https://github.com/0deans/ingot/releases/latest) [![Total downloads](https://img.shields.io/github/downloads/0deans/ingot/total?color=3876b8)](https://github.com/0deans/ingot/releases) [![CI status](https://github.com/0deans/ingot/actions/workflows/ci.yml/badge.svg)](https://github.com/0deans/ingot/actions/workflows/ci.yml) [![GPL v3](https://img.shields.io/badge/GPLv3-7848ba)](LICENSE)

**[Download Ingot](https://github.com/0deans/ingot/releases/latest)** · [Website](https://ingot.0dean.me) · [Issues](https://github.com/0deans/ingot/issues)

Ingot is an open-source launcher for playing Minecraft, managing modpacks and hosting servers. Keep mods and saves separate for each instance.

## Features

| 🎮 Play | 🛠 Host |
| --- | --- |
| Manage instances and versions | Manage servers and players |
| Browse Modrinth and CurseForge | Install plugins and Bedrock packs |
| Switch accounts, skins and themes | Live maps and Playit.gg tunnels |
| Crash logs and version recovery | Remote access via Iroh P2P |

## Screenshots

![Ingot on desktop and mobile with mock data](docs/screenshots/gallery.png)

[Play](docs/screenshots/play.png) · [Modpacks](docs/screenshots/modpacks.png) · [Mobile](docs/screenshots/mobile-play.png) · [Servers](docs/screenshots/servers.png) · [Server overview](docs/screenshots/server-overview.png) · [Remote access](docs/screenshots/remote.png)

## Getting started

1. [Download the latest release](https://github.com/0deans/ingot/releases/latest) for your device.
2. Add a Microsoft, Ely.by or offline account.
3. In **Play**, select **Create Instance** or **+ New**, choose a version and launch your instance.

| Platform | Architecture | Download |
| --- | --- | --- |
| Windows | x64 | Setup EXE, MSI or portable EXE / ZIP |
| macOS | Apple silicon and Intel | Universal DMG |
| Linux | x86-64 | AppImage, DEB or RPM |
| Android | ARM64 | APK with Horizon runtime support |

## Architecture

The [React frontend](src/) calls the [Tauri v2 shell](src-tauri/src/) through [typed bindings](src/bindings.ts). The shell coordinates Rust services and the [Android runtime](src-tauri/android/).

![React and TypeScript communicate with Tauri via TauRPC and Specta. Tauri connects to the Rust workspace and Horizon on Android.](docs/architecture.svg)

<details>
<summary>Explore the 13 Rust crates</summary>

The [workspace](src-tauri/crates/) groups its crates by responsibility. All names use the `ingot-` prefix.

- **Launcher** — `core`, `accounts` and `settings` handle shared utilities, sessions and preferences.
- **Game** — `minecraft`, `artifacts`, `content` and `version-change` manage launches, downloads, mods and migrations.
- **Hosting** — `server`, `server-map`, `sandbox` and `tunnel` handle server files, live maps, isolation and Playit.gg.
- **Remote access** — `remote` manages peer connections, trust and audit history.
- **Tests** — `test-support` provides offline HTTP fixtures.

</details>

## Development

<details>
<summary>Build and run the desktop app</summary>

Install [Node.js 26.8.1](.nvmrc), [pnpm 12.18.0](package.json), stable Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
git clone https://github.com/0deans/ingot.git
cd ingot
pnpm install --frozen-lockfile
pnpm tauri dev
```

Use `pnpm tauri build` for a desktop release. For Android, see the [release workflow](.github/workflows/release.yml).

</details>

<details>
<summary>Configure optional integrations</summary>

Copy [.env.example](.env.example) to `.env` in the repository root and set only the values you need before building.

- `INGOT_MSA_CLIENT_ID` — Microsoft sign-in
- `INGOT_DISCORD_APPLICATION_ID` — Discord Rich Presence
- `CURSEFORGE_API_KEY` — CurseForge catalog and downloads

Keep `.env` out of Git. Build-time values can be embedded in the app.

</details>

## Contributing

[Report a bug or suggest a feature](https://github.com/0deans/ingot/issues/new). For bugs, include your OS, Ingot version, steps to reproduce and any relevant logs with personal data removed.

For a pull request, keep changes focused, add tests and run `pnpm check` and `pnpm test`. For Rust changes, follow the [workspace checks](.github/workflows/ci.yml).

## Acknowledgements

Built with [Tauri](https://tauri.app/), [React](https://react.dev/) and [Rust](https://www.rust-lang.org/). Thanks to Modrinth, CurseForge, Hangar, Iroh and Playit.gg for the integrations.

Effect and enchantment symbols use [Lucide](https://lucide.dev/) under the [ISC license](public/THIRD_PARTY_NOTICES.txt). These are representative icons. Unknown effects and enchantments use a generic symbol.

## License

Copyright © 2026 0deans. Distributed under the [GNU General Public License v3.0 only](LICENSE), without warranty.

Forks and redistributed versions must keep this copyright notice and release their source code under the same license.
