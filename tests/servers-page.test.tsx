import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type {
	CompanionStatus,
	LeftoverServer,
	PluginSearchResult,
	PluginVersion,
	QuitRequest,
	RemoteConnectionChangedEvent,
	RemoteTrustSummary,
	RunningServerSummary,
	ServerConfig,
	ServerPingResponse,
	ServerProperties,
	ServerStats,
	ServerStorage,
} from "@/bindings"
import { defaultRemoteSessionTracker } from "@/features/servers/api/remoteServersApi"
import { useRemoteConnectionStore } from "@/features/servers/stores/remoteConnectionStore"
import ActiveProcessesPopover from "@/features/shell/components/popovers/ActiveProcessesPopover"
import { useShellRunningProcesses } from "@/features/shell/hooks/useShellRunningProcesses"
import { Route as serverRoute } from "@/routes/servers"
import { Route as creationRoute } from "@/routes/servers/new"

const rpc = vi.hoisted(() => {
	return {
		app: {
			get_leftover_servers: vi.fn<() => Promise<LeftoverServer[]>>(),
			get_quit_blockers: vi.fn<() => Promise<QuitRequest>>(),
		},
		servers: {
			get_companion_status: vi.fn<() => Promise<CompanionStatus>>(),
			plugins: {
				list_server_plugins: vi.fn<() => Promise<[]>>(),
				search_server_plugins: vi.fn<() => Promise<PluginSearchResult>>(),
				get_server_plugin_page: vi.fn<() => Promise<string>>(),
				get_server_plugin_versions: vi.fn<() => Promise<PluginVersion[]>>(),
			},
			get_servers: vi.fn<() => Promise<ServerConfig[]>>(),
			get_server_icon: vi.fn<(serverId: string) => Promise<string | null>>(),
			config: {
				get_server_properties: vi.fn<(serverId: string) => Promise<ServerProperties>>(),
				get_access_list: vi.fn(),
				add_access_entry: vi.fn(),
			},
			players: {
				get_known_players: vi.fn(),
			},
			get_running_servers: vi.fn<() => Promise<RunningServerSummary[]>>(),
			get_server_logs: vi.fn<(serverId: string) => Promise<string[]>>(),
			start_server: vi.fn<(serverId: string) => Promise<number>>(),
			stop_server: vi.fn<(serverId: string) => Promise<void>>(),
			delete_server: vi.fn<(serverId: string, deleteFiles: boolean) => Promise<void>>(),
			ping_server: vi.fn<(port: number) => Promise<ServerPingResponse>>(),
			metrics: {
				get_server_stats: vi.fn<(serverId: string) => Promise<ServerStats[]>>(),
				get_server_storage: vi.fn<(serverId: string) => Promise<ServerStorage>>(),
				get_lan_endpoints: async () => {
					return []
				},
			},
			tunnel: {
				get_playit_status: async () => {
					return { isRunning: false, status: "stopped", publicAddress: null, claimUrl: null }
				},
			},
		},
		accounts: {
			get_accounts: async () => {
				return []
			},
		},
		instances: {
			get_instances: async () => {
				return []
			},
			get_running_instances: async () => {
				return []
			},
		},
		bedrock: { get_bedrock_client_status: vi.fn() },
		settings: { get_system_memory: vi.fn() },
		versions: { get_available_server_core_versions: vi.fn() },
		remote: {
			list_peers: vi.fn<() => Promise<RemoteTrustSummary>>(),
		},
		events: {
			on_remote_connection_changed: {
				on: vi.fn<
					(listener: (event: RemoteConnectionChangedEvent) => void) => Promise<() => void>
				>(),
			},
		},
	}
})

vi.mock("@/shared/api/rpc", () => {
	return { rpc }
})

const makeServer = (id: string, name: string, port: number): ServerConfig => {
	return {
		id,
		name,
		port,
		core: "paper",
		gameVersion: "1.21.4",
		buildNumber: null,
		memoryMinMb: 1024,
		memoryMaxMb: 2048,
		icon: null,
		javaPath: null,
		jvmArgs: null,
		autoStart: false,
		sleepEnabled: false,
		idleTimeoutSeconds: null,
		internalPort: null,
		playitEnabled: false,
		playitSecretKey: null,
		createdAt: 0,
		lastRunAt: null,
	}
}

