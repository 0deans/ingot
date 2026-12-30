import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, waitFor } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import type { PlayitTunnelStatus, RunningServerSummary } from "@/bindings"
import { serverKeys } from "@/features/servers/api/serversApi"
import { serverTunnelKeys } from "@/features/servers/api/serverTransferAndTunnelApi"
import AndroidHostRuntime from "@/features/servers/components/AndroidHostRuntime"
import { remoteKeys } from "@/features/settings/api/remoteApi"
import type { IngotHostBridge } from "@/shared/lib/platform"

const getServers = vi.hoisted(() => {
	return vi.fn<() => Promise<RunningServerSummary[]>>()
})
const getTunnel = vi.hoisted(() => {
	return vi.fn<() => Promise<PlayitTunnelStatus>>()
})
vi.mock("@/shared/api/rpc", () => {
	return {
		rpc: {
			servers: { get_running_servers: getServers, tunnel: { get_playit_status: getTunnel } },
			remote: {
				get_remote_settings: async () => {
					return { lanDiscoveryActive: false }
				},
			},
		},
	}
})

test("LAN discovery follows host settings without starting an idle foreground service", async () => {
	const sync = vi.fn<(enabled: boolean, title: string, detail: string) => void>()
	const discovery = vi.fn<(active: boolean) => boolean>().mockReturnValue(true)
	vi.stubGlobal("IngotHost", {
		isAndroidApp: () => {
			return true
		},
		isHostServiceRunning: () => {
			return false
		},
		syncForegroundServiceDemand: sync,
		syncLanDiscoveryDemand: discovery,
	} satisfies IngotHostBridge)
	getServers.mockResolvedValue([])
	getTunnel.mockResolvedValue({ ...tunnel, isRunning: false })
	const client = new QueryClient()
	const view = render(
		<QueryClientProvider client={client}>
			<AndroidHostRuntime />
		</QueryClientProvider>,
	)
	await waitFor(() => {
		expect(client.getQueryData(remoteKeys.settings())).toEqual({ lanDiscoveryActive: false })
	})
	act(() => {
		client.setQueryData(remoteKeys.settings(), { lanDiscoveryActive: true })
	})
	await waitFor(() => {
		expect(discovery).toHaveBeenLastCalledWith(true)
	})
	expect(sync).not.toHaveBeenCalled()
	view.unmount()
	expect(discovery).toHaveBeenLastCalledWith(false)
	client.clear()
})

const tunnel: PlayitTunnelStatus = {
	isRunning: true,
	status: "connected",
	claimUrl: null,
	publicAddress: null,
	pingMs: null,
	message: null,
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.clearAllMocks()
})

test("Android keeps the service alive until both server and tunnel ownership end", async () => {
	const calls: boolean[] = []
	let running = false
	vi.stubGlobal("IngotHost", {
		isAndroidApp: () => {
			return true
		},
		isHostServiceRunning: () => {
			return running
		},
		syncForegroundServiceDemand: (enabled) => {
			running = enabled
			calls.push(enabled)
		},
	} satisfies IngotHostBridge)
	getServers.mockResolvedValue([
		{ serverId: "local", pid: 12, port: 25565, uptimeSeconds: 5, status: "running" },
	])
	getTunnel.mockResolvedValue(tunnel)
	const client = new QueryClient()
	const view = render(
		<QueryClientProvider client={client}>
			<AndroidHostRuntime />
		</QueryClientProvider>,
	)
	await waitFor(() => {
		expect(calls).toContain(true)
	})
	act(() => {
		client.setQueryData(serverKeys.running(), [])
	})
	await waitFor(() => {
		expect(calls.length).toBeGreaterThan(1)
	})
	expect(calls).not.toContain(false)
	act(() => {
		client.setQueryData(serverTunnelKeys.playitStatus(), { ...tunnel, isRunning: false })
	})
	await waitFor(() => {
		expect(calls.at(-1)).toBe(false)
	})
	view.unmount()
	expect(window.__INGOT_ON_HOST_SERVICE_STOPPED__).toBeUndefined()
	client.clear()
})

test("an unresolved tunnel lookup cannot stop an already running Android service", async () => {
	const sync = vi.fn<(enabled: boolean, title: string, detail: string) => void>()
	vi.stubGlobal("IngotHost", {
		isAndroidApp: () => {
			return true
		},
		isHostServiceRunning: () => {
			return true
		},
		syncForegroundServiceDemand: sync,
	} satisfies IngotHostBridge)
	const pending = Promise.withResolvers<PlayitTunnelStatus>()
	getServers.mockResolvedValue([])
	getTunnel.mockReturnValue(pending.promise)
	const client = new QueryClient()
	const view = render(
		<QueryClientProvider client={client}>
			<AndroidHostRuntime />
		</QueryClientProvider>,
	)
	await waitFor(() => {
		expect(client.getQueryData(serverKeys.running())).toEqual([])
	})
	expect(sync).not.toHaveBeenCalled()
	pending.resolve({ ...tunnel, isRunning: false })
	await waitFor(() => {
		expect(sync).toHaveBeenCalledWith(false, "", "")
	})
	view.unmount()
	client.clear()
})
