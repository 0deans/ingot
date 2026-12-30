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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type {
	LeftoverServer,
	QuitRequest,
	RemoteActionCategory,
	RemoteConnectResult,
	RemoteConnectionChangedEvent,
	RemoteGrantLevel,
	RemoteMutationAction,
	RemoteOperationResult,
	RemoteServerLifecycleState,
	RemoteServerMetrics,
	RemoteServerSummary,
	RemoteServersPage,
	RemoteStreamEvent,
	RemoteSubscribeResult,
	RemoteSubscriptionKind,
	RemoteTrustSummary,
	RunningServerSummary,
	ServerConfig,
	ServerProperties,
	ServerStats,
	ServerStorage,
} from "@/bindings"
import {
	defaultRemoteSessionTracker,
	remoteServerKeys,
} from "@/features/servers/api/remoteServersApi"
import { serverKeys } from "@/features/servers/api/serversApi"
import { useRemoteConnectionBridge } from "@/features/servers/hooks/useRemoteConnections"
import { useRemoteConnectionStore } from "@/features/servers/stores/remoteConnectionStore"
import { Route as serverRoute } from "@/routes/servers"
import { Route as creationRoute } from "@/routes/servers/new"
import { successfulRemoteOperation } from "./remote-operation.fixture"

const { rpc, connectionListeners, streamListeners, emitConnectionChanged, emitStreamEvent } =
	vi.hoisted(() => {
		const connListeners = new Set<(event: RemoteConnectionChangedEvent) => void>()
		const strListeners = new Set<(event: RemoteStreamEvent) => void>()
		return {
			connectionListeners: connListeners,
			streamListeners: strListeners,
			emitConnectionChanged: (event: RemoteConnectionChangedEvent) => {
				for (const listener of Array.from(connListeners)) {
					listener(event)
				}
			},
			emitStreamEvent: (event: RemoteStreamEvent) => {
				for (const listener of Array.from(strListeners)) {
					listener(event)
				}
			},
			rpc: {
				app: {
					get_leftover_servers: vi.fn<() => Promise<LeftoverServer[]>>(),
					get_quit_blockers: vi.fn<() => Promise<QuitRequest>>(),
				},
				servers: {
					get_servers: vi.fn<() => Promise<ServerConfig[]>>(),
					get_running_servers: vi.fn<() => Promise<RunningServerSummary[]>>(),
					get_server_icon: vi.fn<(serverId: string) => Promise<string | null>>(),
					get_server_logs: vi.fn<(serverId: string) => Promise<string[]>>(),
					start_server: vi.fn<(serverId: string) => Promise<number>>(),
					stop_server: vi.fn<(serverId: string) => Promise<void>>(),
					delete_server: vi.fn<(serverId: string, deleteFiles: boolean) => Promise<void>>(),
					ping_server: vi.fn(),
					get_companion_status: vi.fn(),
					config: {
						get_server_properties: vi.fn<(serverId: string) => Promise<ServerProperties>>(),
					},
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
				remote: {
					list_peers: vi.fn<() => Promise<RemoteTrustSummary>>(),
					connect_peer: vi.fn<(peerId: string) => Promise<RemoteConnectResult>>(),
					disconnect_peer: vi.fn<(sessionId: string) => Promise<null>>(),
					list_remote_servers:
						vi.fn<
							(
								sessionId: string,
								cursor: string | null,
								limit: number | null,
							) => Promise<RemoteServersPage>
						>(),
					subscribe_remote:
						vi.fn<
							(
								sessionId: string,
								serverId: string,
								kind: RemoteSubscriptionKind,
							) => Promise<RemoteSubscribeResult>
						>(),
					unsubscribe_remote: vi.fn<(sessionId: string, subscriptionId: string) => Promise<null>>(),
					run_remote_action:
						vi.fn<
							(
								sessionId: string,
								serverId: string,
								operationId: string,
								action: RemoteMutationAction,
							) => Promise<RemoteOperationResult>
						>(),
					get_remote_operation:
						vi.fn<(sessionId: string, operationId: string) => Promise<RemoteOperationResult>>(),
				},
				events: {
					on_remote_connection_changed: Object.assign(vi.fn(), {
						on: vi.fn((listener: (event: RemoteConnectionChangedEvent) => void) => {
							connListeners.add(listener)
							return Promise.resolve(() => {
								connListeners.delete(listener)
							})
						}),
					}),
					on_remote_stream_event: {
						on: vi.fn((listener: (event: RemoteStreamEvent) => void) => {
							strListeners.add(listener)
							return Promise.resolve(() => {
								strListeners.delete(listener)
							})
						}),
					},
				},
			},
		}
	})

vi.mock("@/shared/api/rpc", () => {
	return { rpc }
})

const SHARED_SERVER_ID = "srv-1"
const PEER_ALPHA = "aa".repeat(32)
const PEER_BETA = "bb".repeat(32)

const LOCAL_SERVER: ServerConfig = {
	id: SHARED_SERVER_ID,
	name: "Local Survival",
	port: 25565,
	core: "paper",
	gameVersion: "1.21.4",
	buildNumber: null,
	memoryMinMb: 1024,
	memoryMaxMb: 4096,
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

const makeRemoteSummary = (input: {
	serverId?: string
	displayName: string
	lifecycleState: RemoteServerLifecycleState
	effectiveGrant: RemoteGrantLevel
	supportedActions: RemoteActionCategory[]
}): RemoteServerSummary => {
	return {
		serverId: input.serverId ?? SHARED_SERVER_ID,
		displayName: input.displayName,
		lifecycleState: input.lifecycleState,
		effectiveGrant: input.effectiveGrant,
		supportedActions: input.supportedActions,
	}
}

const ALPHA_SUMMARY = makeRemoteSummary({
	displayName: "Alpha Survival",
	lifecycleState: "running",
	effectiveGrant: "view",
	supportedActions: ["list", "viewStatus", "subscribeMetrics"],
})

const BETA_SUMMARY = makeRemoteSummary({
	displayName: "Beta Survival",
	lifecycleState: "running",
	effectiveGrant: "admin",
	supportedActions: [
		"list",
		"viewStatus",
		"subscribeMetrics",
		"start",
		"stop",
		"subscribeLogs",
		"consoleCommand",
	],
})

const ConnectionBridge = () => {
	useRemoteConnectionBridge()
	return null
}

const renderServersApp = (initialPath = "/servers") => {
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
	const settingsRemote = createRoute({
		getParentRoute: () => {
			return root
		},
		path: "/settings/remote",
		component: () => {
			return <div>Remote Settings</div>
		},
	})

	const router = createRouter({
		routeTree: root.addChildren([servers.addChildren([creation]), settingsRemote]),
		history: createMemoryHistory({ initialEntries: [initialPath] }),
	})
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

	const view = render(
		<QueryClientProvider client={queryClient}>
			<ConnectionBridge />
			<RouterProvider router={router} />
		</QueryClientProvider>,
	)

	return { queryClient, router, ...view }
}

const setVisibility = (visibility: DocumentVisibilityState) => {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		value: visibility,
	})
	document.dispatchEvent(new Event("visibilitychange"))
}