const alpha = makeServer("alpha", "Alpha", 25565)
const bravo = makeServer("bravo", "Bravo", 25566)
const runningAlpha: RunningServerSummary = {
	serverId: alpha.id,
	pid: 1234,
	port: alpha.port,
	uptimeSeconds: 90,
	status: "running",
}

const ProcessesFixture = () => {
	const processes = useShellRunningProcesses()
	return (
		<ActiveProcessesPopover
			open
			anchorRect={null}
			processes={processes.runningProcesses}
			stoppingIds={processes.stoppingIds}
			isStoppingAll={processes.isStoppingAll}
			onClose={() => {}}
			onStopProcess={processes.stopProcess}
			onStopAll={processes.stopAllProcesses}
		/>
	)
}

const renderServers = (path = "/servers") => {
	const root = createRootRoute()
	const servers = createRoute({
		getParentRoute: () => {
			return root
		},
		path: "/servers",
		validateSearch: serverRoute.options.validateSearch,
		component: serverRoute.options.component,
	})
	const creation = createRoute({
		getParentRoute: () => {
			return servers
		},
		path: "new",
		validateSearch: creationRoute.options.validateSearch,
		component: creationRoute.options.component,
	})
	const router = createRouter({
		routeTree: root.addChildren([servers.addChildren([creation])]),
		history: createMemoryHistory({ initialEntries: [path] }),
	})
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	)
}

beforeEach(() => {
	vi.resetAllMocks()
	defaultRemoteSessionTracker.clear()
	useRemoteConnectionStore.getState().reset()
	vi.spyOn(window, "scrollTo").mockImplementation(() => {})
	rpc.remote.list_peers.mockResolvedValue({
		grantRevision: "0",
		localPeerId: null,
		peers: [],
		pendingPairing: null,
	})
	rpc.events.on_remote_connection_changed.on.mockResolvedValue(() => {})
	rpc.app.get_leftover_servers.mockResolvedValue([])
	rpc.app.get_quit_blockers.mockResolvedValue({ servers: [], games: 0 })
	rpc.servers.get_servers.mockResolvedValue([alpha, bravo])
	rpc.servers.get_server_icon.mockResolvedValue(null)
	rpc.servers.config.get_server_properties.mockImplementation(async (serverId) => {
		return {
			serverPort: serverId === alpha.id ? alpha.port : bravo.port,
			motd: "",
			onlineMode: true,
			difficulty: "normal",
			gamemode: "survival",
			maxPlayers: 20,
			pvp: true,
			viewDistance: 10,
			simulationDistance: 10,
			whiteList: false,
			allowFlight: false,
			spawnProtection: 16,
		}
	})
	rpc.servers.get_running_servers.mockResolvedValue([])
	rpc.bedrock.get_bedrock_client_status.mockResolvedValue({ platform: "windows" })
	rpc.settings.get_system_memory.mockResolvedValue({ totalMb: 8192 })
	rpc.versions.get_available_server_core_versions.mockResolvedValue(["1.21.4"])
})

test.each([false, true])(
	"edits the allowlist with the server offline (sleeping: %s)",
	async (sleeping) => {
		if (sleeping) {
			rpc.app.get_quit_blockers.mockResolvedValue({
				servers: [{ serverId: alpha.id, name: alpha.name, sleeping: true }],
				games: 0,
			})
		}
		rpc.servers.config.get_access_list.mockResolvedValue([])
		rpc.servers.config.add_access_entry.mockResolvedValue([
			{ name: "Alex", uuid: "player-1", level: null, reason: null },
		])
		const user = userEvent.setup()
		renderServers("/servers?server=alpha&tab=players")
		await user.click(await screen.findByRole("tab", { name: "Access" }))
		await user.type(await screen.findByRole("textbox", { name: "Player name" }), "Alex")
		await user.click(screen.getByRole("button", { name: "Add player" }))
		await user.click(screen.getByRole("button", { name: "Confirm" }))

		await waitFor(() => {
			expect(rpc.servers.config.add_access_entry).toHaveBeenCalledWith(
				alpha.id,
				"whitelist",
				"Alex",
			)
		})
		expect(await screen.findByText("Alex", { exact: true })).toBeTruthy()
		expect(rpc.servers.start_server).not.toHaveBeenCalled()
	},
)

