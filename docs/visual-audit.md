# Whole-App Visual Audit Guide

This guide explains how Ingot captures real rendered screenshots and checks layout integrity across **every route, tab, dialog, popover, onboarding step, empty state, locale, theme, navigation variant, and viewport size** — without modifying `src/`, adding Playwright/Puppeteer dependencies, or requiring a running Tauri desktop backend.

## How It Works

The runner at [`scripts/visual-audit.mjs`](../scripts/visual-audit.mjs):

1. Starts `pnpm exec vite preview` against the built `dist/` bundle (or reuses `--base-url=...`).
2. Launches a headless Chromium browser (Chrome, Chromium, or Edge — auto-detected or passed via `--browser=` / `CHROME_PATH`).
3. Talks directly to the Chrome DevTools Protocol (CDP) using Node's built-in `WebSocket`.
4. Uses `Page.addScriptToEvaluateOnNewDocument` to inject before the app boots:
   - `window.__TAURI_INTERNALS__` and `window.__TAURI_EVENT_PLUGIN_INTERNALS__` mocking every `TauRPC__*` namespace and `plugin:*` command used across the launcher.
   - `localStorage` keys (`ingot-launcher-prefs`, `ingot-notifications`) for the selected `language`, `navVariant`, `theme`, `onboardingCompleted`, `showDeveloperPages`, and worst-case notifications.
5. Drives the SPA across every configured view, scrolls long pages, opens interactive overlays/dialogs/tabs, runs DOM layout checks, captures PNG screenshots, and writes a JSON report.
6. Shuts down the browser and preview server cleanly on exit.

### Why worst-case mock data matters

Translation checks alone miss bugs triggered by **user-entered text** and **API payloads**. The mock intentionally combines:

- Long spaced instance, server, world, mod, and device names.
- Long **unbroken** identifiers (jar filenames, peer IDs, world folders, hashes, Bedrock preview version tags).
- Populated edge states: running + stopped instances, dependency issues, pending updates, incomplete/recoverable version transactions, active Playit tunnel, paired peers with multiple server grants, unresolved remote operations, and audit entries.

## Prerequisites

- **Node 22+** (built-in `WebSocket` and `fetch`; repo `.nvmrc` uses Node 24+).
- **Chromium-based browser**: Google Chrome, Chromium, or Microsoft Edge installed (or set `CHROME_PATH`).
- **Built frontend bundle**: run `pnpm run build` before running the audit.

## Quick Start

```powershell
# 1. One-command full interactive HTML preview of the current UI (builds + captures all 76 views across 4 viewports)
pnpm visual-preview

# Optional overrides (locale, theme, output path, or skip rebuild)
pnpm visual-preview -- --locales=en --theme=dark --skip-build --html=ingot-preview.html

# 2. Build manually and capture the entire launcher in Ukrainian at 360px and 1024px
pnpm run build
pnpm visual-audit -- --scenario=all --locales=uk --viewports=360x740,1024x720 --scroll-mid --shot-all --max-shots=200

# 3. Run the multi-locale stress check (screenshots saved for views with findings)
pnpm visual-audit -- --locales=uk,fr,de,ru --viewports=360x740,800x600,1024x720,1280x800 --scroll-mid
```

By default, screenshots and JSON reports are written outside the repository to:

- Windows: `%TEMP%\ingot-visual-audit\shots\` and `%TEMP%\ingot-visual-audit\report-<tag>.json`
- macOS / Linux: `/tmp/ingot-visual-audit/shots/` and `/tmp/ingot-visual-audit/report-<tag>.json`

Use `--out-dir=<path>` to save artifacts somewhere else.

## CLI Options

| Flag | Default | Description |
| --- | --- | --- |
| `--list-views` | off | Prints every registered route, empty state, onboarding step, and interactive overlay without starting a browser. |
| `--scenario=<mode>` | `populated` | `populated`, `empty`, `onboarding`, or `all` (runs all three sequentially). |
| `--locales=a,b,c` | `uk,fr,de,ru` | Comma-separated locale codes from `public/locales/` (all 22 supported). |
| `--viewports=WxH,...` | `360x740,800x600,1024x720,1280x800` | Comma-separated viewport sizes. |
| `--nav=<variant>` | `capsule` | Navigation layout: `capsule`, `sonoma`, `rail`, or `sequoia`. |
| `--theme=<id>` | `purple` | Theme preset: `purple`, `dark`, `light`, or `custom`. |
| `--routes=id1,id2` | all | Restricts populated or empty runs to specific route IDs (see `--list-views`). |
| `--scroll-mid` | off | Scrolls long views (`inst-settings-stopped`, `inst-export`, `srv-overview`, `srv-settings`, `settings`, `settings-appearance`, `settings-game`, `settings-remote`, `ui-test`) to 65% and captures `<route>__scrolled`. |
| `--skip-overlays` | off | Skips clicking open popovers, dialogs, drawers, and sub-tabs. |
| `--include-errors` | off | Also captures 404, route crash (collapsed + expanded), and root crash (collapsed + expanded) states. |
| `--build` / `--skip-build` | off | Runs `pnpm run build` before launching `vite preview` (use `--skip-build` to reuse an existing `dist/`). |
| `--html` / `--html=<path>` | off | Generates a self-contained interactive HTML preview page for the captured screenshots. |
| `--compare=<dir>` | none | When combined with `--html`, pairs current screenshots against a previous audit folder for Before/After comparison. |
| `--shot-all` | off | Saves a PNG for every audited view instead of only views with DOM/console findings. |
| `--max-shots=<n>` | `200` | Caps the number of PNG files written in one run. |
| `--out-dir=<path>` | `<tmpdir>/ingot-visual-audit` | Directory for `shots/` and `report-<tag>.json`. |
| `--tag=<name>` | `audit` | Prefix for screenshot filenames and `report-<name>.json`. |
| `--port=<n>` | `1425` | Port used when starting `vite preview`. |
| `--base-url=<url>` | none | Reuses an already-running server instead of spawning `vite preview`. |
| `--browser=<path>` | auto-detect / `CHROME_PATH` | Explicit path to Chrome, Chromium, or Edge. |
| `--fail-on-issues` | off | Exits with code `1` if any view reports DOM issues, `pageerror`, or `console.error`. |

## Recipes

```powershell
# List every view ID
pnpm visual-audit -- --list-views

# Check alternate desktop navigation layouts
pnpm visual-audit -- --nav=rail --locales=uk,de --viewports=1024x720 --shot-all --tag=rail
pnpm visual-audit -- --nav=sonoma --locales=uk,de --viewports=1024x720 --shot-all --tag=sonoma

# Check light theme on key screens
pnpm visual-audit -- --theme=light --locales=en,de --viewports=360x740,1280x800 --routes=play,inst-mods-stopped,srv-overview,settings-remote,worlds --shot-all --tag=light

# Check only onboarding steps across mobile and desktop
pnpm visual-audit -- --scenario=onboarding --locales=uk,fr,de --viewports=360x740,1024x720 --tag=onboarding