beforeEach(() => {
	vi.resetAllMocks()
	connectionListeners.clear()
	streamListeners.clear()
	defaultRemoteSessionTracker.clear()
	useRemoteConnectionStore.getState().reset()
	localStorage.clear()
	sessionStorage.clear()
	setVisibility("visible")
	vi.spyOn(window, "scrollTo").mockImplementation(() => {})

	rpc.events.on_remote_connection_changed.on.mockImplementation((listener) => {
		connectionListeners.add(listener)
		return Promise.resolve(() => {
			connectionListeners.delete(listener)
		})
	})
	rpc.events.on_remote_stream_event.on.mockImplementation((listener) => {
		streamListeners.add(listener)
		return Promise.resolve(() => {
			streamListeners.delete(listener)
		})
	})

	rpc.app.get_leftover_servers.mockResolvedValue([])
	rpc.app.get_quit_blockers.mockResolvedValue({ servers: [], games: 0 })
	rpc.servers.get_servers.mockResolvedValue([LOCAL_SERVER])
	rpc.servers.get_running_servers.mockResolvedValue([])
	rpc.servers.get_server_icon.mockResolvedValue(null)
	rpc.servers.get_server_logs.mockResolvedValue(["Local line"])
	rpc.servers.metrics.get_server_stats.mockResolvedValue([])
	rpc.servers.metrics.get_server_storage.mockResolvedValue({
		totalBytes: 0,
		categories: [],
		worlds: [],
		deviceFreeBytes: 1000,
		deviceTotalBytes: 2000,
	})
	rpc.servers.config.get_server_properties.mockResolvedValue({
		serverPort: 25565,
		motd: "Local MOTD",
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

	rpc.remote.list_peers.mockResolvedValue({
		grantRevision: "5",
		localPeerId: "cc".repeat(32),
		peers: [
			{
				peerId: PEER_ALPHA,
				displayName: "Alpha Host",
				pairedAtUnixMs: 1_700_000_000_000,
				lastContactUnixMs: 1_700_000_100_000,
				grants: [{ serverId: SHARED_SERVER_ID, level: "view" }],
				lastKnownAddresses: [],
				manualAddresses: [],
			},
			{
				peerId: PEER_BETA,
				displayName: "Beta Host",
				pairedAtUnixMs: 1_700_000_000_000,
				lastContactUnixMs: null,
				grants: [{ serverId: SHARED_SERVER_ID, level: "admin" }],
				lastKnownAddresses: [],
				manualAddresses: [],
			},
		],
		pendingPairing: null,
	})

	rpc.remote.connect_peer.mockImplementation(async (peerId) => {
		if (peerId === PEER_ALPHA) {
			return {
				sessionId: "sess-alpha-1",
				peerId: PEER_ALPHA,
				state: "connected",
				pathKind: "direct",
				negotiatedCapabilities: ["catalog", "metrics", "statusStream", "metricsStream"],
			}
		}
		return {
			sessionId: "sess-beta-1",
			peerId: PEER_BETA,
			state: "connected",
			pathKind: "relay",
			negotiatedCapabilities: ["catalog", "metrics", "statusStream", "metricsStream", "logStream"],
		}
	})

	rpc.remote.disconnect_peer.mockResolvedValue(null)
	rpc.remote.unsubscribe_remote.mockResolvedValue(null)

	rpc.remote.list_remote_servers.mockImplementation(async (sessionId) => {
		if (sessionId.startsWith("sess-alpha")) {
			return {
				sessionId,
				peerId: PEER_ALPHA,
				servers: [ALPHA_SUMMARY],
				nextCursor: null,
				grantRevision: "5",
				authorized: true,
			}
		}
		return {
			sessionId,
			peerId: PEER_BETA,
			servers: [BETA_SUMMARY],
			nextCursor: null,
			grantRevision: "5",
			authorized: true,
		}
	})

	rpc.remote.subscribe_remote.mockImplementation(async (sessionId, serverId, kind) => {
		const isAlpha = sessionId.startsWith("sess-alpha")
		const summary = isAlpha ? ALPHA_SUMMARY : BETA_SUMMARY
		if (kind === "status") {
			return {
				subscriptionId: `sub-status-${sessionId}`,
				sessionId,
				serverId,
				kind: "status",
				baselineCursor: 0,
				baseline: { kind: "status", summary },
			}
		}
		if (kind === "metrics") {
			const metrics: RemoteServerMetrics = isAlpha
				? {
						sampleTimeUnixMs: 1_700_000_200_000,
						cpuPercent: 12.5,
						memoryMb: 512,
						tps: null,
						onlinePlayers: 0,
					}
				: {
						sampleTimeUnixMs: 1_700_000_200_000,
						cpuPercent: 48,
						memoryMb: 2048,
						tps: 19.8,
						onlinePlayers: 7,
					}
			return {
				subscriptionId: `sub-metrics-${sessionId}`,
				sessionId,
				serverId,
				kind: "metrics",
				baselineCursor: 0,
				baseline: { kind: "metrics", summary, metrics },
			}
		}
		if (isAlpha) {
			return Promise.reject({ kind: "unauthorized", message: "Logs require Admin" })
		}
		return {
			subscriptionId: `sub-logs-${sessionId}`,
			sessionId,
			serverId,
			kind: "logs",
			baselineCursor: 0,
			baseline: { kind: "logs" },
		}
	})
})

afterEach(() => {
	setVisibility("visible")
	vi.restoreAllMocks()
})

describe("remote servers workspace & isolation", () => {
	it("handles a disconnect while the user is on another route", async () => {
		const user = userEvent.setup()
		const { router, queryClient } = renderServersApp(
			`/servers?source=remote&peer=${PEER_BETA}&server=${SHARED_SERVER_ID}`,
		)
		await user.click(await screen.findByRole("button", { name: "Reconnect" }))
		const key = remoteServerKeys.list(PEER_BETA, "sess-beta-1")
		await waitFor(() => {
			expect(queryClient.getQueryData(key)).toBeDefined()
		})
		await act(async () => {
			await router.navigate({ to: "/settings/remote" })
		})
		await screen.findByText("Remote Settings")
		act(() => {
			emitConnectionChanged({
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				state: "disconnected",
				pathKind: "relay",
				reason: "Connection timed out",
			})
		})
		expect(queryClient.getQueryData(key)).toBeUndefined()
		await act(async () => {
			router.history.back()
		})
		expect(await screen.findByText("Connection timed out")).toBeTruthy()
	})

	it("recovers after a network reset and cancels further retries on disconnect", async () => {
		const user = userEvent.setup()
		renderServersApp(`/servers?source=remote&peer=${PEER_BETA}&server=${SHARED_SERVER_ID}`)
		await user.click(await screen.findByRole("button", { name: "Reconnect" }))
		await waitFor(() => {
			expect(rpc.remote.list_remote_servers).toHaveBeenCalled()
		})
		const resetConnection = (sessionId: string) => {
			emitConnectionChanged({
				peerId: PEER_BETA,
				sessionId,
				state: "disconnected",
				pathKind: "direct",
				reason: "Connection reset by peer",
			})
		}
		rpc.remote.connect_peer.mockRejectedValueOnce({
			kind: "providerUnavailable",
			message: "Offline",
		})
		rpc.remote.connect_peer.mockResolvedValueOnce({
			peerId: PEER_BETA,
			sessionId: "recovered",
			pathKind: "direct",
			state: "connected",
			negotiatedCapabilities: ["catalog"],
		})
		vi.useFakeTimers()
		try {
			await act(async () => {
				resetConnection("sess-beta-1")
				await vi.advanceTimersByTimeAsync(7_000)
			})
			const recovered = useRemoteConnectionStore.getState().sessionsByPeer[PEER_BETA]
			expect(recovered?.sessionId).toBe("recovered")
			await act(async () => {
				resetConnection("recovered")
				useRemoteConnectionStore.getState().setPeerDisconnected(PEER_BETA)
				await vi.advanceTimersByTimeAsync(10_000)
			})
			expect(rpc.remote.connect_peer).toHaveBeenCalledTimes(3)
		} finally {
			vi.useRealTimers()
		}
	})

	it("does not publish a session that closed before connect returned", async () => {
		const user = userEvent.setup()
		const pending = Promise.withResolvers<RemoteConnectResult>()
		rpc.remote.connect_peer.mockReturnValueOnce(pending.promise)
		renderServersApp(`/servers?source=remote&peer=${PEER_BETA}&server=${SHARED_SERVER_ID}`)
		await user.click(await screen.findByRole("button", { name: "Reconnect" }))
		await waitFor(() => {
			expect(rpc.remote.connect_peer).toHaveBeenCalledWith(PEER_BETA)
		})
		const session = { peerId: PEER_BETA, sessionId: "early-close", pathKind: "direct" } as const
		await act(async () => {
			emitConnectionChanged({
				...session,
				state: "disconnected",
				reason: "Connection reset by peer",
			})
			pending.resolve({ ...session, state: "connected", negotiatedCapabilities: ["catalog"] })
			await pending.promise
		})
		expect(await screen.findByText("Connection reset by peer")).toBeTruthy()
		expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy()
		expect(rpc.remote.list_remote_servers).not.toHaveBeenCalled()
	})

	it("isolates local and two remote servers sharing srv-1, shows distinct metrics (0 vs null), and switches cleanly", async () => {
		const user = userEvent.setup()
		renderServersApp("/servers")

		// Local server appears under This device alongside collapsible paired hosts.
		expect(await screen.findByRole("link", { name: "Local Survival" })).toBeTruthy()
		const alphaSection = screen.getByRole("region", { name: "Alpha Host" })
		const betaSection = screen.getByRole("region", { name: "Beta Host" })

		expect(within(alphaSection).getByText("Disconnected")).toBeTruthy()
		expect(within(betaSection).getByText(/Last contact: Never/)).toBeTruthy()

		// Connect both Alpha and Beta.
		await user.click(within(alphaSection).getByRole("button", { name: "Connect" }))
		expect(await within(alphaSection).findByText("Direct")).toBeTruthy()
		expect(await within(alphaSection).findByText("Alpha Survival")).toBeTruthy()

		await user.click(within(betaSection).getByRole("button", { name: "Connect" }))
		expect(await within(betaSection).findByText("Relayed")).toBeTruthy()
		expect(await within(betaSection).findByText("Beta Survival")).toBeTruthy()

		// Collapse and re-expand Alpha host section.
		const alphaToggle = within(alphaSection).getByRole("button", { expanded: true })
		await user.click(alphaToggle)
		expect(within(alphaSection).queryByText("Alpha Survival")).toBeNull()
		await user.click(alphaToggle)
		expect(within(alphaSection).getByText("Alpha Survival")).toBeTruthy()

		// Clear local RPC counters before opening remote servers.
		rpc.servers.get_server_logs.mockClear()
		rpc.servers.metrics.get_server_stats.mockClear()
		rpc.servers.get_server_icon.mockClear()
		rpc.servers.config.get_server_properties.mockClear()

		// Select Alpha srv-1 (View grant: 0 onlinePlayers vs null TPS -> Unavailable).
		await user.click(
			within(alphaSection).getByRole("link", { name: "Alpha Survival (Alpha Host)" }),
		)
		expect(await screen.findByRole("heading", { name: "Alpha Survival", level: 1 })).toBeTruthy()
		expect(screen.getByText("View")).toBeTruthy()
		const viewAccess = within(screen.getByRole("region", { name: "Server access" }))
		expect(viewAccess.getByText("List, Status, and Metrics")).toBeTruthy()
		expect(viewAccess.queryByText("Server controls")).toBeNull()
		expect(screen.getAllByText("12.5%").length).toBeGreaterThan(0)
		expect(screen.getAllByText("512 MB").length).toBeGreaterThan(0)
		expect(screen.getByText("Players online").closest("figcaption")?.textContent).toBe(
			"Players online0",
		)
		expect(screen.getByText("Unavailable", { selector: "dd" })).toBeTruthy()
		expect(screen.queryByRole("tab", { name: "Console" })).toBeNull()
		expect(screen.queryByRole("button", { name: "Start" })).toBeNull()
		expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull()
		expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull()

		// No local hooks or logs subscription called for Alpha.
		expect(rpc.servers.get_server_logs).not.toHaveBeenCalled()
		expect(rpc.servers.metrics.get_server_stats).not.toHaveBeenCalled()
		expect(rpc.servers.get_server_icon).not.toHaveBeenCalled()
		expect(rpc.servers.config.get_server_properties).not.toHaveBeenCalled()
		expect(rpc.remote.subscribe_remote).not.toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			"logs",
		)

		// Navigate back and open Beta srv-1 (Admin grant).
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		const betaAfterReturn = await screen.findByRole("region", { name: "Beta Host" })
		await user.click(
			within(betaAfterReturn).getByRole("link", { name: "Beta Survival (Beta Host)" }),
		)
		expect(await screen.findByRole("heading", { name: "Beta Survival", level: 1 })).toBeTruthy()
		expect(screen.getByText("Admin")).toBeTruthy()
		const adminAccess = within(screen.getByRole("region", { name: "Server access" }))
		expect(adminAccess.getByText("Start and Stop")).toBeTruthy()
		expect(adminAccess.getByText("Console commands")).toBeTruthy()
		expect(rpc.remote.subscribe_remote).not.toHaveBeenCalledWith(
			"sess-beta-1",
			SHARED_SERVER_ID,
			"logs",
		)
		expect(screen.getAllByText("48%").length).toBeGreaterThan(0)
		expect(screen.getAllByText("2,048 MB").length).toBeGreaterThan(0)
		expect(screen.getAllByText("19.8").length).toBeGreaterThan(0)
		expect(screen.getByText("Players online").closest("figcaption")?.textContent).toBe(
			"Players online7",
		)
		expect(screen.getByRole("tab", { name: "Console" })).toBeTruthy()

		// Still zero local server calls for remote srv-1.
		expect(rpc.servers.get_server_logs).not.toHaveBeenCalled()
		expect(rpc.servers.metrics.get_server_stats).not.toHaveBeenCalled()

		// Navigate back and open Local srv-1.
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		await user.click(await screen.findByRole("link", { name: "Local Survival" }))
		expect(await screen.findByRole("heading", { name: "Local Survival", level: 1 })).toBeTruthy()
		expect(screen.getByRole("tab", { name: "Settings" })).toBeTruthy()
	})

	it("opens logs ONLY for Admin when console is visible, renders untrusted text & gaps, and cleans up on close/background/navigation/downgrade", async () => {
		const user = userEvent.setup()

		// 1. Direct navigation to Alpha (View) with &tab=console must NEVER subscribe to logs.
		renderServersApp(
			`/servers?source=remote&peer=${PEER_ALPHA}&server=${SHARED_SERVER_ID}&tab=console`,
		)
		expect(await screen.findByRole("button", { name: "Reconnect" })).toBeTruthy()
		await user.click(screen.getByRole("button", { name: "Reconnect" }))
		expect(
			await screen.findByText("Admin access is required to view the live console."),
		).toBeTruthy()
		expect(rpc.remote.subscribe_remote).not.toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			"logs",
		)

		// 2. Switch to Beta (Admin) via Back -> Connect -> Beta Survival.
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		const betaSection = await screen.findByRole("region", { name: "Beta Host" })
		await user.click(within(betaSection).getByRole("button", { name: "Connect" }))
		await user.click(
			await within(betaSection).findByRole("link", { name: "Beta Survival (Beta Host)" }),
		)
		expect(await screen.findByRole("heading", { name: "Beta Survival", level: 1 })).toBeTruthy()

		// Logs are NOT subscribed while on Overview.
		expect(rpc.remote.subscribe_remote).not.toHaveBeenCalledWith(
			"sess-beta-1",
			SHARED_SERVER_ID,
			"logs",
		)

		// Open Console -> logs subscription starts.
		await user.click(screen.getByRole("tab", { name: "Console" }))
		await waitFor(() => {
			expect(rpc.remote.subscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				SHARED_SERVER_ID,
				"logs",
			)
		})

		// Emit untrusted HTML-like log line and a LogGap marker.
		act(() => {
			emitStreamEvent({
				sessionId: "sess-beta-1",
				subscriptionId: "sub-logs-sess-beta-1",
				serverId: SHARED_SERVER_ID,
				kind: "logs",
				sequence: 1,
				payload: {
					type: "logLine",
					severity: "warn",
					text: "<script>alert('xss')</script> joined",
					truncated: false,
				},
			})
			emitStreamEvent({
				sessionId: "sess-beta-1",
				subscriptionId: "sub-logs-sess-beta-1",
				serverId: SHARED_SERVER_ID,
				kind: "logs",
				sequence: 2,
				payload: {
					type: "logGap",
					droppedCount: 5,
				},
			})
		})

		expect(screen.getByRole("heading", { name: "Session output" })).toBeTruthy()
		const region = screen.getByRole("region", { name: "Live console" })
		expect(within(region).getByText("<script>alert('xss')</script> joined")).toBeTruthy()
		expect(region.querySelector("script")).toBeNull()
		expect(within(region).getByText("[Dropped 5 log lines]")).toBeTruthy()
		expect(localStorage.length).toBe(0)
		expect(sessionStorage.length).toBe(0)

		// Close console -> unsubscribes logs immediately.
		await user.click(screen.getByRole("button", { name: "Close console" }))
		await waitFor(() => {
			expect(rpc.remote.unsubscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				"sub-logs-sess-beta-1",
			)
		})

		// Reopen console, verify fresh state (no stale logs from before close), then background document.
		rpc.remote.unsubscribe_remote.mockClear()
		await user.click(screen.getByRole("tab", { name: "Console" }))
		await waitFor(() => {
			expect(rpc.remote.subscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				SHARED_SERVER_ID,
				"logs",
			)
		})
		expect(screen.queryByText("<script>alert('xss')</script> joined")).toBeNull()

		act(() => {
			setVisibility("hidden")
		})
		await waitFor(() => {
			expect(rpc.remote.unsubscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				"sub-logs-sess-beta-1",
			)
		})
		expect(
			screen.getByText("Live console stream is paused while this page is inactive."),
		).toBeTruthy()

		// Restore visibility -> logs resubscribe, then downgrade Beta grant via statusReconciled -> unsubscribes!
		act(() => {
			setVisibility("visible")
		})
		await waitFor(() => {
			expect(screen.getByRole("region", { name: "Live console" })).toBeTruthy()
		})
		rpc.remote.unsubscribe_remote.mockClear()

		act(() => {
			emitStreamEvent({
				sessionId: "sess-beta-1",
				subscriptionId: "sub-status-sess-beta-1",
				serverId: SHARED_SERVER_ID,
				kind: "status",
				sequence: 1,
				payload: {
					type: "statusReconciled",
					summary: makeRemoteSummary({
						displayName: "Beta Survival",
						lifecycleState: "running",
						effectiveGrant: "view",
						supportedActions: ["list", "viewStatus", "subscribeMetrics"],
					}),
				},
			})
		})

		await waitFor(() => {
			expect(rpc.remote.unsubscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				"sub-logs-sess-beta-1",
			)
		})
		expect(screen.getByText("Admin access is required to view the live console.")).toBeTruthy()
	})

	it("never falls back to local srv-1 on incomplete selection, disconnect, revocation, and reconnects cleanly", async () => {
		const user = userEvent.setup()

		// 1. Incomplete remote selection (?source=remote&server=srv-1 without peer) never opens local srv-1.
		const first = renderServersApp(`/servers?source=remote&server=${SHARED_SERVER_ID}`)
		expect(
			await screen.findByText("The requested remote server link is incomplete or invalid."),
		).toBeTruthy()
		expect(screen.queryByRole("heading", { name: "Local Survival" })).toBeNull()
		first.unmount()

		// 2. Open Beta srv-1, connect, then receive backend disconnect event -> never falls back to local.
		const { queryClient } = renderServersApp(
			`/servers?source=remote&peer=${PEER_BETA}&server=${SHARED_SERVER_ID}&tab=console`,
		)
		await user.click(await screen.findByRole("button", { name: "Reconnect" }))
		await waitFor(() => {
			expect(rpc.remote.subscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				SHARED_SERVER_ID,
				"logs",
			)
		})

		act(() => {
			emitConnectionChanged({
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				state: "disconnected",
				pathKind: "relay",
				reason: "Host closed connection",
			})
		})

		expect(await screen.findByText("Host closed connection")).toBeTruthy()
		expect(screen.queryByRole("heading", { name: "Local Survival" })).toBeNull()
		expect(
			queryClient.getQueryData(remoteServerKeys.list(PEER_BETA, "sess-beta-1")),
		).toBeUndefined()
		await waitFor(() => {
			expect(rpc.remote.unsubscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				"sub-logs-sess-beta-1",
			)
		})

		// Reconnect with a new session ID -> fresh workspace, zero stale logs.
		rpc.remote.connect_peer.mockResolvedValueOnce({
			sessionId: "sess-beta-2",
			peerId: PEER_BETA,
			state: "connected",
			pathKind: "direct",
			negotiatedCapabilities: ["catalog", "metrics", "statusStream", "metricsStream", "logStream"],
		})
		await user.click(screen.getByRole("button", { name: "Reconnect" }))
		await waitFor(() => {
			expect(rpc.remote.subscribe_remote).toHaveBeenCalledWith(
				"sess-beta-2",
				SHARED_SERVER_ID,
				"logs",
			)
		})
		expect(screen.getByText("Direct")).toBeTruthy()

		// Revoke peer locally (disappears from list_peers) -> immediately clears & shows revoked notice, never local!
		rpc.remote.list_peers.mockResolvedValueOnce({
			grantRevision: "6",
			localPeerId: "cc".repeat(32),
			peers: [],
			pendingPairing: null,
		})
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: ["remote", "peers"] })
		})

		expect(
			await screen.findByText("This device is no longer paired or access has been revoked."),
		).toBeTruthy()
		expect(screen.queryByRole("heading", { name: "Local Survival" })).toBeNull()
	})

	it("renders loading, authorized empty list, denied, and offline/stale/unavailable states cleanly", async () => {
		const user = userEvent.setup()
		const deferredAlphaList = Promise.withResolvers<RemoteServersPage>()

		rpc.remote.list_remote_servers.mockImplementation((sessionId) => {
			if (sessionId.startsWith("sess-alpha")) {
				return deferredAlphaList.promise
			}
			return Promise.reject({ kind: "providerUnavailable", message: "Beta host is offline" })
		})

		renderServersApp("/servers")

		const alphaSection = await screen.findByRole("region", { name: "Alpha Host" })
		const betaSection = screen.getByRole("region", { name: "Beta Host" })

		// Connect Alpha -> shows loading state before catalog resolves.
		await user.click(within(alphaSection).getByRole("button", { name: "Connect" }))
		expect(await within(alphaSection).findByText("Loading remote servers…")).toBeTruthy()

		// Resolve Alpha with authorized empty list (NOT an error).
		await act(async () => {
			deferredAlphaList.resolve({
				sessionId: "sess-alpha-1",
				peerId: PEER_ALPHA,
				servers: [],
				nextCursor: null,
				grantRevision: "5",
				authorized: true,
			})
			await deferredAlphaList.promise
		})
		expect(
			await within(alphaSection).findByText("No servers are currently shared with this device."),
		).toBeTruthy()
		expect(within(alphaSection).queryByRole("alert")).toBeNull()

		// Connect Beta -> catalog returns providerUnavailable error (distinct from empty).
		await user.click(within(betaSection).getByRole("button", { name: "Connect" }))
		expect((await within(betaSection).findByRole("alert")).textContent).toContain(
			"Beta host is offline",
		)

		// Now let Alpha return an unauthorized error on retry -> shows Access denied by host.
		rpc.remote.list_remote_servers.mockRejectedValueOnce({
			kind: "unauthorized",
			message: "Denied",
		})
		await user.click(within(alphaSection).getByRole("button", { name: "Refresh Alpha Host" }))
		expect((await within(alphaSection).findByRole("alert")).textContent).toBe(
			"Access denied by host.",
		)

		// Now let Beta return a stale server and open it to verify stale indicator.
		const betaStaleSummary = makeRemoteSummary({
			displayName: "Beta Stale",
			lifecycleState: "stale",
			effectiveGrant: "operate",
			supportedActions: ["list", "viewStatus", "start"],
		})
		rpc.remote.list_remote_servers.mockImplementation(async (sessionId) => {
			if (sessionId.startsWith("sess-alpha")) {
				return {
					sessionId,
					peerId: PEER_ALPHA,
					servers: [],
					nextCursor: null,
					grantRevision: "5",
					authorized: true,
				}
			}
			return {
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				servers: [betaStaleSummary],
				nextCursor: null,
				grantRevision: "6",
				authorized: true,
			}
		})
		rpc.remote.subscribe_remote.mockImplementationOnce(async (sessionId, serverId, kind) => {
			return {
				subscriptionId: `sub-${kind}-${sessionId}`,
				sessionId,
				serverId,
				kind,
				baselineCursor: 0,
				baseline: { kind: "status", summary: betaStaleSummary },
			}
		})
		await user.click(within(betaSection).getByRole("button", { name: "Retry" }))
		await user.click(
			await within(betaSection).findByRole("link", { name: "Beta Stale (Beta Host)" }),
		)
		expect(await screen.findByText("Stale")).toBeTruthy()
		expect(
			screen.getByText("Server status may be stale; the host has not confirmed current state."),
		).toBeTruthy()
		expect(
			screen.getByText(
				"Remote lifecycle and command actions are read-only until remote controls are enabled.",
			),
		).toBeTruthy()
	})

	it("shows Start/Stop/Sleep for Operate/Admin when mutations negotiated, hides unsupported Sleep, isolates pending state and local caches, and queries uncertain outcomes manually", async () => {
		const user = userEvent.setup()

		const alphaOperateSummary = makeRemoteSummary({
			displayName: "Alpha Operate",
			lifecycleState: "stopped",
			effectiveGrant: "operate",
			supportedActions: ["list", "viewStatus", "subscribeMetrics", "start", "stop"],
		})
		const betaRunningSummary = makeRemoteSummary({
			displayName: "Beta Survival",
			lifecycleState: "running",
			effectiveGrant: "admin",
			supportedActions: [
				"list",
				"viewStatus",
				"subscribeMetrics",
				"subscribeLogs",
				"start",
				"stop",
				"sleep",
				"restart",
				"consoleCommand",
			],
		})
		const alphaViewSummary = makeRemoteSummary({
			displayName: "Alpha View",
			lifecycleState: "stopped",
			effectiveGrant: "view",
			supportedActions: [
				"list",
				"viewStatus",
				"subscribeMetrics",
				"start",
				"stop",
				"sleep",
				"restart",
			],
		})

		let alphaSessionCounter = 0
		rpc.remote.connect_peer.mockImplementation(async (peerId) => {
			if (peerId === PEER_ALPHA) {
				alphaSessionCounter += 1
				return {
					sessionId: `sess-alpha-${alphaSessionCounter}`,
					peerId: PEER_ALPHA,
					state: "connected",
					pathKind: "direct",
					negotiatedCapabilities: [
						"catalog",
						"metrics",
						"statusStream",
						"metricsStream",
						"mutations",
					],
				}
			}
			return {
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				state: "connected",
				pathKind: "relay",
				negotiatedCapabilities: [
					"catalog",
					"metrics",
					"statusStream",
					"metricsStream",
					"logStream",
					"mutations",
				],
			}
		})

		let currentAlphaSummary = alphaViewSummary
		rpc.remote.list_remote_servers.mockImplementation(async (sessionId) => {
			if (sessionId.startsWith("sess-alpha")) {
				return {
					sessionId,
					peerId: PEER_ALPHA,
					servers: [currentAlphaSummary],
					nextCursor: null,
					grantRevision: "6",
					authorized: true,
				}
			}
			return {
				sessionId,
				peerId: PEER_BETA,
				servers: [betaRunningSummary],
				nextCursor: null,
				grantRevision: "6",
				authorized: true,
			}
		})
		rpc.remote.subscribe_remote.mockImplementation(async (sessionId, serverId, kind) => {
			const isAlpha = sessionId.startsWith("sess-alpha")
			const summary = isAlpha ? currentAlphaSummary : betaRunningSummary
			if (kind === "status") {
				return {
					subscriptionId: `sub-status-${sessionId}`,
					sessionId,
					serverId,
					kind: "status",
					baselineCursor: 0,
					baseline: { kind: "status", summary },
				}
			}
			return {
				subscriptionId: `sub-metrics-${sessionId}`,
				sessionId,
				serverId,
				kind: "metrics",
				baselineCursor: 0,
				baseline: {
					kind: "metrics",
					summary,
					metrics: {
						sampleTimeUnixMs: 1_700_000_200_000,
						cpuPercent: 10,
						memoryMb: 256,
						tps: 20,
						onlinePlayers: 1,
					},
				},
			}
		})

		const { queryClient } = renderServersApp("/servers")

		// 1. Alpha View remains read-only even when mutations capability & start/stop/sleep are present.
		const alphaSection = await screen.findByRole("region", { name: "Alpha Host" })
		await user.click(within(alphaSection).getByRole("button", { name: "Connect" }))
		await user.click(
			await within(alphaSection).findByRole("link", { name: "Alpha View (Alpha Host)" }),
		)
		expect(await screen.findByRole("heading", { name: "Alpha View", level: 1 })).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Start" })).toBeNull()
		expect(screen.queryByRole("button", { name: "Stop" })).toBeNull()
		expect(screen.queryByRole("button", { name: "Sleep" })).toBeNull()
		expect(screen.queryByRole("button", { name: "Restart" })).toBeNull()

		// 2. Disconnect Alpha, reconnect as Operate (without sleep support) -> shows only Start.
		await user.click(await screen.findByRole("button", { name: "More" }))
		await user.click(await screen.findByRole("menuitem", { name: "Disconnect" }))
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		currentAlphaSummary = alphaOperateSummary
		await user.click(
			within(screen.getByRole("region", { name: "Alpha Host" })).getByRole("button", {
				name: "Connect",
			}),
		)
		await user.click(
			await within(screen.getByRole("region", { name: "Alpha Host" })).findByRole("link", {
				name: "Alpha Operate (Alpha Host)",
			}),
		)
		expect(await screen.findByRole("button", { name: "Start" })).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Stop" })).toBeNull()
		expect(screen.queryByRole("button", { name: "Sleep" })).toBeNull()

		// Trigger Start on Alpha srv-1 -> keep promise pending, verify per-(peer, server) isolation & local cache safety.
		let resolveAlphaStart: ((value: RemoteOperationResult) => void) | undefined
		rpc.remote.run_remote_action.mockImplementationOnce(() => {
			return new Promise<RemoteOperationResult>((resolve) => {
				resolveAlphaStart = resolve
			})
		})
		rpc.app.get_quit_blockers.mockClear()
		await user.click(screen.getByRole("button", { name: "Start" }))
		expect(await screen.findByText("Running Start…")).toBeTruthy()
		expect(rpc.remote.run_remote_action).toHaveBeenCalledTimes(1)
		const firstCallArgs = rpc.remote.run_remote_action.mock.calls[0]
		const opId1 = firstCallArgs[2]
		expect(firstCallArgs[0]).toBe("sess-alpha-2")
		expect(firstCallArgs[1]).toBe(SHARED_SERVER_ID)
		expect(firstCallArgs[3]).toEqual({ kind: "start" })
		expect(opId1.length).toBeGreaterThan(0)
		expect(rpc.servers.start_server).not.toHaveBeenCalled()
		expect(rpc.app.get_quit_blockers).not.toHaveBeenCalled()
		expect(queryClient.getQueryData(serverKeys.list())).toEqual([LOCAL_SERVER])

		// Navigate to Beta srv-1 while Alpha srv-1 is STILL pending: Beta srv-1 is NOT pending and shows Sleep/Stop enabled!
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		const betaSection = await screen.findByRole("region", { name: "Beta Host" })
		await user.click(within(betaSection).getByRole("button", { name: "Connect" }))
		await user.click(
			await within(betaSection).findByRole("link", { name: "Beta Survival (Beta Host)" }),
		)
		expect(await screen.findByRole("button", { name: "Stop" })).toHaveProperty("disabled", false)
		expect(screen.queryByRole("button", { name: "Start" })).toBeNull()
		await user.click(await screen.findByRole("button", { name: "More" }))
		expect(await screen.findByRole("menuitem", { name: "Sleep" })).toBeTruthy()
		expect(screen.getByRole("menuitem", { name: "Restart" })).toBeTruthy()
		await user.keyboard("{Escape}")
		expect(screen.queryByText("Running Start…")).toBeNull()
		expect(
			screen.getByText("Typed player administration is not supported for this server core."),
		).toBeTruthy()

		// Navigate to Local srv-1 while Alpha srv-1 is pending: local workspace has zero pending state from Alpha!
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		await user.click(await screen.findByRole("link", { name: "Local Survival" }))
		expect(await screen.findByRole("heading", { name: "Local Survival", level: 1 })).toBeTruthy()
		expect(screen.queryByText("Running Start…")).toBeNull()

		// Resolve Alpha's pending promise cleanly, go back to Beta and test UncertainOutcome -> manual Check status without auto-retry.
		resolveAlphaStart?.(
			successfulRemoteOperation({
				sessionId: "sess-alpha-1",
				peerId: PEER_ALPHA,
				operationId: opId1,
				serverId: SHARED_SERVER_ID,
				actionCategory: "start",
			}),
		)

		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		await user.click(
			await within(screen.getByRole("region", { name: "Beta Host" })).findByRole("link", {
				name: "Beta Survival (Beta Host)",
			}),
		)
		await user.click(await screen.findByRole("button", { name: "More" }))

		rpc.remote.run_remote_action.mockRejectedValueOnce({
			kind: "providerUnavailable",
			message: "Reply lost",
		})
		await user.click(await screen.findByRole("menuitem", { name: "Sleep" }))
		expect(
			await screen.findByText("Outcome is uncertain. Check the operation status before retrying."),
		).toBeTruthy()
		expect(rpc.remote.run_remote_action).toHaveBeenCalledTimes(2)
		const betaOpId = rpc.remote.run_remote_action.mock.calls[1][2]
		expect(betaOpId).not.toBe(opId1)

		rpc.remote.get_remote_operation.mockResolvedValueOnce(
			successfulRemoteOperation({
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				operationId: betaOpId,
				serverId: SHARED_SERVER_ID,
				actionCategory: "sleep",
			}),
		)
		await user.click(screen.getByRole("button", { name: "Check status" }))
		expect(rpc.remote.get_remote_operation).toHaveBeenCalledWith("sess-beta-1", betaOpId)
		expect(rpc.remote.run_remote_action).toHaveBeenCalledTimes(2)
		expect(await screen.findByText("Sleep completed.")).toBeTruthy()
	})

	it("renders Restart for Operate/Admin when running, rejects View, and renders Partial stopped-but-not-restarted distinctly", async () => {
		const user = userEvent.setup()

		const alphaStoppedOperate = makeRemoteSummary({
			displayName: "Alpha Operate",
			lifecycleState: "stopped",
			effectiveGrant: "operate",
			supportedActions: ["list", "viewStatus", "subscribeMetrics", "start", "stop", "restart"],
		})
		const betaRunningOperate = makeRemoteSummary({
			displayName: "Beta Operate",
			lifecycleState: "running",
			effectiveGrant: "operate",
			supportedActions: ["list", "viewStatus", "subscribeMetrics", "start", "stop", "restart"],
		})

		rpc.remote.connect_peer.mockImplementation(async (peerId) => {
			if (peerId === PEER_ALPHA) {
				return {
					sessionId: "sess-alpha-1",
					peerId: PEER_ALPHA,
					state: "connected",
					pathKind: "direct",
					negotiatedCapabilities: [
						"catalog",
						"metrics",
						"statusStream",
						"metricsStream",
						"mutations",
					],
				}
			}
			return {
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				state: "connected",
				pathKind: "direct",
				negotiatedCapabilities: [
					"catalog",
					"metrics",
					"statusStream",
					"metricsStream",
					"mutations",
				],
			}
		})

		rpc.remote.list_remote_servers.mockImplementation(async (sessionId) => {
			if (sessionId.startsWith("sess-alpha")) {
				return {
					sessionId,
					peerId: PEER_ALPHA,
					servers: [alphaStoppedOperate],
					nextCursor: null,
					grantRevision: "7",
					authorized: true,
				}
			}
			return {
				sessionId,
				peerId: PEER_BETA,
				servers: [betaRunningOperate],
				nextCursor: null,
				grantRevision: "7",
				authorized: true,
			}
		})

		rpc.remote.subscribe_remote.mockImplementation(async (sessionId, serverId, kind) => {
			const summary = sessionId.startsWith("sess-alpha") ? alphaStoppedOperate : betaRunningOperate
			if (kind === "status") {
				return {
					subscriptionId: `sub-status-${sessionId}`,
					sessionId,
					serverId,
					kind: "status",
					baselineCursor: 0,
					baseline: { kind: "status", summary },
				}
			}
			return {
				subscriptionId: `sub-metrics-${sessionId}`,
				sessionId,
				serverId,
				kind: "metrics",
				baselineCursor: 0,
				baseline: { kind: "metrics", summary, metrics: null },
			}
		})

		renderServersApp("/servers")

		// Stopped server with Operate grant hides Restart.
		const alphaSection = await screen.findByRole("region", { name: "Alpha Host" })
		await user.click(within(alphaSection).getByRole("button", { name: "Connect" }))
		await user.click(
			await within(alphaSection).findByRole("link", { name: "Alpha Operate (Alpha Host)" }),
		)
		await user.click(await screen.findByRole("button", { name: "More" }))
		expect(await screen.findByRole("menuitem", { name: "Disconnect" })).toBeTruthy()
		expect(screen.queryByRole("menuitem", { name: "Restart" })).toBeNull()
		await user.keyboard("{Escape}")

		// Running server with Operate grant enables Restart and handles Partial outcome distinctly.
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		const betaSection = await screen.findByRole("region", { name: "Beta Host" })
		await user.click(within(betaSection).getByRole("button", { name: "Connect" }))
		await user.click(
			await within(betaSection).findByRole("link", { name: "Beta Operate (Beta Host)" }),
		)
		await user.click(await screen.findByRole("button", { name: "More" }))
		const restartButton = await screen.findByRole("menuitem", { name: "Restart" })

		rpc.remote.run_remote_action.mockImplementationOnce(
			async (_sessionId, serverId, operationId) => {
				return {
					sessionId: "sess-beta-1",
					peerId: PEER_BETA,
					operationId,
					serverId,
					actionCategory: "restart",
					outcomeDetail: null,
					status: { kind: "partial", reason: "conflict" },
					issuedAtUnixMs: 1_700_000_000_000,
					createdAtUnixMs: 1_700_000_000_000,
					expiresAtUnixMs: 1_700_000_300_000,
					updatedAtUnixMs: 1_700_000_000_500,
				}
			},
		)

		await user.click(restartButton)
		expect(rpc.remote.run_remote_action).toHaveBeenCalledWith(
			"sess-beta-1",
			SHARED_SERVER_ID,
			expect.any(String),
			{ kind: "restart" },
		)
		const partialAlert = await screen.findByRole("alert")
		expect(within(partialAlert).getByText("Partial")).toBeTruthy()
		expect(partialAlert.textContent).toContain(
			"Server stopped, but could not be restarted: Action conflicts with current server state, port, or recovery status.",
		)
	})

	it("supports Admin console commands and typed player administration, validates targets, enforces grant/core limits, and separates delivery from verified outcome", async () => {
		const user = userEvent.setup()

		const alphaOperateSummary = makeRemoteSummary({
			displayName: "Alpha Operate",
			lifecycleState: "running",
			effectiveGrant: "operate",
			supportedActions: [
				"list",
				"viewStatus",
				"subscribeMetrics",
				"start",
				"stop",
				"sleep",
				"restart",
				"consoleCommand",
				"playerAdmin",
			],
		})
		const betaAdminJavaSummary = makeRemoteSummary({
			displayName: "Beta Java Admin",
			lifecycleState: "running",
			effectiveGrant: "admin",
			supportedActions: [
				"list",
				"viewStatus",
				"subscribeMetrics",
				"subscribeLogs",
				"start",
				"stop",
				"sleep",
				"restart",
				"consoleCommand",
				"playerAdmin",
			],
		})

		rpc.remote.connect_peer.mockImplementation(async (peerId) => {
			if (peerId === PEER_ALPHA) {
				return {
					sessionId: "sess-alpha-1",
					peerId: PEER_ALPHA,
					state: "connected",
					pathKind: "direct",
					negotiatedCapabilities: [
						"catalog",
						"metrics",
						"statusStream",
						"metricsStream",
						"mutations",
					],
				}
			}
			return {
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				state: "connected",
				pathKind: "relay",
				negotiatedCapabilities: [
					"catalog",
					"metrics",
					"statusStream",
					"metricsStream",
					"logStream",
					"mutations",
				],
			}
		})

		rpc.remote.list_remote_servers.mockImplementation(async (sessionId) => {
			if (sessionId.startsWith("sess-alpha")) {
				return {
					sessionId,
					peerId: PEER_ALPHA,
					servers: [alphaOperateSummary],
					nextCursor: null,
					grantRevision: "8",
					authorized: true,
				}
			}
			return {
				sessionId,
				peerId: PEER_BETA,
				servers: [betaAdminJavaSummary],
				nextCursor: null,
				grantRevision: "8",
				authorized: true,
			}
		})

		rpc.remote.subscribe_remote.mockImplementation(async (sessionId, serverId, kind) => {
			const summary = sessionId.startsWith("sess-alpha")
				? alphaOperateSummary
				: betaAdminJavaSummary
			if (kind === "status") {
				return {
					subscriptionId: `sub-status-${sessionId}`,
					sessionId,
					serverId,
					kind: "status",
					baselineCursor: 0,
					baseline: { kind: "status", summary },
				}
			}
			if (kind === "metrics") {
				return {
					subscriptionId: `sub-metrics-${sessionId}`,
					sessionId,
					serverId,
					kind: "metrics",
					baselineCursor: 0,
					baseline: { kind: "metrics", summary, metrics: null },
				}
			}
			return {
				subscriptionId: `sub-logs-${sessionId}`,
				sessionId,
				serverId,
				kind: "logs",
				baselineCursor: 1,
				baseline: { kind: "logs", summary, lines: ["[12:00:00] Server ready"], truncated: false },
			}
		})

		rpc.remote.run_remote_action.mockImplementation(
			async (sessionId, serverId, operationId, action) => {
				return {
					sessionId,
					peerId: PEER_BETA,
					operationId,
					serverId,
					actionCategory: action.kind === "playerAdmin" ? "playerAdmin" : "consoleCommand",
					status: { kind: "succeeded" },
					outcomeDetail: "commandDelivered",
					issuedAtUnixMs: 1_700_000_000_000,
					createdAtUnixMs: 1_700_000_000_000,
					expiresAtUnixMs: 1_700_000_300_000,
					updatedAtUnixMs: 1_700_000_000_250,
				}
			},
		)

		renderServersApp("/servers")

		// Operate grant does not expose Console tab or Player administration controls.
		const alphaSection = await screen.findByRole("region", { name: "Alpha Host" })
		await user.click(within(alphaSection).getByRole("button", { name: "Connect" }))
		await user.click(
			await within(alphaSection).findByRole("link", { name: "Alpha Operate (Alpha Host)" }),
		)
		await user.click(await screen.findByRole("button", { name: "More" }))
		expect(await screen.findByRole("menuitem", { name: "Restart" })).toBeTruthy()
		await user.keyboard("{Escape}")
		expect(screen.queryByRole("tab", { name: "Console" })).toBeNull()
		expect(screen.queryByRole("heading", { name: "Player administration" })).toBeNull()

		// Admin grant exposes typed Player administration and Console command form.
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		const betaSection = await screen.findByRole("region", { name: "Beta Host" })
		await user.click(within(betaSection).getByRole("button", { name: "Connect" }))
		await user.click(
			await within(betaSection).findByRole("link", { name: "Beta Java Admin (Beta Host)" }),
		)

		expect(await screen.findByRole("heading", { name: "Player administration" })).toBeTruthy()
		expect(
			screen.getByText(
				"Plugins may extend or alter player commands. Command delivery to the console does not verify the in-game outcome; verify effects in the live logs.",
			),
		).toBeTruthy()

		// Malformed player targets are rejected locally before dispatch.
		const playerInput = screen.getByLabelText("Player name")
		await user.type(playerInput, "Steve;op")
		await user.click(screen.getByRole("button", { name: "Run player action" }))
		expect(
			await screen.findByText(
				"Player name cannot contain spaces, slashes, separators, or control characters.",
			),
		).toBeTruthy()
		expect(rpc.remote.run_remote_action).not.toHaveBeenCalled()

		await user.clear(playerInput)
		await user.type(playerInput, "a".repeat(33))
		await user.click(screen.getByRole("button", { name: "Run player action" }))
		expect(await screen.findByText("Player name cannot exceed 32 characters.")).toBeTruthy()
		expect(rpc.remote.run_remote_action).not.toHaveBeenCalled()

		// Valid player admin submission sends fixed verb + validated username and renders delivery notice.
		await user.clear(playerInput)
		await user.type(playerInput, "Steve_1")
		await user.click(screen.getByRole("combobox", { name: "Action" }))
		await user.click(await screen.findByRole("option", { name: "Whitelist add" }))
		await user.click(screen.getByRole("button", { name: "Run player action" }))

		await waitFor(() => {
			expect(rpc.remote.run_remote_action).toHaveBeenCalledWith(
				"sess-beta-1",
				SHARED_SERVER_ID,
				expect.any(String),
				{ kind: "playerAdmin", verb: "whitelistAdd", target: "Steve_1" },
			)
		})
		expect(
			await screen.findAllByText(
				"Command delivered to server console; verify game effect in logs.",
			),
		).not.toHaveLength(0)

		// Switch to Console tab: check plugin warning, validation for leading '/', and valid submission.
		await user.click(screen.getByRole("tab", { name: "Console" }))
		expect(
			await screen.findByText(
				"Plugins may extend or alter command effects. Delivery to the console does not verify the in-game outcome; verify effects in the logs above.",
			),
		).toBeTruthy()

		const commandInput = screen.getByLabelText("Console command")
		await user.type(commandInput, "/say hello")
		await user.click(screen.getByRole("button", { name: "Send command" }))
		expect(
			await screen.findByText("Remove the leading '/' from server console commands."),
		).toBeTruthy()
		expect(rpc.remote.run_remote_action).toHaveBeenCalledTimes(1)

		await user.clear(commandInput)
		await user.type(commandInput, "list")
		await user.click(screen.getByRole("button", { name: "Send command" }))

		await waitFor(() => {
			expect(rpc.remote.run_remote_action).toHaveBeenCalledWith(
				"sess-beta-1",
				SHARED_SERVER_ID,
				expect.any(String),
				{ kind: "consoleCommand", command: "list" },
			)
		})
		expect(commandInput).toHaveProperty("value", "")
	}, 15_000)

	it("keeps Local srv-1 isolated from delayed Beta log events after Alpha -> Beta -> Local switching and cleans up peer removal while connecting", async () => {
		const user = userEvent.setup()

		const deferredBetaConnect = Promise.withResolvers<RemoteConnectResult>()
		rpc.remote.connect_peer.mockImplementation((peerId) => {
			if (peerId === PEER_ALPHA) {
				return Promise.resolve({
					sessionId: "sess-alpha-1",
					peerId: PEER_ALPHA,
					state: "connected",
					pathKind: "direct",
					negotiatedCapabilities: ["catalog", "metrics", "statusStream", "metricsStream"],
				})
			}
			return deferredBetaConnect.promise
		})

		const { queryClient } = renderServersApp("/servers")

		// 1. Connect Alpha (View) and Beta (connecting), then remove Beta while connecting.
		const alphaSection = await screen.findByRole("region", { name: "Alpha Host" })
		const betaSection = screen.getByRole("region", { name: "Beta Host" })

		await user.click(within(alphaSection).getByRole("button", { name: "Connect" }))
		expect(await within(alphaSection).findByText("Alpha Survival")).toBeTruthy()

		await user.click(within(betaSection).getByRole("button", { name: "Connect" }))
		expect(await within(betaSection).findByText("Connecting to host…")).toBeTruthy()

		// Revoke/remove Beta from list_peers while connect_peer is still in flight.
		rpc.remote.list_peers.mockResolvedValueOnce({
			grantRevision: "6",
			localPeerId: "cc".repeat(32),
			peers: [
				{
					peerId: PEER_ALPHA,
					displayName: "Alpha Host",
					pairedAtUnixMs: 1_700_000_000_000,
					lastContactUnixMs: 1_700_000_100_000,
					grants: [{ serverId: SHARED_SERVER_ID, level: "view" }],
					lastKnownAddresses: [],
					manualAddresses: [],
				},
			],
			pendingPairing: null,
		})
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: ["remote", "peers"] })
		})
		await waitFor(() => {
			expect(screen.queryByRole("region", { name: "Beta Host" })).toBeNull()
		})

		// Late connect_peer resolution for removed Beta must immediately disconnect and stay removed.
		await act(async () => {
			deferredBetaConnect.resolve({
				sessionId: "sess-beta-late",
				peerId: PEER_BETA,
				state: "connected",
				pathKind: "relay",
				negotiatedCapabilities: [
					"catalog",
					"metrics",
					"statusStream",
					"metricsStream",
					"logStream",
				],
			})
			await Promise.resolve()
		})
		await waitFor(() => {
			expect(rpc.remote.disconnect_peer).toHaveBeenCalledWith("sess-beta-late")
		})
		expect(screen.queryByRole("region", { name: "Beta Host" })).toBeNull()
		expect(useRemoteConnectionStore.getState().sessionsByPeer[PEER_BETA]).toBeUndefined()

		// 2. Re-pair Beta, open Alpha -> Beta (Console) -> Local srv-1, then deliver delayed Beta log event.
		rpc.remote.connect_peer.mockImplementation(async (peerId) => {
			if (peerId === PEER_ALPHA) {
				return {
					sessionId: "sess-alpha-1",
					peerId: PEER_ALPHA,
					state: "connected",
					pathKind: "direct",
					negotiatedCapabilities: ["catalog", "metrics", "statusStream", "metricsStream"],
				}
			}
			return {
				sessionId: "sess-beta-1",
				peerId: PEER_BETA,
				state: "connected",
				pathKind: "relay",
				negotiatedCapabilities: [
					"catalog",
					"metrics",
					"statusStream",
					"metricsStream",
					"logStream",
				],
			}
		})
		rpc.remote.list_peers.mockResolvedValue({
			grantRevision: "7",
			localPeerId: "cc".repeat(32),
			peers: [
				{
					peerId: PEER_ALPHA,
					displayName: "Alpha Host",
					pairedAtUnixMs: 1_700_000_000_000,
					lastContactUnixMs: 1_700_000_100_000,
					grants: [{ serverId: SHARED_SERVER_ID, level: "view" }],
					lastKnownAddresses: [],
					manualAddresses: [],
				},
				{
					peerId: PEER_BETA,
					displayName: "Beta Host",
					pairedAtUnixMs: 1_700_000_000_000,
					lastContactUnixMs: 1_700_000_100_000,
					grants: [{ serverId: SHARED_SERVER_ID, level: "admin" }],
					lastKnownAddresses: [],
					manualAddresses: [],
				},
			],
			pendingPairing: null,
		})
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: ["remote", "peers"] })
		})

		const betaHostReadded = await screen.findByRole("region", { name: "Beta Host" })
		await user.click(within(betaHostReadded).getByRole("button", { name: "Connect" }))
		expect(await within(betaHostReadded).findByText("Beta Survival")).toBeTruthy()

		// Open Alpha (View - no Console tab).
		await user.click(
			within(screen.getByRole("region", { name: "Alpha Host" })).getByRole("link", {
				name: "Alpha Survival (Alpha Host)",
			}),
		)
		expect(await screen.findByRole("heading", { name: "Alpha Survival", level: 1 })).toBeTruthy()
		expect(screen.queryByRole("tab", { name: "Console" })).toBeNull()

		// Navigate to Beta (Admin) and open Console tab.
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		await user.click(
			await within(screen.getByRole("region", { name: "Beta Host" })).findByRole("link", {
				name: "Beta Survival (Beta Host)",
			}),
		)
		expect(await screen.findByRole("heading", { name: "Beta Survival", level: 1 })).toBeTruthy()
		await user.click(screen.getByRole("tab", { name: "Console" }))
		await waitFor(() => {
			expect(rpc.remote.subscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				SHARED_SERVER_ID,
				"logs",
			)
		})

		// Navigate to Local srv-1; Beta's log subscription must be cleaned up.
		await user.click(screen.getByRole("link", { name: "Back to servers" }))
		await waitFor(() => {
			expect(rpc.remote.unsubscribe_remote).toHaveBeenCalledWith(
				"sess-beta-1",
				"sub-logs-sess-beta-1",
			)
		})
		await user.click(await screen.findByRole("link", { name: "Local Survival" }))
		expect(await screen.findByRole("heading", { name: "Local Survival", level: 1 })).toBeTruthy()

		// Deliver a delayed Beta log event for the shared serverId while Local srv-1 is open.
		act(() => {
			emitStreamEvent({
				sessionId: "sess-beta-1",
				subscriptionId: "sub-logs-sess-beta-1",
				serverId: SHARED_SERVER_ID,
				kind: "logs",
				sequence: 1,
				payload: {
					type: "logLine",
					severity: "warn",
					text: "DELAYED_BETA_LOG_MUST_NOT_LEAK",
					truncated: false,
				},
			})
		})

		expect(screen.queryByText("DELAYED_BETA_LOG_MUST_NOT_LEAK")).toBeNull()
		expect(screen.getByRole("heading", { name: "Local Survival", level: 1 })).toBeTruthy()
		expect(streamListeners.size).toBe(0)
	})
})