test("shows player history, stopped-server guidance, and selectable access lists", async () => {
	rpc.servers.players.get_known_players.mockResolvedValue([
		{ name: "Alex", uuid: "player-1", online: false, lastSeen: null },
	])
	rpc.servers.config.get_access_list.mockResolvedValue([
		{ name: "Alex", uuid: "player-1", level: null, reason: null },
		{ name: "Sam", uuid: "player-2", level: null, reason: null },
	])
	const user = userEvent.setup()
	renderServers("/servers?server=alpha&tab=players")

	const player = await screen.findByRole("button", { name: /Alex/i })
	expect(within(player).getByText("Offline")).toBeTruthy()
	await user.click(screen.getByRole("tab", { name: "Online" }))
	expect(screen.getByText("Live players are shown when the server is running.")).toBeTruthy()
	await user.type(screen.getByRole("textbox", { name: "Search players" }), "alex")

	await user.click(screen.getByRole("tab", { name: "Access" }))
	const listType = screen.getByRole("combobox", { name: "Access list type" })
	expect(within(listType).getByText("Allowlist")).toBeTruthy()
	expect(await screen.findByText("Alex")).toBeTruthy()
	expect(screen.queryByText("Sam")).toBeNull()
	await user.click(screen.getByRole("button", { name: "Remove Alex from the list" }))
	const row = screen.getByRole("listitem")
	expect(within(row).getByText("Remove Alex from this list?")).toBeTruthy()
	await user.click(within(row).getByRole("button", { name: "Cancel" }))
	expect(within(row).queryByRole("button", { name: "Confirm" })).toBeNull()
	await user.click(listType)
	await user.click(await screen.findByRole("option", { name: "Operators" }))
	await waitFor(() => {
		expect(rpc.servers.config.get_access_list).toHaveBeenLastCalledWith(alpha.id, "ops")
	})
})

test("opens plugin details from the empty installed view while installation is locked", async () => {
	rpc.servers.get_running_servers.mockResolvedValue([runningAlpha])
	const icon = "data:image/png;base64,aWNvbg=="
	rpc.servers.get_server_icon.mockResolvedValue(icon)
	rpc.servers.get_companion_status.mockResolvedValue({
		supported: true,
		fileName: "companion.jar",
		enabled: true,
		installedVersion: "1.2.0",
		bundledVersion: "1.2.0",
	})
	rpc.servers.plugins.list_server_plugins.mockResolvedValue([])
	rpc.servers.plugins.search_server_plugins.mockResolvedValue({
		items: [
			{
				id: "example",
				source: "modrinth",
				slug: "example",
				title: "Example plugin",
				description: "A project summary.",
				author: "Example author",
				iconUrl: null,
				downloads: 100,
				categories: [],
				pageUrl: "https://modrinth.com/plugin/example",
				playersNeedIt: false,
			},
		],
		total: 1,
	})
	rpc.servers.plugins.get_server_plugin_page.mockResolvedValue("Project documentation")
	rpc.servers.plugins.get_server_plugin_versions.mockResolvedValue([])
	const user = userEvent.setup()

	renderServers("/servers?server=alpha&tab=plugins")
	expect(await screen.findByText("No additional add-ons installed.")).toBeTruthy()
	expect(screen.getByRole("heading", { name: "Ingot integration" })).toBeTruthy()
	expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull()
	await user.click(await screen.findByRole("button", { name: "Browse catalog" }))
	await waitFor(() => {
		const serverHeader = screen.getByRole("heading", { name: "Alpha", level: 1 }).closest("header")
		expect(serverHeader?.querySelector("img")?.getAttribute("src")).toBe(icon)
	})
	expect(screen.queryByRole("button", { name: "Search" })).toBeNull()
	await user.type(screen.getByRole("textbox", { name: "Search add-ons" }), "example")
	await waitFor(() => {
		expect(rpc.servers.plugins.search_server_plugins).toHaveBeenLastCalledWith(
			alpha.id,
			"modrinth",
			"example",
			"relevance",
			true,
			0,
		)
	})
	await user.click(await screen.findByRole("button", { name: "Example plugin" }))

	const details = await screen.findByRole("region", { name: "Example plugin" })
	expect(screen.queryByRole("dialog")).toBeNull()
	expect(screen.queryByRole("textbox", { name: "Search add-ons" })).toBeNull()
	expect(await within(details).findByText("Project documentation")).toBeTruthy()
	expect(within(details).getByText("Stop the server before installing an add-on.")).toBeTruthy()
	expect(within(details).getByRole("button", { name: /install/i })).toHaveProperty("disabled", true)
	await user.click(within(details).getByRole("button", { name: "Back to browse" }))
	expect(screen.getByRole("textbox", { name: "Search add-ons" })).toHaveProperty("value", "example")
})

