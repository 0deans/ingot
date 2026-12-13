import { afterEach, describe, expect, it, vi } from "vitest"
import {
	IDLE_HOSTING_VERIFIED,
	canEnableAndroidIdleHosting,
	createAndroidHostServiceCoordinator,
	type HostServiceStoppedEvent,
} from "@/shared/lib/androidHostService"
import { isHostServiceBridgeAvailable, type IngotHostBridge } from "@/shared/lib/platform"

interface FakeAndroidBridgeControls {
	bridge: IngotHostBridge
	calls: Array<{ shouldRun: boolean; title: string; detail: string }>
	discoveryCalls: boolean[]
	setRunning: (running: boolean) => void
	isRunning: () => boolean
}

const createFakeAndroidBridge = (initialRunning = false): FakeAndroidBridgeControls => {
	let running = initialRunning
	const calls: Array<{ shouldRun: boolean; title: string; detail: string }> = []
	const discoveryCalls: boolean[] = []

	const bridge: IngotHostBridge = {
		isAndroidApp: () => {
			return true
		},
		canEnableIdleHosting: () => {
			return false
		},
		isHostServiceRunning: () => {
			return running
		},
		syncForegroundServiceDemand: (shouldRun: boolean, title: string, detail: string) => {
			calls.push({ shouldRun, title, detail })
			running = shouldRun
		},
		syncLanDiscoveryDemand: (active: boolean) => {
			discoveryCalls.push(active)
			return true
		},
	}

	return {
		bridge,
		calls,
		discoveryCalls,
		setRunning: (next: boolean) => {
			running = next
		},
		isRunning: () => {
			return running
		},
	}
}

const activeCoordinators: Array<{ dispose: () => void }> = []

afterEach(() => {
	while (activeCoordinators.length > 0) {
		const coordinator = activeCoordinators.pop()
		coordinator?.dispose()
	}
	vi.unstubAllGlobals()
	if (typeof window !== "undefined") {
		delete window.__INGOT_ON_HOST_SERVICE_STOPPED__
	}
	vi.restoreAllMocks()
})

describe("Android idle hosting gate", () => {
	it("keeps remoteIdleHosting gated off by default", () => {
		expect(IDLE_HOSTING_VERIFIED).toBe(false)
		expect(canEnableAndroidIdleHosting()).toBe(false)

		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			canEnableIdleHosting: () => {
				return true
			},
		})
		expect(canEnableAndroidIdleHosting()).toBe(false)
	})
})

