import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { generateVisualReviewHtml } from "./visual-audit-html.mjs"

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, "..")
const DEFAULT_OUT_DIR = resolve(tmpdir(), "ingot-visual-audit")
const DEFAULT_PORT = 1425

const DEFAULT_LOCALES = ["uk", "fr", "de", "ru"]
const DEFAULT_VIEWPORTS = [
	{ w: 360, h: 740, name: "360x740" },
	{ w: 800, h: 600, name: "800x600" },
	{ w: 1024, h: 720, name: "1024x720" },
	{ w: 1280, h: 800, name: "1280x800" },
]

const VALID_NAV_VARIANTS = new Set(["capsule", "sonoma", "rail", "sequoia"])
const VALID_THEMES = new Set(["purple", "dark", "light", "custom"])
const VALID_SCENARIOS = new Set(["populated", "showcase", "empty", "onboarding", "all"])

const PEER_LONG_ID = "peer-ed25519-0123456789abcdef0123456789abcdef0123456789abcdef"

const ROUTES = [
	{ id: "play", path: "/" },
	{ id: "instances-new", path: "/instances/new" },
	{ id: "inst-mods-running", path: "/instances/inst-long/mods" },
	{ id: "inst-mods-stopped", path: "/instances/inst-forge/mods" },
	{ id: "inst-logs", path: "/instances/inst-long/logs" },
	{ id: "inst-worlds", path: "/instances/inst-long/worlds" },
	{ id: "inst-settings-running", path: "/instances/inst-long/settings" },
	{ id: "inst-settings-stopped", path: "/instances/inst-forge/settings" },
	{ id: "inst-version", path: "/instances/inst-forge/version" },
	{ id: "inst-export", path: "/instances/inst-long/export" },
	{ id: "servers", path: "/servers" },
	{ id: "srv-overview", path: "/servers?server=srv-paper&tab=overview" },
	{ id: "srv-console", path: "/servers?server=srv-paper&tab=console" },
	{ id: "srv-players", path: "/servers?server=srv-paper&tab=players" },
	{ id: "srv-map", path: "/servers?server=srv-paper&tab=map" },
	{ id: "srv-plugins", path: "/servers?server=srv-paper&tab=plugins" },
	{ id: "srv-settings", path: "/servers?server=srv-paper&tab=settings" },
	{ id: "srv-bedrock-packs", path: "/servers?server=srv-bedrock&tab=plugins" },
	{ id: "srv-remote", path: `/servers?source=remote&peer=${PEER_LONG_ID}&server=srv-paper` },
	{ id: "servers-new", path: "/servers/new" },
	{ id: "modpacks", path: "/modpacks" },
	{ id: "modpack-detail", path: "/modpacks/modrinth/mp-long" },
	{ id: "worlds", path: "/worlds" },
	{ id: "screenshots", path: "/screenshots" },
	{ id: "news", path: "/news" },
	{ id: "skins", path: "/skins" },
	{ id: "accounts-add", path: "/accounts/add" },
	{ id: "settings", path: "/settings" },
	{ id: "settings-appearance", path: "/settings/appearance" },
	{ id: "settings-game", path: "/settings/game" },
	{ id: "settings-accounts", path: "/settings/accounts" },
	{ id: "settings-remote", path: "/settings/remote" },
	{ id: "settings-language", path: "/settings/language" },
	{ id: "ui-test", path: "/ui-test" },
]

const EMPTY_ROUTES = [
	{ id: "empty-play", path: "/" },
	{ id: "empty-inst-mods", path: "/instances/inst-empty/mods" },
	{ id: "empty-inst-worlds", path: "/instances/inst-empty/worlds" },
	{ id: "empty-servers", path: "/servers" },
	{ id: "empty-modpacks", path: "/modpacks" },
	{ id: "empty-worlds", path: "/worlds" },
	{ id: "empty-screenshots", path: "/screenshots" },
	{ id: "empty-settings-remote", path: "/settings/remote" },
]

const SCROLL_MID_ROUTE_IDS = new Set([
	"inst-settings-stopped",
	"inst-export",
	"srv-overview",
	"srv-settings",
	"settings",
	"settings-appearance",
	"settings-game",
	"settings-remote",
	"ui-test",
])

const wait = (ms) => {
	return new Promise((resolveTimer) => {
		setTimeout(resolveTimer, ms)
	})
}

const parseViewports = (raw) => {
	return raw
		.split(",")
		.map((part) => {
			return part.trim()
		})
		.filter(Boolean)
		.map((entry) => {
			const [wRaw, hRaw] = entry.split("x")
			const w = Number(wRaw)
			const h = Number(hRaw)
			if (!Number.isFinite(w) || !Number.isFinite(h) || w < 200 || h < 200) {
				throw new Error(`Invalid viewport "${entry}". Expected WIDTHxHEIGHT (e.g. 360x740).`)
			}
			return { w, h, name: `${w}x${h}` }
		})
}

const parseArgs = () => {
	const args = process.argv.slice(2)
	const opts = {
		locales: [...DEFAULT_LOCALES],
		viewports: [...DEFAULT_VIEWPORTS],
		navVariant: "capsule",
		theme: "purple",
		scenario: "populated",
		routeFilter: null,
		outDir: DEFAULT_OUT_DIR,
		tag: "audit",
		port: DEFAULT_PORT,
		baseUrl: null,
		browserPath: process.env.CHROME_PATH || null,
		shotAll: false,
		maxShots: 200,
		scrollMid: false,
		skipOverlays: false,
		includeErrors: false,
		buildFirst: false,
		htmlPath: null,
		compareDir: null,
		failOnIssues: false,
		listViews: false,
	}

	for (const arg of args) {
		if (arg === "--") {
			continue
		}
		if (arg === "--list-views") {
			opts.listViews = true
		} else if (arg === "--shot-all") {
			opts.shotAll = true
		} else if (arg === "--scroll-mid") {
			opts.scrollMid = true
		} else if (arg === "--skip-overlays") {
			opts.skipOverlays = true
		} else if (arg === "--include-errors") {
			opts.includeErrors = true
		} else if (arg === "--build") {
			opts.buildFirst = true
		} else if (arg === "--skip-build") {
			opts.buildFirst = false
		} else if (arg === "--html") {
			opts.htmlPath = true
		} else if (arg.startsWith("--html=")) {
			opts.htmlPath = resolve(arg.slice("--html=".length))
		} else if (arg.startsWith("--compare=")) {
			opts.compareDir = resolve(arg.slice("--compare=".length))
		} else if (arg === "--fail-on-issues") {
			opts.failOnIssues = true
		} else if (arg.startsWith("--locales=")) {
			opts.locales = arg.slice("--locales=".length).split(",").filter(Boolean)
		} else if (arg.startsWith("--viewports=")) {
			opts.viewports = parseViewports(arg.slice("--viewports=".length))
		} else if (arg.startsWith("--nav=")) {
			const val = arg.slice("--nav=".length)
			if (!VALID_NAV_VARIANTS.has(val)) {
				throw new Error(`Invalid --nav="${val}". Expected one of: capsule, sonoma, rail, sequoia.`)
			}
			opts.navVariant = val
		} else if (arg.startsWith("--theme=")) {
			const val = arg.slice("--theme=".length)
			if (!VALID_THEMES.has(val)) {
				throw new Error(`Invalid --theme="${val}". Expected one of: purple, dark, light, custom.`)
			}
			opts.theme = val
		} else if (arg.startsWith("--scenario=")) {
			const val = arg.slice("--scenario=".length)
			if (!VALID_SCENARIOS.has(val)) {
				throw new Error(
					`Invalid --scenario="${val}". Expected one of: populated, showcase, empty, onboarding, all.`,
				)
			}
			opts.scenario = val
		} else if (arg.startsWith("--routes=")) {
			opts.routeFilter = new Set(arg.slice("--routes=".length).split(",").filter(Boolean))
		} else if (arg.startsWith("--out-dir=")) {
			opts.outDir = resolve(arg.slice("--out-dir=".length))
		} else if (arg.startsWith("--tag=")) {
			opts.tag = arg.slice("--tag=".length)
		} else if (arg.startsWith("--port=")) {
			const port = Number(arg.slice("--port=".length))
			if (!Number.isInteger(port) || port < 1 || port > 65535) {
				throw new Error(`Invalid --port="${arg.slice("--port=".length)}".`)
			}
			opts.port = port
		} else if (arg.startsWith("--base-url=")) {
			opts.baseUrl = arg.slice("--base-url=".length).replace(/\/+$/, "")
		} else if (arg.startsWith("--browser=")) {
			opts.browserPath = arg.slice("--browser=".length)
		} else if (arg.startsWith("--max-shots=")) {
			opts.maxShots = Number(arg.slice("--max-shots=".length))
		} else {
			throw new Error(`Unknown option: ${arg}`)
		}
	}

	return opts
}

const detectBrowserExecutable = (overridePath) => {
	if (overridePath) {
		if (!existsSync(overridePath)) {
			throw new Error(`Browser executable not found at "${overridePath}".`)
		}
		return overridePath
	}

	const candidates = [
		// Windows
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
		// macOS
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
		"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		// Linux
		"/usr/bin/google-chrome",
		"/usr/bin/google-chrome-stable",
		"/usr/bin/chromium",
		"/usr/bin/chromium-browser",
		"/usr/bin/microsoft-edge",
	]

	for (const candidate of candidates) {
		if (existsSync(candidate)) {
			return candidate
		}
	}

	throw new Error(
		"No Chromium-based browser found. Install Chrome/Chromium/Edge or pass --browser=/path/to/chrome (or set CHROME_PATH).",
	)
}

const waitForHttp = async (url, timeoutMs = 20000) => {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		try {
			const res = await fetch(url)
			if (res.ok) {
				return
			}
		} catch {
			// retry until server is listening
		}
		await wait(200)
	}
	throw new Error(`Timed out waiting for ${url}`)
}

const startPreviewServer = async (baseUrl, port) => {
	try {
		const res = await fetch(baseUrl)
		if (res.ok) {
			return null
		}
	} catch {
		// start our own vite preview instance
	}

	const distIndex = resolve(REPO_ROOT, "dist", "index.html")
	if (!existsSync(distIndex)) {
		throw new Error(
			'Built frontend bundle not found at dist/index.html. Run "pnpm run build" first (or pass --base-url=...).',
		)
	}

	const isWindows = process.platform === "win32"
	const command = isWindows ? "cmd.exe" : "pnpm"
	const commandArgs = isWindows
		? [
				"/c",
				"pnpm",
				"exec",
				"vite",
				"preview",
				"--port",
				String(port),
				"--strictPort",
				"--host",
				"127.0.0.1",
			]
		: ["exec", "vite", "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"]

	const proc = spawn(command, commandArgs, {
		cwd: REPO_ROOT,
		stdio: ["ignore", "pipe", "pipe"],
	})
	proc.stdout.on("data", () => {})
	proc.stderr.on("data", () => {})
	await waitForHttp(baseUrl)
	return proc
}

const stopChildProcess = (proc) => {
	if (!proc || proc.killed) {
		return
	}
	if (process.platform === "win32") {
		try {
			spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" })
		} catch {
			// ignore teardown error
		}
		return
	}
	try {
		proc.kill("SIGTERM")
	} catch {
		// ignore teardown error
	}
}

const startBrowser = async (executablePath) => {
	const proc = spawn(
		executablePath,
		[
			"--headless=new",
			"--remote-debugging-port=0",
			"--disable-gpu",
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--disable-background-timer-throttling",
			"--disable-renderer-backgrounding",
			"--disable-features=TranslateUI",
			"--mute-audio",
			"--window-size=1280,800",
			"about:blank",
		],
		{ stdio: ["ignore", "ignore", "pipe"] },
	)

	const wsUrl = await new Promise((resolveUrl, rejectUrl) => {
		let stderrBuf = ""
		const timer = setTimeout(() => {
			rejectUrl(new Error("Timed out waiting for Chrome DevTools WebSocket URL"))
		}, 15000)

		proc.stderr.on("data", (chunk) => {
			stderrBuf += chunk.toString()
			const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
			if (match) {
				clearTimeout(timer)
				resolveUrl(match[1])
			}
		})

		proc.on("exit", (code) => {
			clearTimeout(timer)
			rejectUrl(new Error(`Browser exited early with code ${code}: ${stderrBuf}`))
		})
	})

	return { proc, wsUrl }
}