test("shows the saved icon and plain-text description for a stopped server", async () => {
	const icon = "data:image/png;base64,aWNvbg=="
	rpc.servers.get_server_icon.mockResolvedValueOnce(icon)
	rpc.servers.config.get_server_properties.mockResolvedValueOnce({
		serverPort: alpha.port,
		motd: "§6Weekend\nworld",
		onlineMode: true,
		difficulty: "normal",
		gamemode: "survival",
		maxPlayers: 20,
		pvp: true,
		viewDistance: 10,
		simulationDistance: 10,
		whiteList: false,
		allowFlight: false,
		spawnProtection: 16,
	})

	renderServers()

	const alphaLink = await screen.findByRole("link", { name: "Alpha" })
	const description = await within(alphaLink).findByText("Weekend world")
	expect(description.style.color).toBe("")
	await waitFor(() => {
		expect(alphaLink.querySelector("img")?.getAttribute("src")).toBe(icon)
	})
	const bravoLink = screen.getByRole("link", { name: "Bravo" })
	expect(within(bravoLink).getByText("Paper · 1.21.4")).toBeTruthy()
	expect(within(bravoLink).queryByText("Weekend world")).toBeNull()
	expect(rpc.servers.ping_server).not.toHaveBeenCalled()
})

test("keeps the last performance history and console output available after stopping", async () => {
	rpc.servers.get_running_servers.mockResolvedValue([runningAlpha])
	rpc.servers.ping_server.mockResolvedValue({
		version: { name: "Paper", protocol: 769 },
		players: { online: 3, max: 20, sample: [{ id: "player-1", name: "Alex" }] },
		motd: "Alpha",
		favicon: null,
		pingMs: 12,
	})
	const stats = {
		cpuPercent: 10,
		memoryMb: 300,
		systemMemoryUsedMb: 1000,
		systemMemoryTotalMb: 8192,
		tps: 20,
	}
	rpc.servers.metrics.get_server_stats.mockResolvedValue([stats, { ...stats, cpuPercent: 25 }])
	rpc.servers.get_server_logs.mockResolvedValue(["Preparing spawn"])
	rpc.servers.stop_server.mockImplementation(async () => {
		rpc.servers.get_running_servers.mockResolvedValue([])
		rpc.servers.get_server_logs.mockResolvedValue(["Preparing spawn", "Shutdown complete"])
	})
	renderServers("/servers?server=alpha")

	expect(await screen.findByText("3 / 20")).toBeTruthy()
	const overviewHeadings = screen.getAllByRole("heading", {
		name: /^(Connect|Console|Server preview|Performance|Storage)$/,
	})
	expect(
		overviewHeadings.map((heading) => {
			return heading.textContent
		}),
	).toEqual(["Server preview", "Connect", "Console", "Performance", "Storage"])
	expect(await screen.findByText("Players online")).toBeTruthy()
	expect(await screen.findByText("25%", { selector: "dd" })).toBeTruthy()
	expect(screen.getAllByText("300 MB", { selector: "dd" })).toHaveLength(3)
	expect(screen.getByText("TPS")).toBeTruthy()

	const user = userEvent.setup()
	const connection = screen.getByRole("button", { name: "Server connection" })
	await user.hover(connection)
	expect(await screen.findByText("12 ms latency")).toBeTruthy()
	await user.unhover(connection)
	await user.hover(screen.getByRole("button", { name: "3 of 20 players online" }))
	expect(await screen.findByText("Alex")).toBeTruthy()

	await user.click(screen.getByRole("button", { name: "Stop" }))
	expect(await screen.findByText("Previous run")).toBeTruthy()
	expect(screen.getByText("Players online")).toBeTruthy()
	expect(screen.getByText("25%", { selector: "dd" })).toBeTruthy()
	expect(screen.queryByText(/JVM memory/)).toBeNull()

	await user.click(screen.getByRole("tab", { name: "Console" }))
	expect(await screen.findByText("Previous session output")).toBeTruthy()
	expect(await screen.findByText(/Shutdown complete/)).toBeTruthy()
})