describe("AndroidHostServiceCoordinator", () => {
	it("owns visible LAN discovery without starting the foreground service", () => {
		const fake = createFakeAndroidBridge(false)
		const coordinator = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(coordinator)

		const discoveryStarted = coordinator.setLanDiscoveryActive(true)
		expect(discoveryStarted.ok).toBe(true)
		expect(discoveryStarted.state.lanDiscoveryActive).toBe(true)
		expect(discoveryStarted.state.shouldRun).toBe(false)
		expect(discoveryStarted.state.serviceRunning).toBe(false)
		expect(fake.discoveryCalls).toEqual([true])
		expect(fake.calls).toHaveLength(0)

		coordinator.dispose()
		expect(fake.discoveryCalls).toEqual([true, false])
	})

	it("updates LAN discovery without reconciling or stopping an already running host service", () => {
		const fake = createFakeAndroidBridge(true)
		const coordinator = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(coordinator)

		const result = coordinator.setLanDiscoveryActive(true)
		expect(result.ok).toBe(true)
		expect(result.state.serviceRunning).toBe(true)
		expect(fake.discoveryCalls).toEqual([true])
		expect(fake.calls).toHaveLength(0)
		expect(fake.isRunning()).toBe(true)
	})

	it("reports missing native multicast support instead of claiming discovery is active", () => {
		const bridge: IngotHostBridge = {
			isAndroidApp: () => {
				return true
			},
		}
		const coordinator = createAndroidHostServiceCoordinator({ bridge })
		activeCoordinators.push(coordinator)

		const result = coordinator.setLanDiscoveryActive(true)
		expect(result.ok).toBe(true)
		expect(result.error).toBeNull()
		expect(result.lanDiscoveryError).toBe("Android multicast discovery bridge is unavailable.")
		expect(result.state.lanDiscoveryActive).toBe(true)
		expect(result.state.lastLanDiscoveryError).toBe(result.lanDiscoveryError)
	})

	it("keeps server foreground service ownership independent from multicast lock failures", () => {
		const fake = createFakeAndroidBridge(false)
		fake.bridge.syncLanDiscoveryDemand = () => {
			return false
		}
		const coordinator = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(coordinator)

		coordinator.setLanDiscoveryActive(true)
		const serverStarted = coordinator.acquireServer("srv-1")

		expect(serverStarted.ok).toBe(true)
		expect(serverStarted.lanDiscoveryError).toBe(
			"Android multicast discovery lock could not be synchronized.",
		)
		expect(serverStarted.state.serviceRunning).toBe(true)
		expect(fake.calls).toHaveLength(1)
	})

	it("starts service for server-only demand and stops when last server releases", () => {
		const fake = createFakeAndroidBridge(false)
		vi.stubGlobal("IngotHost", fake.bridge)

		expect(isHostServiceBridgeAvailable()).toBe(true)

		const coordinator = createAndroidHostServiceCoordinator()
		activeCoordinators.push(coordinator)

		const firstStart = coordinator.acquireServer("srv-1")
		expect(firstStart.ok).toBe(true)
		expect(firstStart.changed).toBe(true)
		expect(firstStart.state.shouldRun).toBe(true)
		expect(firstStart.state.serviceRunning).toBe(true)
		expect(fake.isRunning()).toBe(true)
		expect(fake.calls).toEqual([
			{ shouldRun: true, title: "Ingot server host", detail: "1 server running" },
		])

		const secondStart = coordinator.acquireServer("srv-2")
		expect(secondStart.changed).toBe(true)
		expect(fake.calls).toHaveLength(2)
		expect(fake.calls[1]).toEqual({
			shouldRun: true,
			title: "Ingot server host",
			detail: "2 servers running",
		})

		const releaseFirst = coordinator.releaseServer("srv-1")
		expect(releaseFirst.state.shouldRun).toBe(true)
		expect(releaseFirst.state.serviceRunning).toBe(true)
		expect(fake.isRunning()).toBe(true)

		const releaseLast = coordinator.releaseServer("srv-2")
		expect(releaseLast.changed).toBe(true)
		expect(releaseLast.state.shouldRun).toBe(false)
		expect(releaseLast.state.serviceRunning).toBe(false)
		expect(fake.isRunning()).toBe(false)
		expect(fake.calls.at(-1)).toEqual({ shouldRun: false, title: "", detail: "" })
	})

	it("starts service for tunnel-only demand and stops when tunnel releases", () => {
		const fake = createFakeAndroidBridge(false)
		const coordinator = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(coordinator)

		const started = coordinator.acquireTunnel("playit-1")
		expect(started.state.shouldRun).toBe(true)
		expect(started.state.serviceRunning).toBe(true)
		expect(fake.calls).toEqual([
			{ shouldRun: true, title: "Ingot tunnel active", detail: "1 tunnel active" },
		])

		const stopped = coordinator.releaseTunnel("playit-1")
		expect(stopped.state.shouldRun).toBe(false)
		expect(stopped.state.serviceRunning).toBe(false)
		expect(fake.isRunning()).toBe(false)
	})

	it("never requires foreground service for viewer-only sessions and never stops active hosts when a viewer disconnects", () => {
		const fake = createFakeAndroidBridge(false)
		const coordinator = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(coordinator)

		const viewerOnly = coordinator.acquireViewer("peer-alpha")
		expect(viewerOnly.changed).toBe(false)
		expect(viewerOnly.state.activeViewers).toEqual(["peer-alpha"])
		expect(viewerOnly.state.shouldRun).toBe(false)
		expect(viewerOnly.state.serviceRunning).toBe(false)
		expect(fake.calls).toHaveLength(0)

		coordinator.acquireServer("srv-1")
		expect(fake.isRunning()).toBe(true)

		const afterViewerDisconnect = coordinator.releaseViewer("peer-alpha")
		expect(afterViewerDisconnect.state.activeViewers).toEqual([])
		expect(afterViewerDisconnect.state.shouldRun).toBe(true)
		expect(afterViewerDisconnect.state.serviceRunning).toBe(true)
		expect(fake.isRunning()).toBe(true)

		coordinator.acquireViewer("peer-beta")
		const afterServerStops = coordinator.releaseServer("srv-1")
		expect(afterServerStops.state.activeViewers).toEqual(["peer-beta"])
		expect(afterServerStops.state.shouldRun).toBe(false)
		expect(afterServerStops.state.serviceRunning).toBe(false)
		expect(fake.isRunning()).toBe(false)
	})

	it("retains service across combined server + tunnel demand until the last owner releases", () => {
		const fake = createFakeAndroidBridge(false)
		const coordinator = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(coordinator)

		coordinator.acquireServer("srv-1")
		coordinator.acquireTunnel("tun-1")
		expect(fake.calls.at(-1)).toEqual({
			shouldRun: true,
			title: "Ingot server host",
			detail: "1 server and 1 tunnel active",
		})
		expect(fake.isRunning()).toBe(true)

		const afterServerStops = coordinator.releaseServer("srv-1")
		expect(afterServerStops.state.shouldRun).toBe(true)
		expect(afterServerStops.state.serviceRunning).toBe(true)
		expect(fake.isRunning()).toBe(true)
		expect(fake.calls.at(-1)).toEqual({
			shouldRun: true,
			title: "Ingot tunnel active",
			detail: "1 tunnel active",
		})

		const afterTunnelStops = coordinator.releaseTunnel("tun-1")
		expect(afterTunnelStops.state.shouldRun).toBe(false)
		expect(afterTunnelStops.state.serviceRunning).toBe(false)
		expect(fake.isRunning()).toBe(false)
	})

	it("blocks remoteIdleHosting while unverified gate is false and supports independent ownership when verified", () => {
		const fake = createFakeAndroidBridge(false)
		const unverifiedCoordinator = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(unverifiedCoordinator)

		const blockedResult = unverifiedCoordinator.setRemoteIdleHosting(true)
		expect(blockedResult.state.idleHostingAllowed).toBe(false)
		expect(blockedResult.state.requestedRemoteIdleHosting).toBe(true)
		expect(blockedResult.state.effectiveRemoteIdleHosting).toBe(false)
		expect(blockedResult.state.shouldRun).toBe(false)
		expect(fake.isRunning()).toBe(false)
		expect(fake.calls).toHaveLength(0)

		const verifiedCoordinator = createAndroidHostServiceCoordinator({
			bridge: fake.bridge,
			isIdleHostingGateVerified: () => {
				return true
			},
		})
		activeCoordinators.push(verifiedCoordinator)

		const enabled = verifiedCoordinator.setRemoteIdleHosting(true)
		expect(enabled.state.idleHostingAllowed).toBe(true)
		expect(enabled.state.effectiveRemoteIdleHosting).toBe(true)
		expect(enabled.state.shouldRun).toBe(true)
		expect(fake.isRunning()).toBe(true)
		expect(fake.calls.at(-1)).toEqual({
			shouldRun: true,
			title: "Ingot remote host",
			detail: "Remote hosting active",
		})

		verifiedCoordinator.acquireServer("srv-1")
		const serverStopped = verifiedCoordinator.releaseServer("srv-1")
		expect(serverStopped.state.shouldRun).toBe(true)
		expect(fake.isRunning()).toBe(true)

		const idleDisabled = verifiedCoordinator.setRemoteIdleHosting(false)
		expect(idleDisabled.state.shouldRun).toBe(false)
		expect(fake.isRunning()).toBe(false)
	})

	it("reconciles orphaned running or stopped state on startup and WebView recreation", () => {
		const fake = createFakeAndroidBridge(true)

		// Case 1: WebView starts/recreates while service is orphaned running and no owners remain.
		const recreatedEmpty = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(recreatedEmpty)
		const stoppedOrphan = recreatedEmpty.reconcile({ servers: [], tunnels: [] })
		expect(stoppedOrphan.changed).toBe(true)
		expect(stoppedOrphan.state.shouldRun).toBe(false)
		expect(stoppedOrphan.state.serviceRunning).toBe(false)
		expect(fake.isRunning()).toBe(false)

		// Case 2: WebView recreates while service is already running and 1 server is active.
		fake.setRunning(true)
		fake.calls.length = 0
		const recreatedWithServer = createAndroidHostServiceCoordinator({ bridge: fake.bridge })
		activeCoordinators.push(recreatedWithServer)
		const syncedRunning = recreatedWithServer.reconcile({
			servers: ["srv-1"],
			tunnels: [],
			viewers: ["peer-1"],
		})
		expect(syncedRunning.changed).toBe(true)
		expect(syncedRunning.state.shouldRun).toBe(true)
		expect(syncedRunning.state.serviceRunning).toBe(true)
		expect(fake.isRunning()).toBe(true)
		expect(fake.calls).toEqual([
			{ shouldRun: true, title: "Ingot server host", detail: "1 server running" },
		])

		// Case 3: Service died externally while coordinator thought it was running -> reconcile restarts it.
		fake.setRunning(false)
		const restarted = recreatedWithServer.reconcile()
		expect(restarted.changed).toBe(true)
		expect(restarted.state.serviceRunning).toBe(true)
		expect(fake.isRunning()).toBe(true)
	})

	it("reconciles coordinator state cleanly when Android notification Stop action fires", () => {
		const fake = createFakeAndroidBridge(false)
		const stopEvents: HostServiceStoppedEvent[] = []
		const coordinator = createAndroidHostServiceCoordinator({
			bridge: fake.bridge,
			onNotificationStop: (event) => {
				stopEvents.push(event)
			},
		})
		activeCoordinators.push(coordinator)

		coordinator.reconcile({
			servers: ["srv-1"],
			tunnels: ["tun-1"],
			viewers: ["peer-1"],
		})
		expect(fake.isRunning()).toBe(true)

		// Simulate ServerHostService ACTION_STOP stopping native service and invoking JS callback.
		fake.setRunning(false)
		window.__INGOT_ON_HOST_SERVICE_STOPPED__?.({ reason: "notification" })

		const afterStop = coordinator.getState()
		expect(afterStop.activeServers).toEqual([])
		expect(afterStop.activeTunnels).toEqual([])
		expect(afterStop.activeViewers).toEqual(["peer-1"])
		expect(afterStop.shouldRun).toBe(false)
		expect(afterStop.serviceRunning).toBe(false)
		expect(afterStop.lastStopReason).toBe("notification")
		expect(stopEvents).toHaveLength(1)
		expect(stopEvents[0]?.reason).toBe("notification")
		expect(stopEvents[0]?.previousState.activeServers).toEqual(["srv-1"])
		expect(stopEvents[0]?.previousState.activeTunnels).toEqual(["tun-1"])

		// Starting a new server after notification Stop starts the service again cleanly.
		const restarted = coordinator.acquireServer("srv-2")
		expect(restarted.state.shouldRun).toBe(true)
		expect(restarted.state.serviceRunning).toBe(true)
		expect(restarted.state.lastStopReason).toBeNull()
		expect(fake.isRunning()).toBe(true)
	})

	it("supports legacy start/stop bridge fallback and surfaces bridge errors explicitly", () => {
		const starts: Array<{ title: string; detail: string }> = []
		let stopCount = 0
		let shouldThrow = false

		const legacyBridge: IngotHostBridge = {
			isAndroidApp: () => {
				return true
			},
			start: (title: string, detail: string) => {
				if (shouldThrow) {
					throw new Error("Foreground start rejected")
				}
				starts.push({ title, detail })
			},
			stop: () => {
				stopCount += 1
			},
		}

		const coordinator = createAndroidHostServiceCoordinator({ bridge: legacyBridge })
		activeCoordinators.push(coordinator)

		shouldThrow = true
		const failed = coordinator.acquireServer("srv-1")
		expect(failed.ok).toBe(false)
		expect(failed.error).toBe("Foreground start rejected")
		expect(failed.state.lastSyncError).toBe("Foreground start rejected")
		expect(failed.state.serviceRunning).toBe(false)

		shouldThrow = false
		const recovered = coordinator.reconcile()
		expect(recovered.ok).toBe(true)
		expect(recovered.error).toBeNull()
		expect(recovered.state.serviceRunning).toBe(true)
		expect(starts).toEqual([{ title: "Ingot server host", detail: "1 server running" }])

		coordinator.releaseServer("srv-1")
		expect(stopCount).toBe(1)
	})

	it("is a safe no-op on non-Android platforms", () => {
		expect(isHostServiceBridgeAvailable()).toBe(false)
		const coordinator = createAndroidHostServiceCoordinator({ bridge: null })
		activeCoordinators.push(coordinator)

		const result = coordinator.acquireServer("srv-1")
		expect(result.ok).toBe(true)
		expect(result.changed).toBe(false)
		expect(result.state.serviceRunning).toBe(false)
	})
})