class CdpClient {
	constructor(wsUrl) {
		this.ws = new WebSocket(wsUrl)
		this.nextId = 1
		this.pending = new Map()
		this.eventHandlers = new Map()
		this.ready = new Promise((resolveOpen, rejectOpen) => {
			this.ws.addEventListener("open", () => {
				resolveOpen()
			})
			this.ws.addEventListener("error", (event) => {
				rejectOpen(event)
			})
		})
		this.ws.addEventListener("message", (event) => {
			const msg = JSON.parse(String(event.data))
			if (typeof msg.id === "number") {
				const slot = this.pending.get(msg.id)
				if (slot) {
					this.pending.delete(msg.id)
					if (msg.error) {
						slot.reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? "")})`))
					} else {
						slot.resolve(msg.result)
					}
				}
			} else if (msg.method) {
				const handlers = this.eventHandlers.get(msg.method)
				if (handlers) {
					for (const handler of handlers) {
						handler(msg.params)
					}
				}
			}
		})
	}

	on(method, handler) {
		if (!this.eventHandlers.has(method)) {
			this.eventHandlers.set(method, [])
		}
		this.eventHandlers.get(method).push(handler)
	}

	async send(method, params = {}) {
		await this.ready
		const id = this.nextId++
		return new Promise((resolveMsg, rejectMsg) => {
			this.pending.set(id, { resolve: resolveMsg, reject: rejectMsg })
			this.ws.send(JSON.stringify({ id, method, params }))
		})
	}

	close() {
		try {
			this.ws.close()
		} catch {
			// ignore close errors
		}
	}
}

const buildInitScript = ({ locale, navVariant, theme, scenario }) => {
	const isEmpty = scenario === "empty"
	const isShowcase = scenario === "showcase"
	const onboardingCompleted = scenario !== "onboarding"

	return `(() => {
  const IS_EMPTY = ${JSON.stringify(isEmpty)};
  const IS_SHOWCASE = ${JSON.stringify(isShowcase)};
  const makeIcon = (from, to, inner) => "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="' + from + '"/><stop offset="1" stop-color="' + to + '"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/>' + inner + '</svg>');
  const TINY_SVG_ICON = makeIcon("#6d28d9", "#4c1d95", '<path d="M16 44L32 16l16 28H16z" fill="#e9d5ff"/>');
  const ICONS = {
    fabric: makeIcon("#f59e0b", "#b45309", '<rect x="18" y="20" width="28" height="24" rx="4" fill="#fef3c7" opacity="0.95"/><rect x="24" y="26" width="16" height="4" rx="2" fill="#b45309"/><rect x="24" y="34" width="10" height="4" rx="2" fill="#d97706"/>'),
    atm: makeIcon("#7c3aed", "#4f46e5", '<polygon points="32,12 50,24 50,40 32,52 14,40 14,24" fill="#ede9fe" opacity="0.95"/><polygon points="32,20 42,27 42,37 32,44 22,37 22,27" fill="#6d28d9"/>'),
    horizon: makeIcon("#ec4899", "#9d174d", '<circle cx="32" cy="30" r="12" fill="#fce7f3"/><rect x="12" y="36" width="40" height="10" rx="5" fill="#500724" opacity="0.7"/><rect x="18" y="42" width="28" height="4" rx="2" fill="#fbcfe8" opacity="0.8"/>'),
    create: makeIcon("#d97706", "#78350f", '<circle cx="32" cy="32" r="15" fill="none" stroke="#fef3c7" stroke-width="5"/><circle cx="32" cy="32" r="5" fill="#fef3c7"/><path d="M32 12v6M32 46v6M12 32h6M46 32h6M18 18l4 4M42 42l4 4M46 18l-4 4M22 42l-4 4" stroke="#fef3c7" stroke-width="4" stroke-linecap="round"/>'),
    vanilla: makeIcon("#16a34a", "#14532d", '<rect x="14" y="16" width="36" height="32" rx="4" fill="#78350f"/><rect x="14" y="16" width="36" height="12" rx="4" fill="#4ade80"/><path d="M14 26h8v4h6v-3h8v5h6v-4h8" fill="#4ade80"/>'),
    prominence: makeIcon("#4f46e5", "#1e1b4b", '<path d="M32 12l6 14 14 2-10 10 2 14-12-7-12 7 2-14-10-10 14-2z" fill="#e0e7ff"/>'),
    bettermc: makeIcon("#0891b2", "#164e63", '<path d="M16 42V22l16-8 16 8v20l-16 8-16-8z" fill="#cffafe" opacity="0.95"/><path d="M32 14v36M16 22l16 8 16-8" stroke="#0e7490" stroke-width="3" fill="none"/>'),
    rlcraft: makeIcon("#dc2626", "#7f1d1d", '<path d="M22 14h20l-4 14h8L26 52l4-18h-8z" fill="#fee2e2"/>'),
    paper: makeIcon("#0ea5e9", "#1d4ed8", '<path d="M16 32L46 14 38 50l-9-11-13-7z" fill="#e0f2fe"/><path d="M29 39L46 14" stroke="#1d4ed8" stroke-width="3"/>'),
    bedrock: makeIcon("#64748b", "#334155", '<rect x="16" y="16" width="14" height="14" rx="2" fill="#e2e8f0"/><rect x="34" y="16" width="14" height="14" rx="2" fill="#94a3b8"/><rect x="16" y="34" width="14" height="14" rx="2" fill="#94a3b8"/><rect x="34" y="34" width="14" height="14" rx="2" fill="#cbd5e1"/>'),
    purpur: makeIcon("#a855f7", "#581c87", '<rect x="18" y="18" width="28" height="28" rx="6" fill="#f3e8ff" opacity="0.95"/><rect x="26" y="26" width="12" height="12" rx="3" fill="#7e22ce"/>')
  };
  const TINY_WIDE_BANNER = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#3b0764"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="520" cy="90" r="64" fill="#c4b5fd" opacity="0.3"/><rect x="40" y="230" width="260" height="24" rx="6" fill="#f3e8ff" opacity="0.7"/></svg>');

  let cachedSkinUrl = null;
  const getSkinUrl = () => {
    if (cachedSkinUrl) return cachedSkinUrl;
    try {
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 64;
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#5b21b6";
        ctx.fillRect(0, 0, 64, 64);
        ctx.fillStyle = "#f5d0b5";
        ctx.fillRect(8, 8, 8, 8);
        ctx.fillStyle = "#312e81";
        ctx.fillRect(20, 20, 8, 12);
        cachedSkinUrl = c.toDataURL("image/png");
        return cachedSkinUrl;
      }
    } catch {}
    cachedSkinUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    return cachedSkinUrl;
  };

  try {
    const prefs = {
      state: {
        theme: ${JSON.stringify(theme)},
        navVariant: ${JSON.stringify(navVariant)},
        toastPosition: "bottom-right",
        language: ${JSON.stringify(locale)},
        showDeveloperPages: true,
        enableDevContextMenu: false,
        railExpanded: true,
        customTheme: {
          baseMode: "dark",
          radius: "lg",
          colors: {
            accent: "#8b5cf6",
            surface: "#181024",
            background: "#0f0a17",
            foreground: "#f5f3ff",
            border: "#3b2c59"
          }
        },
        launcherBehavior: "keepOpen",
        windowSettings: { fullscreen: false, width: 1280, height: 720 },
        syncSettings: {
          syncOptions: true,
          syncServers: true,
          syncResourcePacks: true,
          syncCommandHistory: false,
          syncCreativeHotbars: true
        },
        updateChannel: "stable",
        onboardingCompleted: ${JSON.stringify(onboardingCompleted)}
      },
      version: 0
    };
    window.localStorage.setItem("ingot-launcher-prefs", JSON.stringify(prefs));

    const now = Date.now();
    const notifications = IS_EMPTY ? [] : IS_SHOWCASE ? [
      {
        id: "notif-1",
        title: "Updated Fabulously Optimized",
        message: "Installed 3 mod updates for Minecraft 1.21.4 (Fabric).",
        level: "success",
        category: "download",
        createdAt: now - 3600 * 1000 * 2,
        read: false,
        action: { label: "View mods", route: "/instances/inst-long/mods" }
      },
      {
        id: "notif-2",
        title: "Friends Survival SMP backup completed",
        message: "Saved world snapshot (1.4 GB) without errors.",
        level: "info",
        category: "server",
        createdAt: now - 3600 * 1000 * 12,
        read: true,
        action: { label: "Open server", route: "/servers" }
      }
    ] : [
      {
        id: "notif-1",
        title: "Fabric 26.3 Ultra-Long Modpack Crash Diagnostic Report Instance Alpha crashed (exit code 1)",
        message: "[16:17:01] [Render thread/ERROR]: net.fabricmc.loader.impl.FormattedException: Mod resolution encountered an incompatible set of mods: yet_another_config_lib_v3-3.6.6+1.20.1-fabric.jar requires fabricloader >=0.16.10",
        level: "error",
        category: "instance",
        createdAt: now - 3600 * 1000 * 3,
        read: false,
        action: { label: "View Crash Diagnostics & Logs", route: "/instances/inst-long/logs" }
      },
      {
        id: "notif-2",
        title: "Server Synchronization Completed With Warnings On SurvivalRealmProductionEU01",
        message: "4 plugins checked, 2 updates available, companion plugin requires reload on Paper 1.21.4-build-189-experimental.",
        level: "warning",
        category: "server",
        createdAt: now - 3600 * 1000 * 12,
        read: false,
        action: { label: "Open Server Workspace", route: "/servers" }
      },
      {
        id: "notif-3",
        title: "Downloaded SuperLongUnbrokenArchiveName_v2.4.99-rc3+1.21.4-neoforge-hotfix.mrpack",
        message: "Installed 129 mods and 14 resource packs successfully (482.7 MB total).",
        level: "success",
        category: "download",
        createdAt: now - 3600 * 1000 * 24,
        read: false,
        action: { label: "Open Instance Mods", route: "/instances/inst-long/mods" }
      },
      {
        id: "notif-4",
        title: "Microsoft Authentication Session Refreshed For SuperLongPlayer1",
        message: "Your Xbox Live and Minecraft Services tokens were renewed automatically.",
        level: "info",
        category: "auth",
        createdAt: now - 3600 * 1000 * 48,
        read: true
      }
    ];
    window.localStorage.setItem("ingot-notifications", JSON.stringify({ state: { notifications }, version: 0 }));
  } catch (err) {
    console.warn("localStorage seed failed", err);
  }

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const longGroup = IS_SHOWCASE ? "Modpacks" : "Production Community Modpacks & Experimental Snapshots Collection";
  const longUnbroken = IS_SHOWCASE ? "All the Mods 10" : "MegaUltraSurvival_Hardcore_2026_Build_1234567890_FinalHotfixRC9";

  const INSTANCES = IS_EMPTY ? [] : [
    {
      id: "inst-long",
      name: IS_SHOWCASE ? "Fabulously Optimized" : "All The Fabric 26.3 Ultra-Long Performance & Shaders Edition (Community Testing)",
      gameVersion: "1.21.4",
      loader: "fabric",
      loaderVersion: IS_SHOWCASE ? "0.16.10" : "0.16.10-experimental-build.44",
      javaPath: "C:\\\\Program Files\\\\Eclipse Adoptium\\\\jdk-21.0.6.7-hotspot\\\\bin\\\\javaw.exe",
      memoryMinMb: 2048,
      memoryMaxMb: 6144,
      icon: IS_SHOWCASE ? ICONS.fabric : TINY_SVG_ICON,
      createdAt: nowMs - 86400000 * 40,
      lastPlayed: nowMs - 3600000 * 2,
      totalPlayTimeSeconds: 482910,
      jvmArgs: ["-XX:+UseG1GC", "-XX:+ParallelRefProcEnabled", "-XX:MaxGCPauseMillis=200", "-Dfml.ignoreInvalidMinecraftCertificates=true"],
      fullscreen: false,
      windowWidth: 1920,
      windowHeight: 1080,
      syncOptions: true,
      syncServers: true,
      syncResourcePacks: true,
      syncCommandHistory: false,
      syncCreativeHotbars: true,
      lastSyncedAt: nowMs - 1800000,
      group: longGroup,
      colorTag: "#8b5cf6"
    },
    {
      id: "inst-unbroken",
      name: longUnbroken,
      gameVersion: "1.21.1",
      loader: "neoforge",
      loaderVersion: IS_SHOWCASE ? "21.1.145" : "21.1.145-beta-nightly",
      javaPath: null,
      memoryMinMb: 1024,
      memoryMaxMb: 4096,
      icon: IS_SHOWCASE ? ICONS.atm : TINY_SVG_ICON,
      createdAt: nowMs - 86400000 * 15,
      lastPlayed: nowMs - 3600000 * 18,
      totalPlayTimeSeconds: 18400,
      jvmArgs: null,
      group: longGroup,
      colorTag: "#10b981"
    },
    {
      id: "inst-horizon",
      name: IS_SHOWCASE ? "Horizon Native" : "Horizon Native Experimental Nightly Build With Extended Graphics Pipeline",
      gameVersion: "1.21.4",
      loader: "horizon",
      loaderVersion: IS_SHOWCASE ? "v0.9.4" : "v0.9.4-nightly.20261228",
      javaPath: null,
      memoryMinMb: null,
      memoryMaxMb: null,
      icon: IS_SHOWCASE ? ICONS.horizon : null,
      createdAt: nowMs - 86400000 * 10,
      lastPlayed: nowMs - 86400000 * 3,
      totalPlayTimeSeconds: 5400,
      jvmArgs: null,
      group: IS_SHOWCASE ? "Runtimes" : "Nightly & Pre-Release Engines",
      colorTag: "#f59e0b"
    },
    {
      id: "inst-forge",
      name: IS_SHOWCASE ? "Create: Above and Beyond" : "Create: Above And Beyond With Extra Industrial Automation & Logistics Addons",
      gameVersion: "1.20.1",
      loader: "forge",
      loaderVersion: IS_SHOWCASE ? "47.3.12" : "47.3.12-experimental-extended",
      javaPath: "C:\\\\Program Files\\\\Java\\\\jdk-17.0.14+7\\\\bin\\\\javaw.exe",
      memoryMinMb: 2048,
      memoryMaxMb: 8192,
      icon: IS_SHOWCASE ? ICONS.create : TINY_SVG_ICON,
      createdAt: nowMs - 86400000 * 100,
      lastPlayed: nowMs - 86400000 * 14,
      totalPlayTimeSeconds: 981200,
      jvmArgs: ["-XX:+UseG1GC", "-XX:+UnlockExperimentalVMOptions"],
      group: longGroup,
      colorTag: "#ec4899"
    },
    {
      id: "inst-vanilla",
      name: IS_SHOWCASE ? "Vanilla 1.21.5" : "Vanilla Snapshot 25w14craftmine Testing Ground",
      gameVersion: IS_SHOWCASE ? "1.21.5" : "25w14craftmine",
      loader: "vanilla",
      loaderVersion: null,
      javaPath: null,
      memoryMinMb: 1024,
      memoryMaxMb: 2048,
      icon: IS_SHOWCASE ? ICONS.vanilla : null,
      createdAt: nowMs - 86400000 * 5,
      lastPlayed: IS_SHOWCASE ? nowMs - 86400000 * 7 : null,
      totalPlayTimeSeconds: IS_SHOWCASE ? 14200 : 0,
      jvmArgs: null,
      group: null,
      colorTag: null
    }
  ];

  const EMPTY_INSTANCE_STUB = {
    id: "inst-empty",
    name: "Empty Instance",
    gameVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.10",
    javaPath: null,
    memoryMinMb: 1024,
    memoryMaxMb: 4096,
    icon: null,
    createdAt: nowMs - 86400000,
    lastPlayed: null,
    totalPlayTimeSeconds: 0,
    jvmArgs: null,
    group: null,
    colorTag: null
  };

  const RUNNING_INSTANCES = IS_EMPTY ? [] : [
    { instanceId: "inst-long", pid: 18432, startedAt: nowMs - 1420000 },
    { instanceId: "inst-unbroken", pid: 29104, startedAt: nowMs - 320000 }
  ];

  const CONTENT_MODS = [
    {
      fileName: "yet_another_config_lib_v3-3.6.6+1.20.1-fabric-ultra-long-hotfix-candidate.jar",
      category: "mod",
      state: "enabled",
      sizeBytes: 1843200,
      modifiedAt: nowSec - 86400 * 2,
      metadata: {
        name: "YetAnotherConfigLib (YACL) Extended Configuration Framework",
        modId: "yet_another_config_lib_v3",
        version: "3.6.6+1.21.4-fabric-nightly.20261229",
        description: "A builder-based configuration library for Minecraft mods featuring JSON5/TOML serialization, dynamic screens, validation, and localization support.",
        authors: ["isXander", "ContributorOneWithAVeryLongUsername", "ContributorTwo"],
        iconDataUrl: TINY_SVG_ICON,
        dependencies: [
          { id: "fabric-api", name: "Fabric API Core Modules", required: true },
          { id: "modmenu", name: "Mod Menu Integration", required: false }
        ]
      },
      origin: {
        kind: "tracked",
        source: "modrinth",
        projectId: "1eAoo2KR",
        projectSlug: "yacl",
        versionId: "v-yacl-1",
        versionNumber: "3.6.6+1.21.4-fabric",
        title: "YetAnotherConfigLib",
        iconUrl: TINY_SVG_ICON
      }
    },
    {
      fileName: "sodium-fabric-0.6.13+mc1.21.4-super-experimental-branch.jar",
      category: "mod",
      state: "enabled",
      sizeBytes: 1294336,
      modifiedAt: nowSec - 86400 * 5,
      metadata: {
        name: "Sodium Next-Gen Rendering Engine",
        modId: "sodium",
        version: "0.6.13+mc1.21.4",
        description: "Modern rendering engine and client-side optimization mod for Minecraft Java Edition.",
        authors: ["jellysquid3", "IMS212"],
        iconDataUrl: TINY_SVG_ICON,
        dependencies: [{ id: "missing-dep-example", name: "Indium Compatibility Shim Extended Edition", required: true }]
      },
      origin: {
        kind: "identified",
        source: "modrinth",
        project_id: "AANobbMI",
        project_slug: "sodium",
        version_id: "v-sod-1",
        version_number: "0.6.13+mc1.21.4",
        title: "Sodium",
        icon_url: TINY_SVG_ICON
      }
    },
    {
      fileName: "untracked_manually_copied_super_long_custom_patch_mod_2026_final_v99.jar.disabled",
      category: "mod",
      state: "disabled",
      sizeBytes: 512000,
      modifiedAt: nowSec - 86400 * 14,
      metadata: {
        name: "SuperLongManualPatchModWithoutSpacesOrBreaks_v99.0.1-build1234567890",
        modId: "manualpatch99",
        version: "99.0.1-build1234567890",
        description: "Manually placed local jar used to stress-test disabled state, unknown origin badge, and long unbroken identifier wrapping across viewports.",
        authors: ["LocalDeveloperWithExtremelyLongHandleName"],
        iconDataUrl: null,
        dependencies: []
      },
      origin: { kind: "unknown" }
    }
  ];

  const CONTENT_LIST_RESULT = IS_EMPTY
    ? { items: [], dependencyIssues: [] }
    : {
        items: CONTENT_MODS,
        dependencyIssues: [
          {
            modId: "sodium",
            modName: "Sodium Next-Gen Rendering Engine",
            missingDependencyId: "indium_compatibility_shim_extended_edition",
            disabled: false
          }
        ]
      };

  const UPDATES_RESULT = IS_EMPTY
    ? { updates: [], warnings: [] }
    : {
        updates: [
          {
            fileName: CONTENT_MODS[0].fileName,
            currentVersion: "3.6.6+1.21.4-fabric-nightly.20261229",
            latestVersion: "3.7.0+1.21.4-fabric-release-candidate-12",
            latestVersionId: "v-yacl-new",
            title: "YetAnotherConfigLib (YACL) Extended Configuration Framework",
            downloadUrl: "https://example.invalid/yacl.jar",
            newFileName: "yet_another_config_lib_v3-3.7.0+1.21.4-fabric-rc12.jar",
            channel: "beta",
            source: "modrinth",
            sha1: "0123456789abcdef0123456789abcdef01234567"
          }
        ],
        warnings: [
          "Could not check CurseForge metadata because upstream rate limit was reached (HTTP 429, retry after 60 seconds)."
        ]
      };

  const WORLDS = IS_EMPTY ? [] : [
    {
      folderName: "Survival_Realm_Season_04_MegaBase_Backup_20261229_Final",
      displayName: "Survival Season IV: The Grand Mountain Citadel & Automated Railway Network",
      instanceId: "inst-long",
      instanceName: INSTANCES[0].name,
      gameMode: "survival",
      isHardcore: true,
      seed: "-8492017492018472910",
      lastPlayed: nowMs - 3600000 * 5,
      sizeBytes: 2841928410,
      versionName: "1.21.4-fabric-0.16.10",
      icon: TINY_SVG_ICON,
      hasNether: true,
      hasTheEnd: true
    },
    {
      folderName: "CreativeTestingPlotWithoutSpaces_SuperLongFolderIdentifier_2026",
      displayName: "RedstoneComputerAndShadersBenchmarkWorld_v19",
      instanceId: "inst-unbroken",
      instanceName: INSTANCES[1].name,
      gameMode: "creative",
      isHardcore: false,
      seed: "1234567890123456789",
      lastPlayed: nowMs - 86400000 * 6,
      sizeBytes: 412890122,
      versionName: "1.21.1",
      icon: null,
      hasNether: true,
      hasTheEnd: false
    }
  ];

  const SCREENSHOTS = IS_EMPTY ? [] : [
    {
      id: "shot-1",
      instanceId: "inst-long",
      instanceName: INSTANCES[0].name,
      fileName: "2026-12-29_18.42.19_GrandMountainCitadel_ComplementaryUnbound_4K_HDR.png",
      filePath: "C:\\\\Users\\\\demo\\\\screenshots\\\\shot1.png",
      thumbnailPath: null,
      fileSizeBytes: 8942100,
      createdAt: nowMs - 3600000 * 8,
      modifiedAt: nowMs - 3600000 * 8
    },
    {
      id: "shot-2",
      instanceId: "inst-unbroken",
      instanceName: INSTANCES[1].name,
      fileName: "2026-12-28_09.11.03_superlongunbrokenscreenshotfilenameforlayouttesting.png",
      filePath: "C:\\\\Users\\\\demo\\\\screenshots\\\\shot2.png",
      thumbnailPath: null,
      fileSizeBytes: 4123000,
      createdAt: nowMs - 86400000 * 2,
      modifiedAt: nowMs - 86400000 * 2
    }
  ];

  const SERVERS = IS_EMPTY ? [] : [
    {
      id: "srv-paper",
      name: IS_SHOWCASE ? "Friends Survival SMP" : "European Community Survival SMP & Events Production Cluster (Paper 1.21.4)",
      core: "paper",
      gameVersion: "1.21.4",
      buildNumber: IS_SHOWCASE ? "189" : "189-experimental-hotfix",
      port: 25565,
      memoryMinMb: 2048,
      memoryMaxMb: 8192,
      icon: IS_SHOWCASE ? ICONS.paper : TINY_SVG_ICON,
      javaPath: "C:\\\\Program Files\\\\Eclipse Adoptium\\\\jdk-21\\\\bin\\\\java.exe",
      jvmArgs: ["-XX:+UseG1GC", "-XX:+AlwaysPreTouch"],
      autoStart: true,
      sleepEnabled: true,
      idleTimeoutSeconds: 900,
      internalPort: 25566,
      playitEnabled: true,
      playitSecretKey: "secret-redacted",
      createdAt: nowMs - 86400000 * 60,
      lastRunAt: nowMs - 60000
    },
    {
      id: "srv-bedrock",
      name: IS_SHOWCASE ? "Family Bedrock Realm" : "BedrockCrossplayFamilyRealm_LongUnbrokenServerNameForOverflowCheck",
      core: "bedrock",
      gameVersion: "1.21.130.28",
      buildNumber: "28",
      port: 19132,
      memoryMinMb: 512,
      memoryMaxMb: 2048,
      icon: IS_SHOWCASE ? ICONS.bedrock : null,
      javaPath: null,
      jvmArgs: null,
      autoStart: false,
      sleepEnabled: false,
      idleTimeoutSeconds: 300,
      internalPort: null,
      playitEnabled: false,
      playitSecretKey: null,
      createdAt: nowMs - 86400000 * 12,
      lastRunAt: nowMs - 86400000
    },
    {
      id: "srv-purpur",
      name: IS_SHOWCASE ? "Weekend Anarchy" : "Anarchy Weekend Testing Node (Sleeping)",
      core: "purpur",
      gameVersion: "1.21.1",
      buildNumber: "2320",
      port: 25567,
      memoryMinMb: 1024,
      memoryMaxMb: 4096,
      icon: IS_SHOWCASE ? ICONS.purpur : null,
      javaPath: null,
      jvmArgs: null,
      autoStart: false,
      sleepEnabled: true,
      idleTimeoutSeconds: 600,
      internalPort: 25568,
      playitEnabled: false,
      playitSecretKey: null,
      createdAt: nowMs - 86400000 * 30,
      lastRunAt: nowMs - 3600000 * 5
    }
  ];

  const RUNNING_SERVERS = IS_EMPTY ? [] : [
    { serverId: "srv-paper", pid: 44120, port: 25565, uptimeSeconds: 18421, status: "running" },
    { serverId: "srv-bedrock", pid: 55210, port: 19132, uptimeSeconds: 912, status: "running" },
    { serverId: "srv-purpur", pid: 0, port: 25567, uptimeSeconds: 0, status: "sleeping" }
  ];

  const ACCOUNTS = IS_SHOWCASE ? [
    { id: "acc-ms", accountType: "microsoft", username: "0dean", uuid: "12345678-1234-4234-8234-1234567890ab", skinUrl: null, isActive: true, createdAt: nowMs - 86400000 * 90 },
    { id: "acc-ely", accountType: "ely", username: "AlexBuilder", uuid: "22345678-1234-4234-8234-1234567890cd", skinUrl: null, isActive: false, createdAt: nowMs - 86400000 * 30 },
    { id: "acc-off", accountType: "offline", username: "LocalDev", uuid: "32345678-1234-4234-8234-1234567890ef", skinUrl: null, isActive: false, createdAt: nowMs - 86400000 * 10 }
  ] : [
    { id: "acc-ms", accountType: "microsoft", username: "SuperLongPlayer1", uuid: "12345678-1234-4234-8234-1234567890ab", skinUrl: "https://example.invalid/skin1.png", isActive: true, createdAt: nowMs - 86400000 * 90 },
    { id: "acc-ely", accountType: "ely", username: "ElyByTesterName2", uuid: "22345678-1234-4234-8234-1234567890cd", skinUrl: "https://example.invalid/skin2.png", isActive: false, createdAt: nowMs - 86400000 * 30 },
    { id: "acc-off", accountType: "offline", username: "OfflineDevBench", uuid: "32345678-1234-4234-8234-1234567890ef", skinUrl: null, isActive: false, createdAt: nowMs - 86400000 * 10 }
  ];

  const REMOTE_PEERS = IS_EMPTY ? [] : IS_SHOWCASE ? [
    {
      peerId: "peer-ed25519-7a9c4e1b08d2f6a3c5e7b9d1f3a5c7e9b1d3f5a7",
      displayName: "MacBook Pro",
      pairedAtUnixMs: nowMs - 86400000 * 15,
      lastContactUnixMs: nowMs - 120000,
      grants: [
        { serverId: "srv-paper", level: "admin" },
        { serverId: "srv-bedrock", level: "operate" }
      ],
      lastKnownAddresses: ["192.168.1.42:49152"],
      manualAddresses: []
    },
    {
      peerId: "peer-ed25519-3f81d2a0c4b6e8f0a2c4e6b8d0f2a4c6e8b0d2f4",
      displayName: "Home Server",
      pairedAtUnixMs: nowMs - 86400000 * 4,
      lastContactUnixMs: nowMs - 3600000 * 2,
      grants: [{ serverId: "srv-paper", level: "view" }],
      lastKnownAddresses: ["192.168.1.18:49152"],
      manualAddresses: []
    }
  ] : [
    {
      peerId: "peer-ed25519-0123456789abcdef0123456789abcdef0123456789abcdef",
      displayName: "Denys MacBook Pro 16-inch Workstation (Home Office Secondary Controller)",
      pairedAtUnixMs: nowMs - 86400000 * 15,
      lastContactUnixMs: nowMs - 120000,
      grants: [
        { serverId: "srv-paper", level: "admin" },
        { serverId: "srv-bedrock", level: "operate" },
        { serverId: "srv-purpur", level: "view" }
      ],
      lastKnownAddresses: ["192.168.1.42:49152", "[fe80::1c2b:3d4e:5f6a:7b8c]:49152"],
      manualAddresses: ["controller.internal.example.org:49152"]
    },
    {
      peerId: "peer-unbroken-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      displayName: "FieldLaptopWithoutSpacesForNarrowLayoutTesting2026",
      pairedAtUnixMs: nowMs - 86400000 * 4,
      lastContactUnixMs: null,
      grants: [{ serverId: "srv-paper", level: "none" }],
      lastKnownAddresses: [],
      manualAddresses: []
    }
  ];

  const REMOTE_SETTINGS = {
    hostState: { status: IS_EMPTY ? "disabled" : "listening" },
    hostEnabled: !IS_EMPTY,
    requestedMode: IS_EMPTY ? "lanOnly" : "internet",
    effectiveMode: IS_EMPTY ? null : "internet",
    lanScope: "localInterfaces",
    lanDiscoveryActive: !IS_EMPTY,
    localListenAddresses: IS_EMPTY ? [] : ["192.168.1.105:49150", "[2001:db8:85a3:8d3:1319:8a2e:370:7348]:49150"],
    customRelayUrl: IS_EMPTY ? null : IS_SHOWCASE ? "wss://relay.ingot.0dean.me/v2" : "wss://relay-eu-central-production-01.ingot-launcher.example.org/v2/tunnel",
    relayPolicy: IS_EMPTY ? "disabled" : "customOnly",
    localPeerId: "local-ed25519-fedcba9876543210fedcba9876543210fedcba9876543210",
    internetSupported: true,
    publicInternetSupported: true,
    customRelaySupported: true,
    internetGatedReason: null,
    hostingSupported: true,
    activeInboundSessions: IS_EMPTY ? 0 : 2,
    activeOutboundSessions: IS_EMPTY ? 0 : 1,
    pairingActive: !IS_EMPTY
  };

  const REMOTE_TRUST = {
    grantRevision: "rev-000000000042-abcdef",
    localPeerId: REMOTE_SETTINGS.localPeerId,
    peers: REMOTE_PEERS,
    pendingPairing: IS_EMPTY ? null : {
      attemptId: "pair-attempt-0123456789",
      peerId: "peer-new-9999888877776666555544443333222211110000aaaabbbb",
      displayName: "Mobile Pixel 9 Pro Remote Controller (Wi-Fi)",
      expiresAtUnixMs: nowMs + 180000,
      localConfirmed: false,
      peerAcknowledged: true
    }
  };

  const REMOTE_UNRESOLVED = (IS_EMPTY || IS_SHOWCASE) ? [] : [
    {
      peerId: REMOTE_PEERS[1].peerId,
      operationId: "op-cmd-111222333444555666",
      serverId: "srv-bedrock",
      actionCategory: "consoleCommand",
      status: { kind: "uncertain" },
      outcomeDetail: null,
      issuedAtUnixMs: nowMs - 1200000,
      createdAtUnixMs: nowMs - 1200000,
      expiresAtUnixMs: nowMs - 900000,
      updatedAtUnixMs: nowMs - 850000
    }
  ];

  const REMOTE_AUDIT = IS_EMPTY ? { entries: [], nextCursor: null, totalRetained: 0 } : {
    entries: [
      { id: "aud-1", timestampUnixMs: nowMs - 30000, lastSeenUnixMs: nowMs - 5000, peerId: REMOTE_PEERS[0].peerId, serverId: "srv-paper", operationId: "op-1", actionCategory: "consoleCommand", outcome: "succeeded", repeatCount: 14 },
      { id: "aud-2", timestampUnixMs: nowMs - 180000, lastSeenUnixMs: nowMs - 180000, peerId: REMOTE_PEERS[0].peerId, serverId: "srv-paper", operationId: "op-2", actionCategory: "restart", outcome: "partial", repeatCount: 1 },
      { id: "aud-3", timestampUnixMs: nowMs - 360000, lastSeenUnixMs: nowMs - 360000, peerId: REMOTE_PEERS[1].peerId, serverId: "srv-bedrock", operationId: "op-3", actionCategory: "playerAdmin", outcome: "denied", repeatCount: 3 }
    ],
    nextCursor: "cursor-next-page-01",
    totalRetained: 128
  };

  const SHOWCASE_MODPACKS = [
    { id: "mp-long", source: "modrinth", slug: "prominence-2-rpg", title: "Prominence II: Hasturian Era", description: "Story-driven RPG modpack with custom bosses, talent trees, dungeons, and tuned shaders.", author: "ElocinDev", iconUrl: ICONS.prominence, downloads: 14829310, follows: 84210, categories: ["adventure", "magic", "rpg"], latestVersion: "v3.9.12", gameVersions: ["1.21.4", "1.21.1"], loaders: ["fabric"], websiteUrl: "https://modrinth.com/modpack/prominence-2-rpg" },
    { id: "mp-1", source: "curseforge", slug: "all-the-mods-10", title: "All the Mods 10", description: "Kitchen-sink modpack blending tech, magic, exploration, and hundreds of quests.", author: "ATMTeam", iconUrl: ICONS.atm, downloads: 12410200, follows: 72100, categories: ["tech", "magic", "quests"], latestVersion: "v2.34", gameVersions: ["1.21.1"], loaders: ["neoforge"], websiteUrl: "https://www.curseforge.com/minecraft/modpacks/all-the-mods-10" },
    { id: "mp-2", source: "modrinth", slug: "fabulously-optimized", title: "Fabulously Optimized", description: "Lightweight Fabric pack focused on FPS boosts, shaders, and OptiFine feature parity.", author: "robotkoer", iconUrl: ICONS.fabric, downloads: 11205400, follows: 68940, categories: ["optimization", "lightweight"], latestVersion: "6.2.1", gameVersions: ["1.21.4", "1.21.1"], loaders: ["fabric"], websiteUrl: "https://modrinth.com/modpack/fabulously-optimized" },
    { id: "mp-3", source: "curseforge", slug: "better-mc-fabric", title: "Better MC [FABRIC]", description: "Vanilla-plus expansion adding new biomes, dimensions, structures, and quality-of-life tweaks.", author: "LunaPixelStudios", iconUrl: ICONS.bettermc, downloads: 9840120, follows: 54320, categories: ["adventure", "vanilla+"], latestVersion: "v32.5", gameVersions: ["1.21.1", "1.20.1"], loaders: ["fabric"], websiteUrl: "https://www.curseforge.com/minecraft/modpacks/better-mc-fabric" },
    { id: "mp-4", source: "modrinth", slug: "create-astral", title: "Create: Astral", description: "Space-age progression built around Create automation, trains, and off-world factories.", author: "Laskyy", iconUrl: ICONS.create, downloads: 6420800, follows: 41800, categories: ["tech", "automation"], latestVersion: "v2.1.4", gameVersions: ["1.20.1"], loaders: ["fabric"], websiteUrl: "https://modrinth.com/modpack/create-astral" },
    { id: "mp-5", source: "curseforge", slug: "rlcraft", title: "RLCraft", description: "Hardcore survival overhaul with dragons, thirst, temperature, and unforgiving combat.", author: "Shivaxi", iconUrl: ICONS.rlcraft, downloads: 18910500, follows: 96400, categories: ["hardcore", "combat"], latestVersion: "v2.9.3", gameVersions: ["1.12.2"], loaders: ["forge"], websiteUrl: "https://www.curseforge.com/minecraft/modpacks/rlcraft" }
  ];

  const MODPACK_ITEMS = IS_EMPTY ? [] : IS_SHOWCASE
    ? SHOWCASE_MODPACKS.map((p, i) => ({
        ...p,
        projectType: "modpack",
        dateModified: new Date(nowMs - i * 86400000).toISOString()
      }))
    : Array.from({ length: 6 }, (_, i) => ({
    id: i === 0 ? "mp-long" : "mp-" + i,
    source: i % 2 === 0 ? "modrinth" : "curseforge",
    projectType: "modpack",
    slug: "super-long-modpack-slug-example-" + i,
    title: i === 0
      ? "Prominence II: Hasturian Era — Ultra-Extended Performance & Questing Edition"
      : "Modpack #" + (i + 1) + " With Extended Name, Shaders & Automation Pack",
    description: "A massive RPG and technical automation modpack featuring custom dimensions, bosses, shaders, quest lines, and long localized descriptions.",
    author: "CreatorWithAReallyLongOrganizationName_" + i,
    iconUrl: TINY_SVG_ICON,
    downloads: 14829310 - i * 910200,
    follows: 84210 - i * 4120,
    categories: ["adventure", "magic", "technology", "optimization"],
    latestVersion: "v3.9.12+mc1.21.4-hf2",
    gameVersions: ["1.21.4", "1.21.1", "1.20.1", "1.19.4"],
    loaders: ["fabric", "neoforge", "quilt"],
    websiteUrl: "https://modrinth.com/modpack/example",
    dateModified: new Date(nowMs - i * 86400000).toISOString()
  }));

  const NEWS_FEED = IS_EMPTY ? { articles: [], patchNotes: [] } : {
    articles: [
      {
        id: "art-1",
        title: "Minecraft Java Edition 1.21.5 Spring To Life Feature Drop — Complete Patch Notes & Community Highlights",
        tag: "Java & Bedrock Announcement",
        category: "News",
        date: new Date(nowMs - 86400000).toISOString(),
        text: "Explore brand new biome ambient features, falling leaves, firefly bushes, warm and cold mob variants, and extensive technical updates.",
        imageUrl: TINY_WIDE_BANNER,
        readMoreUrl: "https://www.minecraft.net/article/example",
        newsTypes: ["News", "Java", "Bedrock"]
      }
    ],
    patchNotes: [
      {
        id: "pn-1",
        title: "Minecraft 25w14craftmine — Experimental April Snapshot Build Notes",
        version: "25w14craftmine-experimental",
        patchType: "snapshot",
        date: new Date(nowMs - 86400000 * 2).toISOString(),
        shortText: "Added unlockable mines, procedural modifier upgrades, and updated rendering pipeline.",
        imageUrl: TINY_WIDE_BANNER,
        contentPath: "patch/25w14craftmine.json"
      }
    ]
  };

  const VERSION_TX_STATUS = {
    phase: "rollbackFailed",
    isIncomplete: true,
    canRecover: true,
    backup: {
      fromGameVersion: "1.21.1",
      fromLoader: "fabric",
      toGameVersion: "1.21.4",
      toLoader: "fabric",
      createdAt: nowMs - 3600000 * 6,
      worldsBackedUp: true,
      bytes: 1942819200
    },
    error: "Failed to restore mods/yet_another_config_lib_v3-3.6.6+1.20.1-fabric-ultra-long-hotfix-candidate.jar: file is currently locked by another process."
  };

  const VERSION_PLAN = {
    targetKind: "instance",
    targetId: "inst-forge",
    fromGameVersion: "1.20.1",
    fromLoader: "forge",
    fromLoaderVersion: "47.3.12",
    toGameVersion: "1.21.1",
    toLoader: "neoforge",
    toLoaderVersion: "21.1.145",
    downgrade: false,
    items: [
      {
        kind: "mod",
        folder: "mods",
        fileName: CONTENT_MODS[0].fileName,
        title: CONTENT_MODS[0].metadata.name,
        iconUrl: TINY_SVG_ICON,
        pageUrl: "https://modrinth.com/mod/yacl",
        source: "modrinth",
        projectId: "1eAoo2KR",
        currentVersion: "3.6.6+1.20.1",
        target: { versionId: "v-nf-1", versionNumber: "3.6.2+1.21.1-neoforge", fileName: "yacl-3.6.2+1.21.1-neoforge.jar", url: "https://example.invalid/y.jar", sha1: null, sha256: null, bytes: 1800000 },
        status: "update",
        action: "update",
        actions: ["update", "keep", "disable"],
        note: "Switches loader from Forge to NeoForge."
      },
      {
        kind: "mod",
        folder: "mods",
        fileName: CONTENT_MODS[1].fileName,
        title: CONTENT_MODS[1].metadata.name,
        iconUrl: TINY_SVG_ICON,
        pageUrl: null,
        source: "modrinth",
        projectId: "AANobbMI",
        currentVersion: "0.6.13",
        target: null,
        status: "conflict",
        action: "disable",
        actions: ["disable", "keep"],
        note: "Incompatible with NeoForge 21.1.145."
      }
    ],
    worlds: WORLDS.length > 0 ? [{ folderName: WORLDS[0].folderName, bytes: 2841928410 }] : []
  };

  const PLAYERS_KNOWN = IS_SHOWCASE ? [
    { name: "0dean", uuid: "12345678-1234-4234-8234-1234567890ab", online: true, lastSeen: nowMs },
    { name: "Maxime", uuid: "abcdef01-2345-4678-89ab-cdef01234567", online: true, lastSeen: nowMs },
    { name: "Kira", uuid: "fedcba98-7654-4321-8765-432109876543", online: false, lastSeen: nowMs - 86400000 * 4 }
  ] : [
    { name: "SuperLongPlayer1", uuid: "12345678-1234-4234-8234-1234567890ab", online: true, lastSeen: nowMs },
    { name: "BuilderMaxime999", uuid: "abcdef01-2345-4678-89ab-cdef01234567", online: true, lastSeen: nowMs },
    { name: "OfflineVeterano1", uuid: "fedcba98-7654-4321-8765-432109876543", online: false, lastSeen: nowMs - 86400000 * 4 }
  ];

  const PLAYER_DETAILS = {
    name: IS_SHOWCASE ? "0dean" : "SuperLongPlayer1",
    uuid: "12345678-1234-4234-8234-1234567890ab",
    online: true,
    health: 18,
    maxHealth: 20,
    absorption: 4,
    food: 19,
    saturation: 5,
    xpLevel: 142,
    xpProgress: 0.72,
    gamemode: "survival",
    x: 12489.5,
    y: 72.0,
    z: -8412.25,
    yaw: 134.2,
    dimension: "minecraft:overworld",
    air: 300,
    onFire: false,
    selectedSlot: 0,
    inventory: [
      { slot: 0, id: "minecraft:netherite_pickaxe", count: 1, customName: "Worldbreaker Mega Efficiency Excavation Tool", enchanted: true, enchantments: [{ id: "minecraft:efficiency", level: 5 }], lore: ["Forged in the Deep Dark"], damage: 120, maxDamage: 2031 }
    ],
    head: null, chest: null, legs: null, feet: null, offhand: null, enderItems: [],
    effects: [{ id: "minecraft:haste", amplifier: 1, duration: 3600 }],
    lastSeen: nowMs
  };

  const listeners = new Map();
  const callbacks = new Map();
  let nextCbId = 1;
  let nextListenerId = 1;

  const dispatch = (cmd, args) => {
    if (cmd === "plugin:event|listen") {
      const id = nextListenerId++;
      listeners.set(id, args);
      return id;
    }
    if (cmd === "plugin:event|unlisten") {
      listeners.delete(args?.eventId);
      return null;
    }
    if (cmd === "plugin:app|version") return "0.6.19";
    if (cmd === "plugin:app|name") return "Ingot";
    if (cmd === "plugin:app|tauri_version") return "2.2.0";
    if (cmd === "plugin:updater|check") return null;
    if (cmd.startsWith("plugin:window|")) {
      if (cmd.endsWith("is_maximized") || cmd.endsWith("is_fullscreen")) return false;
      if (cmd.endsWith("is_focused") || cmd.endsWith("is_visible")) return true;
      return null;
    }
    if (cmd.startsWith("plugin:")) return null;
    if (!cmd.startsWith("TauRPC__")) return null;

    const rpc = cmd.slice("TauRPC__".length);
    switch (rpc) {
      case "accounts.get_accounts": return ACCOUNTS;
      case "accounts.get_active_account_token": return "mock-token";
      case "accounts.get_pending_microsoft_login": return null;

      case "app.get_leftover_servers": return [];
      case "app.get_quit_blockers": return { servers: [], games: 0 };
      case "app.should_show_window_on_startup": return true;

      case "bedrock.get_bedrock_client_status": return {
        isInstalled: !IS_EMPTY,
        version: IS_EMPTY ? null : "1.21.130.28-preview-ultra-long-channel-tag",
        edition: "Minecraft for Windows (Preview)",
        packageFamilyName: "Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe",
        installLocation: IS_EMPTY ? null : "C:\\\\Program Files\\\\WindowsApps\\\\Microsoft.MinecraftWindowsBeta",
        worldsPath: null,
        resourcePacksPath: null,
        behaviorPacksPath: null,
        platform: "windows",
        storeUrl: "ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ"
      };

      case "content.search_content": return { items: MODPACK_ITEMS, totalHits: IS_EMPTY ? 0 : 120, offset: 0, limit: 20 };
      case "content.get_content_details": return {
        id: "mp-long",
        source: "modrinth",
        projectType: "modpack",
        slug: "super-long-modpack-slug-example-0",
        title: "Prominence II: Hasturian Era — Ultra-Extended Performance & Questing Edition",
        description: "A massive RPG and technical automation modpack featuring custom dimensions, bosses, shaders, quest lines, and long localized descriptions.",
        body: "# Overview\\n\\nWelcome to **Prominence II** with extended localized UI testing.\\n\\n- Includes 320+ mods\\n- Unbroken hash: \`0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\`\\n",
        author: "CreatorWithAReallyLongOrganizationName_0",
        iconUrl: TINY_SVG_ICON,
        downloads: 14829310,
        follows: 84210,
        categories: ["adventure", "magic", "technology"],
        gameVersions: ["1.21.4", "1.21.1", "1.20.1"],
        loaders: ["fabric", "neoforge", "quilt"],
        websiteUrl: "https://modrinth.com/modpack/example",
        issuesUrl: "https://github.com/example/repo/issues",
        sourceUrl: "https://github.com/example/repo",
        wikiUrl: "https://wiki.example.com",
        screenshots: [{ url: TINY_WIDE_BANNER, title: "Mountain Citadel At Dusk With Complementary Shaders" }],
        versions: [
          {
            id: "ver-1",
            name: "v3.9.12+mc1.21.4-hf2 — Critical Performance & Crash Hotfix Release",
            versionNumber: "3.9.12+mc1.21.4-hf2",
            gameVersions: ["1.21.4"],
            loaders: ["fabric"],
            versionType: "release",
            datePublished: new Date(nowMs - 86400000).toISOString(),
            downloads: 421000,
            filename: "Prominence_II_Hasturian_Era_v3.9.12+mc1.21.4-hf2-server-client-full.mrpack",
            downloadUrl: "https://example.invalid/mp.mrpack",
            sizeBytes: 482000000
          }
        ]
      };

      case "instances.get_instances": return IS_EMPTY ? [EMPTY_INSTANCE_STUB].filter(() => window.location.pathname.startsWith("/instances/inst-empty")) : INSTANCES;
      case "instances.get_running_instances": return RUNNING_INSTANCES;
      case "instances.get_instance_worlds": return WORLDS.filter((w) => w.instanceId === args?.instance_id).map((w) => ({ folderName: w.folderName, displayName: w.displayName, icon: w.icon, lastPlayed: w.lastPlayed }));

      case "instances.content.list_instance_content": return CONTENT_LIST_RESULT;
      case "instances.content.check_content_updates": return UPDATES_RESULT;

      case "instances.export.preview_instance_export": return {
        defaultName: "AllTheFabric_26_3_UltraLong_Export_Archive",
        defaultVersion: "2.4.12-hf3+mc1.21.4",
        totalSizeBytes: 842109440,
        entries: Array.from({ length: 12 }, (_, i) => ({
          path: i === 0
            ? "mods/yet_another_config_lib_v3-3.6.6+1.20.1-fabric-ultra-long-hotfix-candidate.jar"
            : i === 1
            ? "native_libs/unsupported_windows_overlay_injector_x86_64.dll"
            : "resourcepacks/Faithful_64x_Extended_Textures_Pack_Part_" + i + ".zip",
          sizeBytes: 1024 * 1024 * (i + 1) * 3,
          defaultIncluded: i !== 1
        }))
      };

      case "instances.imports.get_detected_launchers": return [
        { id: "prism", name: "Prism Launcher Portable (Custom Build 9.4)", icon: "prism", path: "C:\\\\Tools\\\\PrismLauncher\\\\instances", instancesCount: 12, available: true },
        { id: "modrinth", name: "Modrinth App Desktop", icon: "modrinth", path: "C:\\\\Users\\\\demo\\\\AppData\\\\Roaming\\\\ModrinthApp", instancesCount: 6, available: true }
      ];
      case "instances.imports.get_launcher_instances": return [
        { id: "imp-1", launcherId: "prism", name: "Imported Super Long Technical Modpack Instance (GT:NH 2.7.2)", gameVersion: "1.7.10", loader: "forge", loaderVersion: "10.13.4.1614", icon: TINY_SVG_ICON, sourcePath: "C:\\\\Tools\\\\PrismLauncher\\\\instances\\\\GTNH_272", modsCount: 342, savesCount: 5, screenshotsCount: 84 }
      ];

      case "instances.logs.get_live_instance_logs": return [
        { seq: 1, timestamp: "16:17:01.492", thread: "Render thread", source: "net.minecraft.client.MinecraftClient", level: "info", message: "Backend library: LWJGL version 3.3.3-snapshot (Windows 11 x86_64)", raw: "[16:17:01] [Render thread/INFO]: Backend library: LWJGL version 3.3.3-snapshot" },
        { seq: 2, timestamp: "16:17:03.841", thread: "Render thread", source: "CrashHandler", level: "error", message: "java.lang.IllegalStateException: Failed to bind shader uniform u_ExtendedAtmosphericScatteringLutMultiplierBufferInSuperLongNamespace", raw: "[16:17:03] [Render thread/ERROR]: java.lang.IllegalStateException..." }
      ];
      case "instances.logs.list_instance_log_files": return [
        { fileName: "latest.log", kind: "log", sizeBytes: 428190, modifiedAt: nowSec - 60, compressed: false },
        { fileName: "crash-2026-12-29_16.17.03-client-extended-diagnostic-report.txt", kind: "crashReport", sizeBytes: 98210, modifiedAt: nowSec - 300, compressed: false }
      ];
      case "instances.logs.read_instance_log_file": return {
        fileName: args?.file_name || "latest.log",
        kind: args?.kind || "log",
        lines: [
          { seq: 1, timestamp: "16:17:01.492", thread: "Render thread", source: "MinecraftClient", level: "info", message: "Backend library: LWJGL 3.3.3-snapshot", raw: "[16:17:01] [Render thread/INFO]: Backend library: LWJGL 3.3.3-snapshot" },
          { seq: 2, timestamp: "16:17:03.841", thread: "Render thread", source: "CrashHandler", level: "error", message: "java.lang.IllegalStateException: Failed to bind shader uniform u_ExtendedAtmosphericScatteringLutMultiplierBufferInSuperLongNamespace", raw: "[16:17:03] [Render thread/ERROR]: java.lang.IllegalStateException..." }
        ],
        raw: "[16:17:01] [Render thread/INFO]: Backend library: LWJGL 3.3.3-snapshot\\n[16:17:03] [Render thread/ERROR]: java.lang.IllegalStateException...",
        suspects: [{ modId: "iris", modName: "Iris Shaders Extended Edition", reason: "Shader uniform binding failed during composite pass" }],
        description: "Client crash report caused by shader uniform mismatch on Experimental 1.21.4."
      };

      case "instances.screenshots.get_all_screenshots": return SCREENSHOTS;
      case "instances.screenshots.get_screenshot_thumbnail": return TINY_WIDE_BANNER;

      case "instances.sync.get_shared_sync_status": return { hasOptions: true, hasServers: true, resourcePacksCount: 14, hasCommandHistory: true, hasCreativeHotbars: true, lastSyncedTimestamp: nowMs - 1800000 };
      case "instances.sync.check_sync_conflict": return null;

      case "instances.version_change.get_instance_version_backup": return VERSION_TX_STATUS.backup;
      case "instances.version_change.get_instance_version_transaction_status": return VERSION_TX_STATUS;
      case "instances.version_change.check_instance_version_change": return VERSION_PLAN;

      case "instances.worlds.get_all_worlds": return WORLDS;
      case "instances.worlds.get_instance_worlds_full": return WORLDS;
      case "instances.worlds.list_world_backups": return [
        { fileName: "Survival_Realm_Season_04_backup_2026-12-29_12-00-00.zip", filePath: "C:\\\\backups\\\\b1.zip", sizeBytes: 1420000000, createdAt: nowMs - 3600000 * 6 }
      ];

      case "news.get_news_feed": return NEWS_FEED;
      case "news.get_article_details": return { ...NEWS_FEED.articles[0], bodyHtml: "<p>Full article body with long details.</p>" };
      case "news.get_patch_note_details": return { id: "pn-1", title: NEWS_FEED.patchNotes[0].title, version: "25w14craftmine", patchType: "snapshot", date: NEWS_FEED.patchNotes[0].date, bodyHtml: "<p>Full patch note details.</p>", imageUrl: TINY_WIDE_BANNER };

      case "remote.get_remote_settings": return REMOTE_SETTINGS;
      case "remote.list_peers": return REMOTE_TRUST;
      case "remote.list_local_audit": return REMOTE_AUDIT;
      case "remote.list_unresolved_operations": return REMOTE_UNRESOLVED;
      case "remote.list_remote_servers": return {
        sessionId: "sess-1",
        peerId: REMOTE_PEERS[0]?.peerId || "",
        grantRevision: REMOTE_TRUST.grantRevision,
        authorized: true,
        nextCursor: null,
        servers: SERVERS.slice(0, 2).map((s) => ({ serverId: s.id, displayName: s.name, lifecycleState: "running", effectiveGrant: "admin", supportedActions: ["list", "viewStatus", "start", "stop"] }))
      };

      case "servers.get_servers": return SERVERS;
      case "servers.get_running_servers": return RUNNING_SERVERS;
      case "servers.get_server_icon": {
        if (!IS_SHOWCASE) return TINY_SVG_ICON;
        const srvId = args?.server_id ?? args?.serverId;
        if (srvId === "srv-bedrock") return ICONS.bedrock;
        if (srvId === "srv-purpur") return ICONS.purpur;
        return ICONS.paper;
      }
      case "servers.ping_server": return IS_SHOWCASE ? {
        version: { name: "Paper 1.21.4", protocol: 769 },
        players: { max: 20, online: 2, sample: [{ name: "0dean", id: "12345678-1234-4234-8234-1234567890ab" }, { name: "Maxime", id: "abcdef01-2345-4678-89ab-cdef01234567" }] },
        motd: "Survival SMP · Season 4",
        favicon: null,
        pingMs: 14
      } : {
        version: { name: "Paper 1.21.4-build-189-experimental", protocol: 769 },
        players: { max: 100, online: 2, sample: [{ name: "SuperLongPlayer1", id: "12345678-1234-4234-8234-1234567890ab" }, { name: "BuilderMaxime999", id: "abcdef01-2345-4678-89ab-cdef01234567" }] },
        motd: "Welcome to European Community Survival SMP & Seasonal Events Server!",
        favicon: null,
        pingMs: 14
      };
      case "servers.get_companion_status": return { supported: true, fileName: "ingot-companion-1.4.2-paper.jar", enabled: true, installedVersion: "1.4.1", bundledVersion: "1.4.2" };
      case "servers.get_server_logs": return IS_SHOWCASE ? [
        "[18:01:02 INFO]: Starting minecraft server version 1.21.4 (Paper build #189)",
        "[18:01:09 INFO]: Done (6.84s)! For help, type 'help'",
        "[18:02:11 INFO]: 0dean[/192.168.1.42:51842] logged in with entity id 142"
      ] : [
        "[18:01:02 INFO]: Starting minecraft server version 1.21.4 (Paper build #189-experimental)",
        "[18:01:14 WARN]: Can't keep up! Running 4218ms or 84 ticks behind",
        "[18:02:11 INFO]: SuperLongPlayer1[/192.168.1.42:51842] logged in"
      ];

      case "servers.config.get_server_properties": return {
        serverPort: 25565, motd: IS_SHOWCASE ? "Survival SMP · Season 4" : "Welcome to European Community Survival SMP & Seasonal Events Server!", onlineMode: true,
        difficulty: "hard", gamemode: "survival", maxPlayers: 100, pvp: true, viewDistance: 12, simulationDistance: 10,
        whiteList: true, allowFlight: false, spawnProtection: 16
      };
      case "servers.config.get_server_properties_all": return [
        { key: "motd", value: "Welcome to European Community Survival SMP & Seasonal Events Server!" },
        { key: "max-players", value: "100" }
      ];
      case "servers.config.get_access_list":
        if (args?.kind === "banned-players") return [{ name: "GrieferWithLongName", uuid: "aaa-bbb", level: null, reason: "Repeated griefing around spawn citadel" }];
        return [{ name: "SuperLongPlayer1", uuid: "12345678-1234-4234-8234-1234567890ab", level: 4, reason: null }];
      case "servers.config.get_server_whitelist": return [{ uuid: "12345678-1234-4234-8234-1234567890ab", name: "SuperLongPlayer1" }];
      case "servers.config.list_server_config_files": return [{ path: "server.properties", size: 1842 }, { path: "config/paper-world-defaults.yml", size: 19420 }];
      case "servers.config.read_server_config_file": return "motd=Welcome to European Community Survival SMP!\\nmax-players=100\\n";

      case "servers.map.get_map_dimensions": return [{ id: "minecraft:overworld", regions: [] }];
      case "servers.metrics.get_lan_address": return "192.168.1.105";
      case "servers.metrics.get_lan_endpoints": return [{ interfaceName: "Ethernet (Realtek PCIe 2.5GbE Family Controller)", host: "192.168.1.105" }];
      case "servers.metrics.get_server_stats": return Array.from({ length: 16 }, (_, i) => ({
        cpuPercent: 18 + (i % 7) * 9.3,
        memoryMb: 3120 + i * 95,
        systemMemoryUsedMb: 18400,
        systemMemoryTotalMb: 32768,
        tps: 19.4 - (i % 4) * 0.4
      }));
      case "servers.metrics.get_server_storage": return {
        totalBytes: 18940000000,
        categories: [{ id: "worlds", bytes: 12400000000 }, { id: "backups", bytes: 4800000000 }, { id: "plugins", bytes: 1120000000 }],
        worlds: [{ name: "world_production_season_4_overworld", bytes: 8200000000 }],
        deviceFreeBytes: 428000000000,
        deviceTotalBytes: 1000000000000
      };

      case "servers.packs.list_bedrock_packs": return [
        { id: "bp-1", name: "ExtendedSurvivalMechanicsBehaviorPack_v4.2.1", version: "4.2.1-beta", description: "Adds custom crafting recipes and biomes.", packType: "behavior", folderName: "ExtendedSurvivalMechanicsBehaviorPack_v4.2.1", enabled: true, system: false },
        { id: "sys-1", name: "Vanilla Default Core Pack", version: "1.21.130", description: null, packType: "behavior", folderName: "vanilla", enabled: true, system: true }
      ];

      case "servers.players.get_known_players": return PLAYERS_KNOWN;
      case "servers.players.get_online_players": return [PLAYER_DETAILS];
      case "servers.players.get_server_online_players": return IS_SHOWCASE ? ["0dean", "Maxime"] : ["SuperLongPlayer1", "BuilderMaxime999"];
      case "servers.players.get_player_details": return PLAYER_DETAILS;

      case "servers.plugins.list_server_plugins": return [
        { fileName: "EssentialsX-2.21.0-dev+142-extended-build.jar", enabled: true, size: 4210000, name: "EssentialsX Extended Production Suite", version: "2.21.0-dev+142", description: "Essential commands, economy, kits, warps, and moderation tools.", authors: ["md_5", "drtshock"], source: "modrinth", projectId: "essentialsx", iconUrl: TINY_SVG_ICON, system: false }
      ];
      case "servers.plugins.check_server_plugin_updates": return [];
      case "servers.plugins.search_server_plugins": return {
        total: 42,
        items: [{ id: "luckperms", source: "modrinth", slug: "luckperms", title: "LuckPerms — Advanced Permissions & Group Inheritance Manager", description: "Fast permissions plugin.", author: "Luck", iconUrl: TINY_SVG_ICON, downloads: 12400000, categories: ["management"], pageUrl: "https://modrinth.com/plugin/luckperms", playersNeedIt: false }]
      };
      case "servers.plugins.get_server_plugin_page": return "# LuckPerms";
      case "servers.plugins.get_server_plugin_versions": return [];

      case "servers.tunnel.get_playit_status": return { isRunning: true, status: "running", claimUrl: "https://playit.gg/claim/0123456789abcdef", publicAddress: "european-community-survival-production-cluster.gl.joinmc.link:25565", pingMs: 38, message: "Connected to EU-Central Frankfurt relay node." };

      case "servers.version_change.get_server_version_backup": return VERSION_TX_STATUS.backup;
      case "servers.version_change.get_server_version_transaction_status": return VERSION_TX_STATUS;
      case "servers.version_change.check_server_version_change": return { ...VERSION_PLAN, targetKind: "server", targetId: "srv-paper", fromLoader: "paper", toLoader: "purpur" };

      case "settings.get_integration_preferences": return { settings: { discordPresence: true, discordAppearance: "detailed", assetWorkers: "auto" }, discordSupported: true, discordConfigured: true };
      case "settings.get_launcher_behavior": return "keepOpen";
      case "settings.get_memory_settings": return { minRamMb: 2048, maxRamMb: 6144 };
      case "settings.get_sync_settings": return { syncOptions: true, syncServers: true, syncResourcePacks: true, syncCommandHistory: false, syncCreativeHotbars: true };
      case "settings.get_system_memory": return { totalBytes: 34359738368, availableBytes: 17179869184, usedBytes: 17179869184, totalMb: 32768, availableMb: 16384, usedMb: 16384 };
      case "settings.get_window_settings": return { fullscreen: false, width: 1280, height: 720 };

      case "skins.get_ely_skins": return {
        items: Array.from({ length: 8 }, (_, i) => ({ id: 1000 + i, skinUrl: "https://ely.by/skins/" + (1000 + i) + ".png", isSlim: i % 2 === 1, countWearers: 14200 - i * 900, countCubes: 64, countViews: 98400 - i * 2400, tags: ["medieval-knight-armored", "cyberpunk-neon-visor"] })),
        totalItems: 240,
        currentPage: 1,
        lastPage: 30
      };
      case "skins.get_skin_data_url": return getSkinUrl();
      case "skins.has_ely_web_credentials": return true;

      case "versions.get_available_game_versions": return [
        { id: "1.21.4", type: "release", url: "", time: "2026-12-01T00:00:00Z", releaseTime: "2026-12-01T00:00:00Z", sha1: "" },
        { id: "1.21.1", type: "release", url: "", time: "2026-08-01T00:00:00Z", releaseTime: "2026-08-01T00:00:00Z", sha1: "" },
        { id: "1.20.1", type: "release", url: "", time: "2025-06-01T00:00:00Z", releaseTime: "2025-06-01T00:00:00Z", sha1: "" }
      ];
      case "versions.get_available_loader_versions": return ["0.16.10-experimental-build.44", "0.16.9"];
      case "versions.get_available_server_core_versions": return ["1.21.4", "1.21.1", "1.20.1"];
      case "versions.get_available_horizon_releases": return [
        { tag: "v0.9.4-nightly.20261228", name: "Horizon Nightly Build v0.9.4 Extended Graphics", publishedAt: "2026-12-28T00:00:00Z", channel: "nightly", targetGameVersion: "1.21.4", assetUrl: "https://example.invalid/h.zip", assetName: "horizon-v0.9.4.zip", assetSize: 98000000 }
      ];

      default:
        return null;
    }
  };

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (_event, id) => { listeners.delete(id); }
  };

  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      try {
        return dispatch(cmd, args);
      } catch (err) {
        console.error("[MOCK IPC ERROR]", cmd, err);
        throw err;
      }
    },
    transformCallback: (cb, once = false) => {
      const id = nextCbId++;
      callbacks.set(id, (data) => {
        if (once) callbacks.delete(id);
        cb(data);
      });
      return id;
    },
    unregisterCallback: (id) => { callbacks.delete(id); },
    convertFileSrc: (path) => path,
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" }
    }
  };
})();`
}

const DOM_AUDIT_FN = `(() => {
  const issues = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docScrollW = document.documentElement.scrollWidth;
  if (docScrollW > vw + 1) {
    issues.push({ type: "page_h_overflow", detail: "scrollWidth=" + docScrollW + " > vw=" + vw, text: "documentElement" });
  }

  const bodyTextLen = (document.body.innerText || "").trim().length;
  if (bodyTextLen < 40) {
    issues.push({ type: "low_content", detail: "bodyTextLen=" + bodyTextLen, text: document.body.innerText.trim().slice(0, 80) });
  }

  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };

  const hasScrollParentX = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === "auto" || ox === "scroll") return true;
      p = p.parentElement;
    }
    return false;
  };

  const isClippedByAncestor = (el) => {
    const r = el.getBoundingClientRect();
    let p = el.parentElement;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (cs.overflow === "hidden" || cs.overflowX === "hidden" || cs.overflow === "clip" || cs.overflowX === "clip") {
        if (p.className && String(p.className).includes("overflow-clip") && p.getBoundingClientRect().height < 4) return null;
        const pr = p.getBoundingClientRect();
        if (r.right > pr.right + 3 || r.left < pr.left - 3) {
          return {
            ancestor: p.tagName + "." + String(p.className).slice(0, 40),
            rightOver: Math.round(r.right - pr.right),
            leftOver: Math.round(pr.left - r.left)
          };
        }
      }
      if (cs.overflowY === "auto" || cs.overflowY === "scroll" || cs.overflowX === "auto" || cs.overflowX === "scroll") {
        return null;
      }
      p = p.parentElement;
    }
    return null;
  };

  const isInsideShellChrome = (el) => {
    let p = el;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (cs.position === "fixed" || cs.position === "sticky") return true;
      if (p.tagName === "HEADER" || p.tagName === "NAV") return true;
      p = p.parentElement;
    }
    return false;
  };

  const labelOf = (el) => {
    const aria = el.getAttribute("aria-label");
    const txt = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
    return (txt || aria || el.tagName).slice(0, 60);
  };

  const addIssue = (type, el, detail) => {
    if (issues.length >= 80) return;
    const r = el.getBoundingClientRect();
    issues.push({
      type,
      detail,
      text: labelOf(el),
      cls: String(el.className || "").slice(0, 90),
      tag: el.tagName.toLowerCase(),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    });
  };

  const all = Array.from(document.querySelectorAll("body *"));
  const interactives = [];

  for (const el of all) {
    if (!isVisible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const role = el.getAttribute("role");

    if (
      tag === "button" ||
      role === "tab" ||
      role === "menuitem" ||
      role === "option" ||
      (tag === "a" && (cs.display.includes("flex") || cs.display.includes("inline-flex")))
    ) {
      interactives.push({ el, rect });
      const overflowW = el.scrollWidth - el.clientWidth;
      const overflowH = el.scrollHeight - el.clientHeight;
      if (overflowW > 3 && cs.overflowX !== "visible" && !hasScrollParentX(el)) {
        addIssue("clip_btn_x", el, "scrollW=" + el.scrollWidth + " clientW=" + el.clientWidth + " (+" + Math.round(overflowW) + ")");
      }
      if (overflowH > 4 && (cs.overflowY === "hidden" || cs.overflowY === "clip")) {
        addIssue("clip_btn_y", el, "scrollH=" + el.scrollHeight + " clientH=" + el.clientHeight + " (+" + Math.round(overflowH) + ")");
      }
      if (rect.right > vw + 2 || rect.left < -2) {
        if (!hasScrollParentX(el)) {
          addIssue("btn_outside_vw", el, "left=" + Math.round(rect.left) + " right=" + Math.round(rect.right) + " vw=" + vw);
        }
      }
      if (!hasScrollParentX(el)) {
        const clip = isClippedByAncestor(el);
        if (clip && (clip.rightOver > 4 || clip.leftOver > 4)) {
          if (!(clip.leftOver > 4 && clip.ancestor.includes("overflow-clip") && rect.left >= 0)) {
            addIssue("btn_clipped_parent", el, JSON.stringify(clip));
          }
        }
      }
    } else if (tag === "input" || tag === "select" || tag === "textarea") {
      interactives.push({ el, rect });
    }

    if (
      (cs.overflowX === "hidden" || cs.overflowX === "clip") &&
      tag !== "svg" &&
      tag !== "button" &&
      !el.classList.contains("truncate") &&
      cs.textOverflow !== "ellipsis" &&
      !cs.webkitLineClamp
    ) {
      const hasEllipsisChild = el.querySelector(":scope > .truncate, :scope > [class*=truncate]");
      if (!hasEllipsisChild && el.scrollWidth > el.clientWidth + 4 && !hasScrollParentX(el)) {
        const skip = el.getAttribute("aria-hidden") === "true" || rect.height < 6 || cs.pointerEvents === "none";
        if (!skip) {
          addIssue("overflow_hidden_x", el, "scrollW=" + el.scrollWidth + " clientW=" + el.clientWidth + " (+" + (el.scrollWidth - el.clientWidth) + ")");
        }
      }
    }

    const br = parseFloat(cs.borderTopLeftRadius) || 0;
    const isRoundedFull = (el.classList.contains("rounded-full") || br >= 999) && rect.height > 12 && rect.height < 90 && rect.width > rect.height + 6;
    if (isRoundedFull && (tag === "span" || tag === "div" || tag === "a" || tag === "button") && role !== "progressbar" && el.getAttribute("data-slot") !== "switch") {
      const text = (el.innerText || "").trim();
      if (text.length > 0 && text.length < 90) {
        const range = document.createRange();
        let maxLines = 0;
        for (const node of el.childNodes) {
          if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
            range.selectNodeContents(node);
            const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
            if (rects.length > maxLines) maxLines = rects.length;
          }
        }
        const fontSize = parseFloat(cs.fontSize) || 12;
        if (maxLines > 1 && rect.height > fontSize * 2.2) {
          addIssue("wrapped_pill", el, "lines=" + maxLines + " h=" + Math.round(rect.height) + " w=" + Math.round(rect.width) + " fs=" + fontSize);
        }
      }
      const hasDotChild = el.querySelector("span.rounded-full, div.rounded-full, svg");
      if (text.length === 0 && hasDotChild && rect.width >= 20 && rect.height >= 16 && tag === "span") {
        addIssue("empty_pill", el, "w=" + Math.round(rect.width) + " h=" + Math.round(rect.height));
      }
    }

    if (tag === "svg") {
      const vb = (el.getAttribute("viewBox") || "").trim().split(/[\\s,]+/).map(Number);
      if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
        const vbRatio = vb[2] / vb[3];
        if (vbRatio >= 0.85 && vbRatio <= 1.18 && rect.width > 0 && rect.height > 0 && rect.width <= 44 && rect.height <= 44) {
          const rRatio = rect.width / rect.height;
          const isTinyMockDot = rect.width >= 5 && rect.height >= 5 && rect.width <= 8 && Math.abs(rRatio - 1) < 0.05;
          if (!isTinyMockDot && (rect.width < 9 || rect.height < 9 || rRatio > 1.35 || rRatio < 0.74)) {
            if (!el.closest(".recharts-wrapper") && el.getAttribute("aria-hidden") !== "true") {
              addIssue("squished_svg", el, "w=" + Math.round(rect.width) + " h=" + Math.round(rect.height) + " ratio=" + rRatio.toFixed(2));
            }
          }
        }
      }
    }

    if ((tag === "p" || tag === "span" || tag === "div" || tag === "h1" || tag === "h2" || tag === "h3" || tag === "label") && el.children.length === 0) {
      const txt = (el.textContent || "").trim();
      if (txt.length >= 16 && rect.width > 8 && rect.width < 110 && rect.height > 64) {
        addIssue("noodle_text", el, "w=" + Math.round(rect.width) + " h=" + Math.round(rect.height) + " len=" + txt.length);
      }
    }

    if ((tag === "span" || tag === "div" || tag === "p" || tag === "button" || tag === "a") && el.parentElement && !hasScrollParentX(el)) {
      const txt = (el.innerText || "").trim();
      if (txt.length > 0 && rect.width > 12) {
        let p = el.parentElement;
        while (p && p !== document.body && p.tagName !== "MAIN") {
          const pcs = getComputedStyle(p);
          const hasBorder = parseFloat(pcs.borderRightWidth) >= 1 && pcs.borderRightStyle !== "none";
          const isCard = hasBorder && parseFloat(pcs.borderTopLeftRadius) >= 8;
          if (isCard) {
            const pr = p.getBoundingClientRect();
            if (rect.right > pr.right + 2 && !isInsideShellChrome(el) && !el.closest("[role=dialog], [data-slot=popover-content], [data-slot=dropdown-menu-content]")) {
              addIssue("card_edge_escape", el, "childR=" + Math.round(rect.right) + " cardR=" + Math.round(pr.right) + " (+" + Math.round(rect.right - pr.right) + ")");
            }
            break;
          }
          p = p.parentElement;
        }
      }
    }

    if (el.children.length === 0 && (tag === "span" || tag === "div")) {
      const txt = (el.textContent || "").trim();
      if (txt === "·" || txt === "•") {
        const prev = el.previousElementSibling;
        const next = el.nextElementSibling;
        if (prev && next) {
          const prevR = prev.getBoundingClientRect();
          const nextR = next.getBoundingClientRect();
          if (rect.top > prevR.bottom - 4 && Math.abs(rect.top - nextR.top) < 12) {
            addIssue("dangling_dot", next, "separator wrapped to start of line before '" + labelOf(next).slice(0, 30) + "'");
          }
        }
      }
    }

    if (role === "dialog" || el.getAttribute("data-slot") === "popover-content" || el.getAttribute("data-slot") === "dropdown-menu-content" || el.getAttribute("data-radix-popper-content-wrapper") !== null) {
      if (rect.right > vw + 3 || rect.left < -3 || rect.bottom > vh + 3) {
        addIssue("overlay_outside_vw", el, "l=" + Math.round(rect.left) + " r=" + Math.round(rect.right) + " b=" + Math.round(rect.bottom) + " vw=" + vw + " vh=" + vh);
      }
    }
  }

  const count = Math.min(interactives.length, 160);
  for (let i = 0; i < count; i++) {
    const a = interactives[i];
    for (let j = i + 1; j < count; j++) {
      const b = interactives[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const ix = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const iy = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (ix > 3 && iy > 3) {
        const ca = getComputedStyle(a.el);
        const cb = getComputedStyle(b.el);
        if (ca.pointerEvents === "none" || cb.pointerEvents === "none") continue;
        const aOverlay = a.el.closest("[role=dialog], [data-slot=popover-content], [data-slot=dropdown-menu-content]");
        const bOverlay = b.el.closest("[role=dialog], [data-slot=popover-content], [data-slot=dropdown-menu-content]");
        if (aOverlay !== bOverlay) continue;
        if (isInsideShellChrome(a.el) !== isInsideShellChrome(b.el)) continue;
        if ((a.el.tagName === "INPUT" && b.el.tagName === "BUTTON" && b.el.parentElement === a.el.parentElement) ||
            (b.el.tagName === "INPUT" && a.el.tagName === "BUTTON" && a.el.parentElement === b.el.parentElement)) {
          continue;
        }
        addIssue("overlap", a.el, "overlaps '" + labelOf(b.el) + "' by " + Math.round(ix) + "x" + Math.round(iy));
      }
    }
  }

  return { vw, vh, docScrollW, bodyTextLen, issueCount: issues.length, issues };
})()`

const listRegisteredViews = () => {
	console.log("Populated routes:")
	for (const route of ROUTES) {
		console.log(`  ${route.id.padEnd(24)} ${route.path}`)
	}
	console.log("\nEmpty-state routes (--scenario=empty or --scenario=all):")
	for (const route of EMPTY_ROUTES) {
		console.log(`  ${route.id.padEnd(24)} ${route.path}`)
	}
	console.log("\nOnboarding steps (--scenario=onboarding or --scenario=all):")
	console.log(
		"  onboarding-welcome, onboarding-language, onboarding-appearance, onboarding-gameplay",
	)
	console.log("\nError & 404 states (--include-errors):")
	console.log(
		"  err-not-found, err-route-crash, err-route-crash__expanded, err-root-crash, err-root-crash__expanded",
	)
	console.log("\nInteractive overlays (enabled unless --skip-overlays):")
	console.log("  play__notif-popover, play__proc-popover, play__view-popover, play__mobile-more")
	console.log("  instances-new__import, servers-new__import")
	console.log("  inst-mods__updates-dialog, inst-mods__bulk-bar, inst-logs__files")
	console.log(
		"  inst-settings__dirty-bar, modpack-detail__versions, modpack-detail__install-drawer",
	)
	console.log(
		"  settings-accounts__confirm, skins__my-skins, accounts-add__ely, accounts-add__offline",
	)
}

const runScenario = async ({
	opts,
	scenario,
	baseUrl,
	pSend,
	evalJs,
	saveShot,
	pageErrors,
	consoleErrors,
	results,
}) => {
	const added = await pSend("Page.addScriptToEvaluateOnNewDocument", {
		source: buildInitScript({
			locale: opts.currentLocale,
			navVariant: opts.navVariant,
			theme: opts.theme,
			scenario,
		}),
	})

	try {
		const pressEscape = async () => {
			const key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }
			await pSend("Input.dispatchKeyEvent", { type: "keyDown", ...key })
			await pSend("Input.dispatchKeyEvent", { type: "keyUp", ...key })
		}

		const auditCurrent = async (vp, viewId, forceShot = false) => {
			await wait(280)
			const audit = await evalJs(DOM_AUDIT_FN)
			const errs = pageErrors.splice(0, pageErrors.length)
			const cerrs = consoleErrors.splice(0, consoleErrors.length)
			const hasRealError = errs.length > 0 || cerrs.length > 0 || audit.issueCount > 0
			let shot = null
			if (forceShot || opts.shotAll || hasRealError) {
				shot = await saveShot(
					`${opts.tag}__${scenario}__${opts.currentLocale}__${vp.name}__${viewId}`,
				)
			}
			results.push({
				scenario,
				locale: opts.currentLocale,
				viewport: vp.name,
				view: viewId,
				...audit,
				pageErrors: errs,
				consoleErrors: cerrs,
				shot,
			})
			const status = hasRealError
				? `FAIL(${audit.issueCount}${errs.length ? `,E${errs.length}` : ""}${cerrs.length ? `,C${cerrs.length}` : ""})`
				: "OK"
			console.log(
				`[${scenario} ${opts.currentLocale} ${vp.name}] ${viewId}: ${status}${shot ? " -> shot" : ""}`,
			)
		}

		const navigateSpa = async (path) => {
			await evalJs(
				`(() => { window.history.pushState({}, "", ${JSON.stringify(path)}); window.dispatchEvent(new PopStateEvent("popstate")); })()`,
			)
			await wait(340)
		}

		const scrollMain = async (fraction) => {
			await evalJs(`(() => {
        const m = document.querySelector("main") || document.scrollingElement;
        if (m) m.scrollTop = Math.round(m.scrollHeight * ${fraction});
      })()`)
			await wait(160)
		}

		for (const vp of opts.viewports) {
			await pSend("Emulation.setDeviceMetricsOverride", {
				width: vp.w,
				height: vp.h,
				deviceScaleFactor: 1,
				mobile: vp.w < 640,
			})
			pageErrors.length = 0
			consoleErrors.length = 0
			await pSend("Page.navigate", { url: `${baseUrl}/` })
			await wait(1000)

			if (scenario === "onboarding") {
				const stepNames = ["welcome", "language", "appearance", "gameplay"]
				for (let i = 0; i < stepNames.length; i++) {
					await auditCurrent(vp, `onboarding-${stepNames[i]}`, true)
					if (i < stepNames.length - 1) {
						const moved = await evalJs(`(() => {
              const btns = Array.from(document.querySelectorAll("button")).filter((el) => !el.disabled && el.getBoundingClientRect().width > 0);
              const nextBtn = ${i === 0 ? "btns[btns.length - 2]" : "btns[btns.length - 1]"};
              if (nextBtn) { nextBtn.click(); return true; }
              return false;
            })()`)
						if (!moved) {
							break
						}
						await wait(450)
					}
				}
				continue
			}

			const readyDeadline = Date.now() + 12000
			while (
				!(await evalJs('Boolean(document.querySelector("[data-overlay-trigger=play-filters]"))'))
			) {
				if (Date.now() > readyDeadline) {
					throw new Error("Play toolbar did not load at " + vp.name + " in " + scenario)
				}
				await wait(100)
			}

			const baseRoutes = scenario === "empty" ? EMPTY_ROUTES : ROUTES
			const routesToRun = opts.routeFilter
				? baseRoutes.filter((route) => {
						return opts.routeFilter.has(route.id)
					})
				: baseRoutes

			for (const route of routesToRun) {
				await navigateSpa(route.path)
				await scrollMain(0)
				await wait(200)
				await auditCurrent(vp, route.id, false)

				if (opts.scrollMid && scenario === "populated" && SCROLL_MID_ROUTE_IDS.has(route.id)) {
					await scrollMain(0.65)
					await auditCurrent(vp, `${route.id}__scrolled`, true)
					await scrollMain(0)
				}

				if (opts.skipOverlays || scenario !== "populated") {
					continue
				}

				if (route.id === "play") {
					const openAndClose = async (trigger, viewId) => {
						const selector = '[data-overlay-trigger="' + trigger + '"]'
						const clicked = await evalJs(`(() => {
							const button = document.querySelector(${JSON.stringify(selector)})
							if (!button) return false
							button.click()
							return true
						})()`)
						if (clicked) {
							await auditCurrent(vp, viewId, false)
							await pressEscape()
							await wait(140)
						}
					}

					await openAndClose("notifications", "play__notif-popover")
					await openAndClose("processes", "play__proc-popover")
					await openAndClose("play-filters", "play__view-popover")

					if (vp.w < 640) {
						const clickedMore = await evalJs(`(() => {
              const nav = document.querySelector("nav");
              if (!nav) return false;
              const btns = Array.from(nav.querySelectorAll("button"));
              const last = btns[btns.length - 1];
              if (last) { last.click(); return true; }
              return false;
            })()`)
						if (clickedMore) {
							await auditCurrent(vp, "play__mobile-more", false)
							await pressEscape()
							await wait(140)
						}
					}
				}

				if (route.id === "instances-new" || route.id === "servers-new") {
					const clickedImport = await evalJs(`(() => {
            const tabs = Array.from(document.querySelectorAll("[role=tab]"));
            if (tabs.length >= 2) { tabs[1].click(); return true; }
            return false;
          })()`)
					if (clickedImport) {
						await wait(250)
						await auditCurrent(vp, `${route.id}__import`, false)
					}
				}

				if (route.id === "inst-mods-stopped") {
					const clickedCheck = await evalJs(`(() => {
            const b = Array.from(document.querySelectorAll("button")).find((el) => !el.disabled && /update|оновлен|mise à jour|aktualis|обновлен/i.test((el.innerText || el.getAttribute("aria-label") || "").trim()));
            if (b) { b.click(); return true; }
            return false;
          })()`)
					if (clickedCheck) {
						await wait(450)
						await auditCurrent(vp, "inst-mods__updates-dialog", false)
						await pressEscape()
						await wait(150)
					}
					const clickedSelect = await evalJs(`(() => {
            const b = Array.from(document.querySelectorAll("main button")).find((el) => /select|вибр|sélection|auswähl|выбр/i.test(el.getAttribute("aria-label") || ""));
            if (b) { b.scrollIntoView({ block: "center", behavior: "instant" }); b.click(); return true; }
            return false;
          })()`)
					if (clickedSelect) {
						await wait(200)
						await auditCurrent(vp, "inst-mods__bulk-bar", false)
					}
				}

				if (route.id === "inst-logs") {
					const clickedFiles = await evalJs(`(() => {
            const b = Array.from(document.querySelectorAll("[role=tab], button")).find((el) => /файл|files|fichiers|dateien/i.test((el.innerText || "").trim()));
            if (b) { b.click(); return true; }
            return false;
          })()`)
					if (clickedFiles) {
						await wait(250)
						await auditCurrent(vp, "inst-logs__files", false)
					}
				}

				if (route.id === "inst-settings-stopped") {
					const dirtied = await evalJs(`(() => {
            const input = document.querySelector("#instance-settings-name");
            if (!input) return false;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            if (!setter) return false;
            setter.call(input, input.value + " Modified");
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return true;
          })()`)
					if (dirtied) {
						await wait(250)
						await auditCurrent(vp, "inst-settings__dirty-bar", false)
					}
				}

				if (route.id === "modpack-detail") {
					const clickedVer = await evalJs(`(() => {
            const b = Array.from(document.querySelectorAll("button, [role=tab]")).find((el) => /верс|version/i.test((el.innerText || "").trim()) && el.getBoundingClientRect().width < 200);
            if (b) { b.click(); return true; }
            return false;
          })()`)
					if (clickedVer) {
						await wait(250)
						await auditCurrent(vp, "modpack-detail__versions", false)
						const clickedInstall = await evalJs(`(() => {
              const b = Array.from(document.querySelectorAll("main button")).find((el) => /install|встанов|installer|установ/i.test((el.innerText || "").trim()));
              if (b) { b.click(); return true; }
              return false;
            })()`)
						if (clickedInstall) {
							await wait(350)
							await auditCurrent(vp, "modpack-detail__install-drawer", false)
							await pressEscape()
							await wait(140)
						}
					}
				}

				if (route.id === "settings-accounts") {
					const clickedTrash = await evalJs(`(() => {
            const b = Array.from(document.querySelectorAll("main button")).find((el) => /видал|remove|supprim|entfern|удалит/i.test(el.getAttribute("aria-label") || ""));
            if (b) { b.click(); return true; }
            return false;
          })()`)
					if (clickedTrash) {
						await wait(200)
						await auditCurrent(vp, "settings-accounts__confirm", false)
					}
				}

				if (route.id === "skins") {
					const clickedMy = await evalJs(`(() => {
            const b = Array.from(document.querySelectorAll("button, [role=tab]")).find((el) => /мої|my skin|mes skin|meine|мои/i.test((el.innerText || "").trim()));
            if (b) { b.click(); return true; }
            return false;
          })()`)
					if (clickedMy) {
						await wait(200)
						await auditCurrent(vp, "skins__my-skins", false)
					}
				}

				if (route.id === "accounts-add") {
					const tabs = await evalJs(
						`(() => Array.from(document.querySelectorAll("main [role=tab], main button")).filter((el) => /^(ely\\.by|offline|офлайн|hors ligne)$/i.test((el.innerText || "").trim())).length)()`,
					)
					if (tabs > 0) {
						const clickedEly = await evalJs(`(() => {
              const b = Array.from(document.querySelectorAll("main [role=tab], main button")).find((el) => /^ely\\.by$/i.test((el.innerText || "").trim()));
              if (b) { b.click(); return true; }
              return false;
            })()`)
						if (clickedEly) {
							await wait(200)
							await auditCurrent(vp, "accounts-add__ely", false)
						}
						const clickedOffline = await evalJs(`(() => {
              const b = Array.from(document.querySelectorAll("main [role=tab], main button")).find((el) => /^(offline|офлайн|hors ligne)$/i.test((el.innerText || "").trim()));
              if (b) { b.click(); return true; }
              return false;
            })()`)
						if (clickedOffline) {
							await wait(200)
							await auditCurrent(vp, "accounts-add__offline", false)
						}
					}
				}
			}
		}
	} finally {
		await pSend("Page.removeScriptToEvaluateOnNewDocument", { identifier: added.identifier })
	}
}

const buildFrontendBundle = () => {
	console.log("Building frontend bundle...")
	const isWindows = process.platform === "win32"
	const command = isWindows ? "cmd.exe" : "pnpm"
	const args = isWindows ? ["/c", "pnpm", "run", "build"] : ["run", "build"]
	const result = spawnSync(command, args, {
		cwd: REPO_ROOT,
		stdio: "inherit",
	})
	if (result.status !== 0) {
		throw new Error(`Frontend build failed with exit code ${result.status ?? 1}.`)
	}
}

const buildErrorInitScript = ({ locale, navVariant, theme, mode }) => {
	const base = buildInitScript({ locale, navVariant, theme, scenario: "empty" })
	if (mode === "route-error") {
		return `${base}