test("shows category sizes and readable free disk capacity", async () => {
	rpc.servers.metrics.get_server_stats.mockResolvedValue([])
	rpc.servers.get_server_logs.mockResolvedValue([])
	rpc.servers.metrics.get_server_storage.mockResolvedValue({
		totalBytes: 128 * 1024 ** 2,
		categories: [
			{ id: "server", bytes: 96 * 1024 ** 2 },
			{ id: "worlds", bytes: 32 * 1024 ** 2 },
		],
		worlds: [{ name: "Main world", bytes: 32 * 1024 ** 2 }],
		deviceFreeBytes: 640 * 1024 ** 3,
		deviceTotalBytes: 1024 ** 4,
	})
	renderServers("/servers?server=alpha")

	expect(await screen.findByText("640.0 GB free of 1.0 TB on device")).toBeTruthy()
	const worlds = screen.getByText("32.0 MB").closest("li")
	if (!worlds) {
		throw new Error("Expected the Worlds storage category")
	}
	expect(within(worlds).getByText("32.0 MB")).toBeTruthy()
	expect(within(worlds).getByText("25%")).toBeTruthy()
	const user = userEvent.setup()
	const toggle = within(worlds).getByRole("button")
	toggle.focus()
	await user.keyboard("{Enter}")
	expect(toggle.getAttribute("aria-pressed")).toBe("true")
	expect(screen.getByText("Main world")).toBeTruthy()
	await user.click(toggle)
	expect(toggle.getAttribute("aria-pressed")).toBe("false")
	await waitFor(() => {
		expect(screen.queryByText("Main world")).toBeNull()
	})
})

test("lays out all supported charts while the start request is pending", async () => {
	const started = Promise.withResolvers<number>()
	rpc.servers.start_server.mockReturnValue(started.promise)
	rpc.servers.metrics.get_server_stats.mockResolvedValue([])
	renderServers("/servers?server=alpha")

	const user = userEvent.setup()
	await user.click(await screen.findByRole("button", { name: "Start" }))
	await screen.findByText("Players online")
	expect(screen.getByText("CPU")).toBeTruthy()
	expect(screen.getByText("Memory used")).toBeTruthy()
	expect(screen.getByText("TPS")).toBeTruthy()
	expect(screen.getAllByText("Waiting for samples")).toHaveLength(4)
	expect(rpc.servers.ping_server).not.toHaveBeenCalled()

	await act(async () => {
		started.resolve(42)
		await started.promise
	})
})

test("shows and stops a managed server in the background processes popup", async () => {
	rpc.servers.get_running_servers.mockResolvedValue([runningAlpha])
	rpc.servers.stop_server.mockImplementation(async () => {
		rpc.servers.get_running_servers.mockResolvedValue([])
	})
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	render(
		<QueryClientProvider client={client}>
			<ProcessesFixture />
		</QueryClientProvider>,
	)

	const stop = await screen.findByRole("button", { name: "Stop", description: "Alpha" })
	expect(screen.queryByText("Port 25565")).toBeNull()
	expect(screen.queryByRole("button", { name: "Stop All" })).toBeNull()
	const user = userEvent.setup()
	await user.click(stop)
	expect(rpc.servers.stop_server).not.toHaveBeenCalled()
	const prompt = screen.getByRole("group", { name: "Stop Process" })
	await user.click(within(prompt).getByRole("button", { name: "Stop" }))
	await waitFor(() => {
		expect(rpc.servers.stop_server).toHaveBeenCalledWith("alpha")
	})
	expect(await screen.findByText("No active processes")).toBeTruthy()
})