# Re-check one route after fixing a CSS bug
pnpm run build
pnpm visual-audit -- --routes=settings-remote --locales=uk,fr,de,ru,es,kk --viewports=360x740,800x600 --scroll-mid --shot-all --tag=recheck
```

## Full Launcher Coverage

### Populated Routes & Sub-Views (`--scenario=populated`)
- **Play**: `/` (`play`), plus overlays `play__notif-popover`, `play__proc-popover`, `play__view-popover`, `play__mobile-more` (`< 640px`).
- **Create Instance**: `/instances/new` (`instances-new`) + Import tab (`instances-new__import`).
- **Instance Detail (running + stopped)**:
  - `/instances/inst-long/mods` (`inst-mods-running`), `/instances/inst-forge/mods` (`inst-mods-stopped`), plus `inst-mods__updates-dialog` and `inst-mods__bulk-bar`.
  - `/instances/inst-long/logs` (`inst-logs`) + Files tab (`inst-logs__files`).
  - `/instances/inst-long/worlds` (`inst-worlds`).
  - `/instances/inst-long/settings` (`inst-settings-running`), `/instances/inst-forge/settings` (`inst-settings-stopped`, `+ __scrolled`), plus `inst-settings__dirty-bar`.
  - `/instances/inst-forge/version` (`inst-version`).
  - `/instances/inst-long/export` (`inst-export`, `+ __scrolled`).
- **Servers**:
  - `/servers` (`servers`), `/servers/new` (`servers-new` + `servers-new__import`).
  - Local Paper workspace: `srv-overview` (`+ __scrolled`), `srv-console`, `srv-players`, `srv-map`, `srv-plugins`, `srv-settings` (`+ __scrolled`).
  - Local Bedrock workspace: `srv-bedrock-packs`.
  - Remote workspace (disconnected state): `srv-remote`.
- **Modpacks**: `/modpacks` (`modpacks`), `/modpacks/modrinth/mp-long` (`modpack-detail`), plus `modpack-detail__versions` and `modpack-detail__install-drawer`.
- **Library & Community**: `/worlds` (`worlds`), `/screenshots` (`screenshots`), `/news` (`news`), `/skins` (`skins` + `skins__my-skins`).
- **Accounts**: `/accounts/add` (`accounts-add`, `+ accounts-add__ely`, `+ accounts-add__offline`).
- **Settings & Dev**: `/settings` (`+ __scrolled`), `/settings/appearance` (`+ __scrolled`), `/settings/game` (`+ __scrolled`), `/settings/accounts` (`+ settings-accounts__confirm`), `/settings/remote` (`+ __scrolled`), `/settings/language`, `/ui-test` (`+ __scrolled`).

### Empty States (`--scenario=empty`)
- `empty-play`, `empty-inst-mods`, `empty-inst-worlds`, `empty-servers`, `empty-modpacks`, `empty-worlds`, `empty-screenshots`, `empty-settings-remote`.

### Onboarding (`--scenario=onboarding`)
- `onboarding-welcome`, `onboarding-language`, `onboarding-appearance`, `onboarding-gameplay`.

### Known Limits (Not Covered by Mocked Web Audit)
- Live native Tauri desktop windows/titlebar actions, OS file pickers, real Minecraft/server child processes, and real remote peer WebRTC/relay streaming require running the desktop app.
- `srv-remote` tests the disconnected state unless remote session/stream events are simulated.
- Hardware-specific Android WebView quirks (soft keyboard insets, safe-area cutouts) should still be spot-checked on an Android device/emulator.

## Automated DOM Checks (and Known Noise)

Each view runs these checks and records them in `report-<tag>.json`:

| Check | What it catches |
| --- | --- |
| `page_h_overflow` | Root document wider than viewport. |
| `low_content` | Broken mock or blank route (`innerText.length < 40`). |
| `clip_btn_x` / `clip_btn_y` | Button/tab/menu item overflowing its own box. |
| `btn_outside_vw` | Interactive control extending outside the viewport horizontally. |
| `btn_clipped_parent` | Interactive control clipped by an ancestor `overflow-hidden`/`overflow-clip`. |
| `overflow_hidden_x` | Non-scrollable hidden-overflow container cutting off content. |
| `wrapped_pill` | `rounded-full` pill wrapping text onto multiple lines. |
| `empty_pill` | Pill with a dot/icon whose text collapsed to zero width. |
| `squished_svg` | Distorted or collapsed square icon SVGs. |
| `noodle_text` | Long text squeezed into a narrow tall column (`< 110px` wide). |
| `card_edge_escape` | Content poking past a bordered card's right edge. |
| `dangling_dot` | Standalone `·` / `•` separator wrapped to the start of a line. |
| `overlay_outside_vw` | Dialog/popover extending outside viewport bounds. |
| `overlap` | Two sibling interactive controls overlapping in the same layer. |

### Always inspect screenshots visually too

DOM checks miss visual issues like translucent text bleed-through, awkward wrapping, overly aggressive truncation (e.g. a username cut to `Su...`), or missing scroll fade hints on horizontal tab bars. Conversely, modal/popover backdrops (`play__mobile-more`, `play__notif-popover`, `play__proc-popover`) can trigger expected `overlap` findings against the dimmed background controls.

## Recommended Workflow

1. Run `pnpm run build`.
2. Run `pnpm visual-audit -- --scenario=all --locales=uk,fr,de,ru --viewports=360x740,800x600,1024x720,1280x800 --scroll-mid`.
3. Inspect the summary JSON and **open screenshots** for every failing view (plus key populated views like `inst-mods-stopped`, `srv-overview`, `settings-remote__scrolled`, `worlds`, and `settings-accounts__confirm`).
4. Fix confirmed layout bugs in `src/` (keeping changes strictly typed and minimal).
5. Rebuild (`pnpm run build`), re-run the affected `--routes=...` with `--shot-all` across worst-case locales, and inspect the **after** screenshots.
6. Run `pnpm check` and `pnpm test`.

## Keeping the Mock in Sync

When Rust IPC contracts change in `src-tauri`:

1. Update `src-tauri/tests/fixtures/ipc-inventory.json` and regenerate `src/bindings.ts` as described in `AGENTS.md` (never hand-edit `src/bindings.ts`).
2. Update the matching `case "<namespace>.<method>":` payload inside `dispatch()` in [`scripts/visual-audit.mjs`](../scripts/visual-audit.mjs).
3. Run `pnpm visual-audit -- --locales=uk --viewports=1024x720` and verify `0` console/page errors and expected `bodyTextLen` values across all routes.