(() => {
  const OrigNF = Intl.NumberFormat;
  Intl.NumberFormat = function(...args) {
    if (window.location.pathname === "/settings/language") {
      throw new TypeError("Cannot read properties of undefined (reading 'localePreviewFormatters') at LanguageSettingsPage.tsx:184:22");
    }
    return new OrigNF(...args);
  };
})();`
	}
	if (mode === "root-error") {
		return `${base}
(() => {
  const origMatchMedia = window.matchMedia.bind(window);
  let tripped = false;
  window.matchMedia = (query) => {
    if (!tripped && query.includes("max-width")) {
      tripped = true;
      throw new Error("TauRPC invoke timeout: failed to initialize launcher layout bridge at ipc://127.0.0.1/window/main/super_long_unbroken_token_0123456789abcdef0123456789abcdef");
    }
    return origMatchMedia(query);
  };
})();`
	}
	return base
}

const runErrorScenario = async ({
	opts,
	baseUrl,
	pSend,
	evalJs,
	saveShot,
	pageErrors,
	consoleErrors,
	results,
}) => {
	const cases = [
		{
			mode: "not-found",
			path: "/instances/missing-super-long-instance-route-name/mods",
			viewId: "err-not-found",
			expand: false,
		},
		{
			mode: "route-error",
			path: "/settings/language",
			viewId: "err-route-crash",
			expand: true,
		},
		{
			mode: "root-error",
			path: "/instances/inst-super-long-route-segment-identifier-2026/settings",
			viewId: "err-root-crash",
			expand: true,
		},
	]

	for (const item of cases) {
		if (opts.routeFilter && !opts.routeFilter.has(item.viewId)) {
			continue
		}
		const added = await pSend("Page.addScriptToEvaluateOnNewDocument", {
			source: buildErrorInitScript({
				locale: opts.currentLocale,
				navVariant: opts.navVariant,
				theme: opts.theme,
				mode: item.mode,
			}),
		})

		try {
			for (const vp of opts.viewports) {
				await pSend("Emulation.setDeviceMetricsOverride", {
					width: vp.w,
					height: vp.h,
					deviceScaleFactor: 1,
					mobile: vp.w < 640,
				})
				pageErrors.length = 0
				consoleErrors.length = 0
				await pSend("Page.navigate", { url: `${baseUrl}${item.path}` })
				await wait(1000)

				const recordErrorView = async (viewId) => {
					await wait(240)
					const audit = await evalJs(DOM_AUDIT_FN)
					pageErrors.length = 0
					consoleErrors.length = 0
					const shot =
						opts.shotAll || audit.issueCount > 0
							? await saveShot(`${opts.tag}__errors__${opts.currentLocale}__${vp.name}__${viewId}`)
							: null
					results.push({
						scenario: "errors",
						locale: opts.currentLocale,
						viewport: vp.name,
						view: viewId,
						...audit,
						pageErrors: [],
						consoleErrors: [],
						shot,
					})
					const status = audit.issueCount > 0 ? `FAIL(${audit.issueCount})` : "OK"
					console.log(
						`[errors ${opts.currentLocale} ${vp.name}] ${viewId}: ${status}${shot ? " -> shot" : ""}`,
					)
				}

				await recordErrorView(item.viewId)

				if (item.expand) {
					const expanded = await evalJs(`(() => {
            const btn = Array.from(document.querySelectorAll("button")).find((b) => b.hasAttribute("aria-expanded"));
            if (btn) { btn.click(); return true; }
            return false;
          })()`)
					if (expanded) {
						await recordErrorView(`${item.viewId}__expanded`)
					}
				}
			}
		} finally {
			await pSend("Page.removeScriptToEvaluateOnNewDocument", { identifier: added.identifier })
		}
	}
}

const resolveHtmlOutputPath = (opts, locale) => {
	if (typeof opts.htmlPath === "string") {
		if (opts.locales.length === 1) {
			return opts.htmlPath
		}
		return opts.htmlPath.replace(/(\.html)?$/i, `-${locale}.html`)
	}
	const defaultName =
		opts.locales.length === 1
			? `ingot-preview-${opts.tag}.html`
			: `ingot-preview-${opts.tag}-${locale}.html`
	return resolve(opts.outDir, defaultName)
}

const run = async () => {
	const opts = parseArgs()
	if (opts.listViews) {
		listRegisteredViews()
		return
	}

	if (opts.buildFirst && !opts.baseUrl) {
		buildFrontendBundle()
	}

	const browserPath = detectBrowserExecutable(opts.browserPath)
	const baseUrl = opts.baseUrl ?? `http://127.0.0.1:${opts.port}`
	const shotsDir = resolve(opts.outDir, "shots")
	mkdirSync(shotsDir, { recursive: true })

	const previewProc = opts.baseUrl ? null : await startPreviewServer(baseUrl, opts.port)
	const { proc: browserProc, wsUrl } = await startBrowser(browserPath)
	const cdp = new CdpClient(wsUrl)
	const results = []
	let shotCount = 0

	try {
		const { targetInfos } = await cdp.send("Target.getTargets")
		let pageTarget = targetInfos.find((target) => {
			return target.type === "page"
		})
		if (!pageTarget) {
			const created = await cdp.send("Target.createTarget", { url: "about:blank" })
			pageTarget = { targetId: created.targetId }
		}
		const { sessionId } = await cdp.send("Target.attachToTarget", {
			targetId: pageTarget.targetId,
			flatten: true,
		})

		const pSend = async (method, params = {}) => {
			await cdp.ready
			const id = cdp.nextId++
			return new Promise((resolveMsg, rejectMsg) => {
				cdp.pending.set(id, { resolve: resolveMsg, reject: rejectMsg })
				cdp.ws.send(JSON.stringify({ id, sessionId, method, params }))
			})
		}

		const pageErrors = []
		const consoleErrors = []
		cdp.on("Runtime.exceptionThrown", (params) => {
			pageErrors.push(
				params?.exceptionDetails?.text ||
					String(params?.exceptionDetails?.exception?.description || "exception"),
			)
		})
		cdp.on("Runtime.consoleAPICalled", (params) => {
			if (params.type === "error") {
				const text = (params.args || [])
					.map((arg) => {
						return arg.value ?? arg.description ?? ""
					})
					.join(" ")
				if (
					!text.includes("favicon") &&
					!text.includes("ERR_FILE_NOT_FOUND") &&
					!text.includes("ERR_NAME_NOT_RESOLVED")
				) {
					consoleErrors.push(text.slice(0, 200))
				}
			}
		})

		await pSend("Page.enable")
		await pSend("Runtime.enable")

		const evalJs = async (expression) => {
			const res = await pSend("Runtime.evaluate", {
				expression,
				returnByValue: true,
				awaitPromise: true,
			})
			if (res.exceptionDetails) {
				throw new Error(res.exceptionDetails.text || "eval error")
			}
			return res.result?.value
		}

		const saveShot = async (name) => {
			if (shotCount >= opts.maxShots) {
				return null
			}
			shotCount++
			const { data } = await pSend("Page.captureScreenshot", { format: "png" })
			const file = resolve(shotsDir, `${name}.png`)
			writeFileSync(file, Buffer.from(data, "base64"))
			return file
		}

		const scenarios =
			opts.scenario === "all" ? ["populated", "empty", "onboarding"] : [opts.scenario]

		for (const locale of opts.locales) {
			for (const scenario of scenarios) {
				await runScenario({
					opts: { ...opts, currentLocale: locale },
					scenario,
					baseUrl,
					pSend,
					evalJs,
					saveShot,
					pageErrors,
					consoleErrors,
					results,
				})
			}

			if (opts.includeErrors) {
				await runErrorScenario({
					opts: { ...opts, currentLocale: locale },
					baseUrl,
					pSend,
					evalJs,
					saveShot,
					pageErrors,
					consoleErrors,
					results,
				})
			}
		}

		const reportFile = resolve(opts.outDir, `report-${opts.tag}.json`)
		writeFileSync(
			reportFile,
			JSON.stringify(
				{
					tag: opts.tag,
					generatedAt: new Date().toISOString(),
					count: results.length,
					shotCount,
					results,
				},
				null,
				2,
			),
		)

		const htmlOutputs = []
		if (opts.htmlPath) {
			for (const locale of opts.locales) {
				const targetPath = resolveHtmlOutputPath(opts, locale)
				const summary = generateVisualReviewHtml({
					results,
					viewports: opts.viewports,
					locale,
					theme: opts.theme,
					navVariant: opts.navVariant,
					outPath: targetPath,
					compareDir: opts.compareDir,
				})
				htmlOutputs.push(summary)
			}
		}

		const failed = results.filter((entry) => {
			return entry.issueCount > 0 || entry.pageErrors.length > 0 || entry.consoleErrors.length > 0
		})
		const byType = {}
		for (const entry of failed) {
			for (const issue of entry.issues) {
				byType[issue.type] = (byType[issue.type] || 0) + 1
			}
		}

		console.log(
			`\nDONE: ${results.length} views audited, ${failed.length} with findings, ${shotCount} screenshots saved.`,
		)
		console.log(`Screenshots: ${shotsDir}`)
		console.log(`Report: ${reportFile}`)
		for (const htmlOut of htmlOutputs) {
			const mb = (htmlOut.bytes / (1024 * 1024)).toFixed(1)
			console.log(
				`HTML preview: ${htmlOut.outPath} (${htmlOut.viewCount} views, ${htmlOut.shotCount} shots, ${mb} MB)`,
			)
			console.log(`Preview URL: ${pathToFileURL(htmlOut.outPath).href}`)
		}
		console.log(`Issue breakdown: ${JSON.stringify(byType)}`)

		if (opts.failOnIssues && failed.length > 0) {
			process.exitCode = 1
		}
	} finally {
		cdp.close()
		stopChildProcess(browserProc)
		stopChildProcess(previewProc)
	}
}

run().catch((err) => {
	console.error(err)
	process.exit(1)
})