test("lists a sleeping server as waiting for players without a process ID", async () => {
	rpc.app.get_quit_blockers.mockResolvedValue({
		games: 0,
		servers: [{ serverId: alpha.id, name: alpha.name, sleeping: true }],
	})
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	render(
		<QueryClientProvider client={client}>
			<ProcessesFixture />
		</QueryClientProvider>,
	)
	expect(await screen.findByText("Waiting for players")).toBeTruthy()
	expect(screen.queryByText("PID 0")).toBeNull()
	expect(screen.queryByRole("button", { name: "Stop All" })).toBeNull()
})

test("opens creation as a page and preserves the list search when cancelled", async () => {
	renderServers("/servers?action=new&q=Bravo")
	expect(await screen.findByRole("heading", { name: "Create local server" })).toBeTruthy()
	expect(screen.queryByRole("dialog")).toBeNull()
	const user = userEvent.setup()
	await user.type(screen.getByRole("textbox", { name: "Server name" }), "Draft server")
	await user.click(screen.getByRole("tab", { name: /import/i }))
	expect(screen.getByLabelText("Ingot export (.zip)")).toBeTruthy()
	await user.click(screen.getByRole("tab", { name: /create/i }))
	expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Server name" }).value).toBe(
		"Draft server",
	)
	await user.click(screen.getByRole("combobox", { name: "Server core" }))
	const fabric = await screen.findByRole("option", { name: "Fabric" })
	expect(fabric.querySelector("img")?.getAttribute("src")).toBe("/loaders/fabric.svg")
	await user.keyboard("{Escape}")
	await user.click(screen.getByRole("button", { name: "Cancel" }))
	expect(await screen.findByRole("link", { name: "Bravo" })).toBeTruthy()
	expect(screen.queryByRole("link", { name: "Alpha" })).toBeNull()
})

test("a legacy removal link needs confirmation and keeps files by default", async () => {
	rpc.servers.delete_server.mockImplementation(async () => {
		rpc.servers.get_servers.mockResolvedValue([bravo])
	})
	renderServers("/servers?delete=alpha&tab=console")

	const dialog = await screen.findByRole("dialog", { name: "Remove Alpha?" })
	expect(rpc.servers.delete_server).not.toHaveBeenCalled()
	const checkbox = within(dialog).getByRole<HTMLInputElement>("checkbox")
	expect(checkbox.checked).toBe(false)
	const remove = within(dialog).getByRole("button", { name: "Remove server" })
	await within(dialog).findByText(
		"This removes the server from Ingot. Its files and worlds are kept unless you choose to delete them.",
	)
	await userEvent.click(remove)

	expect(rpc.servers.delete_server).toHaveBeenCalledExactlyOnceWith(alpha.id, false)
	expect(await screen.findByRole("link", { name: "Bravo" })).toBeTruthy()
})

afterEach(() => {
	vi.restoreAllMocks()
})

test("opens row addresses independently from the overview link", async () => {
	renderServers()
	const user = userEvent.setup()
	const overview = await screen.findByRole("link", { name: "Alpha" })
	const row = overview.closest("article")
	if (!row) {
		throw new Error("Expected Alpha in the server list")
	}

	await user.click(within(row).getByRole("button", { name: "Addresses" }))
	expect(await screen.findByText("This device")).toBeTruthy()
	expect(screen.getByRole("link", { name: "Bravo" })).toBeTruthy()
	await user.keyboard("{Escape}")
	await user.click(overview)
	expect(await screen.findByRole("heading", { name: "Server preview" })).toBeTruthy()
})

test("starts the selected managed server and keeps other servers available", async () => {
	const started = Promise.withResolvers<number>()
	rpc.servers.start_server.mockReturnValue(started.promise)
	renderServers()

	const articles = await screen.findAllByRole("article")
	const [alphaRow, bravoRow] = articles
	if (!alphaRow || !bravoRow) {
		throw new Error("Expected two managed servers")
	}
	const user = userEvent.setup()
	expect((await within(alphaRow).findAllByText("Stopped")).length).toBeGreaterThan(0)
	await user.click(within(alphaRow).getByRole("button", { name: "Start" }))

	expect(rpc.servers.start_server).toHaveBeenCalledExactlyOnceWith(alpha.id)
	expect(within(alphaRow).getByRole("button", { name: "Updating…" }).hasAttribute("disabled")).toBe(
		true,
	)
	expect(within(bravoRow).getByRole("button", { name: "Start" }).hasAttribute("disabled")).toBe(
		false,
	)

	rpc.servers.get_running_servers.mockResolvedValue([
		{ serverId: alpha.id, port: alpha.port, pid: 42, status: "running", uptimeSeconds: 0 },
	])
	await act(async () => {
		started.resolve(42)
		await started.promise
	})

	expect(await within(alphaRow).findByRole("button", { name: "Stop" })).toBeTruthy()
	expect(within(bravoRow).getAllByText("Stopped").length).toBeGreaterThan(0)

	rpc.servers.stop_server.mockImplementation(async () => {
		rpc.servers.get_running_servers.mockResolvedValue([])
	})
	await user.click(within(alphaRow).getByRole("button", { name: "Stop" }))

	expect(rpc.servers.stop_server).toHaveBeenCalledExactlyOnceWith(alpha.id)
	expect((await within(alphaRow).findAllByText("Stopped")).length).toBeGreaterThan(0)
})

test("opens the requested console and preserves catalog filters on return", async () => {
	rpc.servers.get_server_logs.mockImplementation(async (id) => {
		return [`Output for ${id}`]
	})
	renderServers("/servers?q=Bravo&server=bravo&tab=console")

	expect(await screen.findByText("Output for bravo")).toBeTruthy()
	expect(rpc.servers.get_server_logs).toHaveBeenCalledWith(bravo.id)
	expect(rpc.servers.get_server_logs).not.toHaveBeenCalledWith(alpha.id)

	await userEvent.click(screen.getByRole("link", { name: "Back to servers" }))
	expect(await screen.findByRole("link", { name: "Bravo" })).toBeTruthy()
	expect(screen.queryByRole("link", { name: "Alpha" })).toBeNull()
})

test("blocks starts when runtime status could not be verified", async () => {
	rpc.app.get_leftover_servers.mockRejectedValue(new Error("Process check unavailable"))
	renderServers()

	expect((await screen.findByRole("alert")).textContent).toContain("Process check unavailable")
	const starts = await screen.findAllByRole("button", { name: "Start" })
	expect(
		starts.every((button) => {
			return button.hasAttribute("disabled")
		}),
	).toBe(true)
	expect(rpc.servers.start_server).not.toHaveBeenCalled()
})

test("distinguishes sleeping servers and previous-session processes from stopped ones", async () => {
	rpc.app.get_quit_blockers.mockResolvedValue({
		servers: [{ serverId: alpha.id, name: alpha.name, sleeping: true }],
		games: 0,
	})
	rpc.app.get_leftover_servers.mockResolvedValue([
		{ serverId: bravo.id, name: bravo.name, pid: 51, startedAt: 1000 },
	])
	renderServers()

	expect(await screen.findByRole("button", { name: "Wake" })).toBeTruthy()
	expect(screen.getAllByText("Previous session").length).toBeGreaterThan(0)
	expect(screen.getByRole("button", { name: "Start" }).hasAttribute("disabled")).toBe(true)
})
test("stops a sleeping server directly without waking it first", async () => {
	rpc.app.get_quit_blockers.mockResolvedValue({
		servers: [{ serverId: alpha.id, name: alpha.name, sleeping: true }],
		games: 0,
	})
	rpc.servers.get_server_logs.mockResolvedValue([])
	rpc.servers.stop_server.mockImplementation(async () => {
		rpc.app.get_quit_blockers.mockResolvedValue({ servers: [], games: 0 })
	})
	renderServers("/servers?server=alpha&tab=console")
	const stop = await screen.findByRole("button", { name: "Stop" })
	await userEvent.click(stop)

	expect(rpc.servers.stop_server).toHaveBeenCalledExactlyOnceWith(alpha.id)
	expect(rpc.servers.start_server).not.toHaveBeenCalled()
	expect(await screen.findByText("Stopped")).toBeTruthy()
})
