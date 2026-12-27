import { i18n } from "@/shared/i18n/i18n"
import { isAndroidApp, type IngotHostBridge } from "@/shared/lib/platform"

/**
 * Android idle hosting remains gated off until physical-device validation of
 * battery impact, Doze behavior, and foreground-service restrictions completes.
 */
export const IDLE_HOSTING_VERIFIED = false

export interface HostServiceDemandSnapshot {
	servers?: Iterable<string>
	tunnels?: Iterable<string>
	viewers?: Iterable<string>
	lanDiscoveryActive?: boolean
	remoteIdleHosting?: boolean
}

export interface HostServiceNotificationContent {
	title: string
	detail: string
}

export interface HostServiceDemandState {
	activeServers: string[]
	activeTunnels: string[]
	activeViewers: string[]
	lanDiscoveryActive: boolean
	requestedRemoteIdleHosting: boolean
	effectiveRemoteIdleHosting: boolean
	idleHostingAllowed: boolean
	shouldRun: boolean
	serviceRunning: boolean
	notification: HostServiceNotificationContent | null
	lastStopReason: string | null
	lastSyncError: string | null
	lastLanDiscoveryError: string | null
}

export interface HostServiceSyncResult {
	ok: boolean
	changed: boolean
	error: string | null
	lanDiscoveryError: string | null
	state: HostServiceDemandState
}

export interface HostServiceStoppedEvent {
	reason: string
	previousState: HostServiceDemandState
}

export interface AndroidHostServiceCoordinatorOptions {
	bridge?: IngotHostBridge | null
	isIdleHostingGateVerified?: () => boolean
	onNotificationStop?: (event: HostServiceStoppedEvent) => void
	attachWindowListener?: boolean
}

export interface AndroidHostServiceCoordinator {
	getState: () => HostServiceDemandState
	subscribe: (listener: (state: HostServiceDemandState) => void) => () => void
	reconcile: (snapshot?: HostServiceDemandSnapshot) => HostServiceSyncResult
	acquireServer: (serverId: string) => HostServiceSyncResult
	releaseServer: (serverId: string) => HostServiceSyncResult
	setActiveServers: (serverIds: Iterable<string>) => HostServiceSyncResult
	acquireTunnel: (tunnelId: string) => HostServiceSyncResult
	releaseTunnel: (tunnelId: string) => HostServiceSyncResult
	setActiveTunnels: (tunnelIds: Iterable<string>) => HostServiceSyncResult
	acquireViewer: (viewerId: string) => HostServiceSyncResult
	releaseViewer: (viewerId: string) => HostServiceSyncResult
	setActiveViewers: (viewerIds: Iterable<string>) => HostServiceSyncResult
	setLanDiscoveryActive: (active: boolean) => HostServiceSyncResult
	setRemoteIdleHosting: (enabled: boolean) => HostServiceSyncResult
	handleNativeServiceStopped: (rawEvent: unknown) => HostServiceDemandState
	dispose: () => void
}

interface SyncedBridgeState {
	running: boolean
	title: string
	detail: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null
}

const normalizeId = (value: string): string | null => {
	const trimmed = value.trim()
	if (trimmed.length === 0) {
		return null
	}
	return trimmed
}

const replaceIdSet = (target: Set<string>, values: Iterable<string>): void => {
	target.clear()
	for (const raw of values) {
		const normalized = normalizeId(raw)
		if (normalized !== null) {
			target.add(normalized)
		}
	}
}

const formatErrorMessage = (error: unknown): string => {
	if (error instanceof Error && error.message.trim().length > 0) {
		return error.message.trim()
	}
	return i18n.t("errors.androidHost.bridgeFailed")
}

const resolveWindowAndroidBridge = (): IngotHostBridge | null => {
	if (!isAndroidApp()) {
		return null
	}
	return window.IngotHost ?? null
}

const readStopReason = (rawEvent: unknown): string => {
	if (isRecord(rawEvent) && typeof rawEvent.reason === "string") {
		const trimmed = rawEvent.reason.trim()
		if (trimmed.length > 0) {
			return trimmed
		}
	}
	return "notification"
}

const readActualServiceRunning = (bridge: IngotHostBridge): boolean | null => {
	if (typeof bridge.isHostServiceRunning !== "function") {
		return null
	}
	try {
		return bridge.isHostServiceRunning() === true
	} catch {
		return null
	}
}

export const canEnableAndroidIdleHosting = (bridge?: IngotHostBridge | null): boolean => {
	if (!IDLE_HOSTING_VERIFIED) {
		return false
	}
	const targetBridge = bridge === undefined ? resolveWindowAndroidBridge() : bridge
	if (!targetBridge || targetBridge.isAndroidApp() !== true) {
		return false
	}
	if (typeof targetBridge.canEnableIdleHosting === "function") {
		return targetBridge.canEnableIdleHosting() === true
	}
	return true
}

export const formatHostServiceNotification = (demand: {
	serverCount: number
	tunnelCount: number
	remoteIdleHosting: boolean
}): HostServiceNotificationContent | null => {
	const { serverCount, tunnelCount, remoteIdleHosting } = demand
	if (serverCount <= 0 && tunnelCount <= 0 && !remoteIdleHosting) {
		return null
	}

	if (serverCount > 0 && tunnelCount > 0) {
		const servers = i18n.t("errors.androidHost.serverCount", { count: serverCount })
		const tunnels = i18n.t("errors.androidHost.tunnelCount", { count: tunnelCount })
		return {
			title: i18n.t("errors.androidHost.notificationTitleServer"),
			detail: i18n.t("errors.androidHost.notificationServersAndTunnels", { servers, tunnels }),
		}
	}
	if (serverCount > 0) {
		return {
			title: i18n.t("errors.androidHost.notificationTitleServer"),
			detail: i18n.t("errors.androidHost.notificationServersRunning", { count: serverCount }),
		}
	}
	if (tunnelCount > 0) {
		return {
			title: i18n.t("errors.androidHost.notificationTitleTunnel"),
			detail: i18n.t("errors.androidHost.notificationTunnelsActive", { count: tunnelCount }),
		}
	}
	return {
		title: i18n.t("errors.androidHost.notificationTitleRemote"),
		detail: i18n.t("errors.androidHost.notificationRemoteActive"),
	}
}

export const createAndroidHostServiceCoordinator = (
	options?: AndroidHostServiceCoordinatorOptions,
): AndroidHostServiceCoordinator => {
	const activeServers = new Set<string>()
	const activeTunnels = new Set<string>()
	const activeViewers = new Set<string>()
	const listeners = new Set<(state: HostServiceDemandState) => void>()

	let requestedRemoteIdleHosting = false
	let requestedLanDiscoveryActive = false
	let syncedLanDiscoveryActive: boolean | null = null
	let lastSynced: SyncedBridgeState | null = null
	let lastStopReason: string | null = null
	let lastSyncError: string | null = null
	let lastLanDiscoveryError: string | null = null
	let disposed = false

	const resolveBridge = (): IngotHostBridge | null => {
		if (options && "bridge" in options) {
			const explicit = options.bridge ?? null
			if (!explicit || explicit.isAndroidApp() !== true) {
				return null
			}
			return explicit
		}
		return resolveWindowAndroidBridge()
	}

	const isIdleHostingAllowed = (): boolean => {
		if (options?.isIdleHostingGateVerified) {
			return options.isIdleHostingGateVerified() === true
		}
		return canEnableAndroidIdleHosting(resolveBridge())
	}

	const buildState = (): HostServiceDemandState => {
		const idleHostingAllowed = isIdleHostingAllowed()
		const effectiveRemoteIdleHosting = idleHostingAllowed && requestedRemoteIdleHosting
		const shouldRun = activeServers.size > 0 || activeTunnels.size > 0 || effectiveRemoteIdleHosting
		const notification = formatHostServiceNotification({
			serverCount: activeServers.size,
			tunnelCount: activeTunnels.size,
			remoteIdleHosting: effectiveRemoteIdleHosting,
		})

		const bridge = resolveBridge()
		const actualRunning = bridge ? readActualServiceRunning(bridge) : false
		const serviceRunning = bridge === null ? false : (actualRunning ?? lastSynced?.running ?? false)

		const serverList = Array.from(activeServers)
		const tunnelList = Array.from(activeTunnels)
		const viewerList = Array.from(activeViewers)

		return {
			activeServers: serverList,
			activeTunnels: tunnelList,
			activeViewers: viewerList,
			lanDiscoveryActive: requestedLanDiscoveryActive,
			requestedRemoteIdleHosting,
			effectiveRemoteIdleHosting,
			idleHostingAllowed,
			shouldRun,
			serviceRunning,
			notification,
			lastStopReason,
			lastSyncError,
			lastLanDiscoveryError,
		}
	}

	const notifyListeners = (state: HostServiceDemandState): void => {
		for (const listener of listeners) {
			listener(state)
		}
	}

	const applyBridgeSync = (
		bridge: IngotHostBridge,
		shouldRun: boolean,
		notification: HostServiceNotificationContent | null,
	): void => {
		const title = notification?.title ?? ""
		const detail = notification?.detail ?? ""
		if (typeof bridge.syncForegroundServiceDemand === "function") {
			bridge.syncForegroundServiceDemand(shouldRun, title, detail)
			return
		}
		if (shouldRun && typeof bridge.start === "function") {
			bridge.start(title, detail)
			return
		}
		if (!shouldRun && typeof bridge.stop === "function") {
			bridge.stop()
		}
	}

	const syncWithBridge = (): HostServiceSyncResult => {
		if (disposed) {
			return {
				ok: false,
				changed: false,
				error: i18n.t("errors.androidHost.disposed"),
				lanDiscoveryError: lastLanDiscoveryError,
				state: buildState(),
			}
		}

		const bridge = resolveBridge()
		const idleHostingAllowed = isIdleHostingAllowed()
		const effectiveRemoteIdleHosting = idleHostingAllowed && requestedRemoteIdleHosting
		const shouldRun = activeServers.size > 0 || activeTunnels.size > 0 || effectiveRemoteIdleHosting
		const notification = formatHostServiceNotification({
			serverCount: activeServers.size,
			tunnelCount: activeTunnels.size,
			remoteIdleHosting: effectiveRemoteIdleHosting,
		})

		if (!bridge) {
			lastSynced = null
			syncedLanDiscoveryActive = null
			lastSyncError = null
			lastLanDiscoveryError = null
			const state = buildState()
			notifyListeners(state)
			return { ok: true, changed: false, error: null, lanDiscoveryError: null, state }
		}

		const actualRunning = readActualServiceRunning(bridge)
		const nextTitle = notification?.title ?? ""
		const nextDetail = notification?.detail ?? ""

		let needsSync = false
		const needsLanDiscoverySync =
			syncedLanDiscoveryActive === null
				? requestedLanDiscoveryActive
				: syncedLanDiscoveryActive !== requestedLanDiscoveryActive

		if (shouldRun) {
			needsSync =
				lastSynced === null ||
				!lastSynced.running ||
				lastSynced.title !== nextTitle ||
				lastSynced.detail !== nextDetail ||
				actualRunning === false
		} else {
			needsSync =
				actualRunning === true ||
				lastSynced?.running === true ||
				(actualRunning === null && lastSynced === null)
		}

		let changed = false
		let serviceError: string | null = null
		let discoveryError: string | null = null
		try {
			if (needsSync) {
				applyBridgeSync(bridge, shouldRun, notification)
				lastSynced = { running: shouldRun, title: nextTitle, detail: nextDetail }
				changed = true
			}
		} catch (error: unknown) {
			serviceError = formatErrorMessage(error)
		}

		if (needsLanDiscoverySync) {
			try {
				if (typeof bridge.syncLanDiscoveryDemand === "function") {
					const lockSynced = bridge.syncLanDiscoveryDemand(requestedLanDiscoveryActive)
					if (!lockSynced) {
						throw new Error(i18n.t("errors.androidHost.multicastSyncFailed"))
					}
				} else if (requestedLanDiscoveryActive) {
					throw new Error(i18n.t("errors.androidHost.multicastUnavailable"))
				}
				syncedLanDiscoveryActive = requestedLanDiscoveryActive
				changed = true
			} catch (error: unknown) {
				discoveryError = formatErrorMessage(error)
			}
		}

		lastSyncError = serviceError
		lastLanDiscoveryError = discoveryError
		if (shouldRun && serviceError === null) {
			lastStopReason = null
		}
		const state = buildState()
		notifyListeners(state)
		return {
			ok: serviceError === null,
			changed,
			error: serviceError,
			lanDiscoveryError: discoveryError,
			state,
		}
	}

	const handleNativeServiceStopped = (rawEvent: unknown): HostServiceDemandState => {
		const reason = readStopReason(rawEvent)
		const previousState = buildState()

		activeServers.clear()
		activeTunnels.clear()
		requestedRemoteIdleHosting = false
		lastSynced = { running: false, title: "", detail: "" }
		lastStopReason = reason
		lastSyncError = null
		lastLanDiscoveryError = null

		options?.onNotificationStop?.({ reason, previousState })

		const nextState = buildState()
		notifyListeners(nextState)
		return nextState
	}

	const shouldAttachWindowListener = options?.attachWindowListener !== false
	if (shouldAttachWindowListener && typeof window !== "undefined") {
		window.__INGOT_ON_HOST_SERVICE_STOPPED__ = handleNativeServiceStopped
	}

	const reconcile = (snapshot?: HostServiceDemandSnapshot): HostServiceSyncResult => {
		if (snapshot?.servers !== undefined) {
			replaceIdSet(activeServers, snapshot.servers)
		}
		if (snapshot?.tunnels !== undefined) {
			replaceIdSet(activeTunnels, snapshot.tunnels)
		}
		if (snapshot?.viewers !== undefined) {
			replaceIdSet(activeViewers, snapshot.viewers)
		}
		if (snapshot?.lanDiscoveryActive !== undefined) {
			requestedLanDiscoveryActive = snapshot.lanDiscoveryActive
		}
		if (snapshot?.remoteIdleHosting !== undefined) {
			requestedRemoteIdleHosting = snapshot.remoteIdleHosting
		}
		return syncWithBridge()
	}

	const acquireServer = (serverId: string): HostServiceSyncResult => {
		const normalized = normalizeId(serverId)
		if (normalized !== null) {
			activeServers.add(normalized)
		}
		return syncWithBridge()
	}

	const releaseServer = (serverId: string): HostServiceSyncResult => {
		const normalized = normalizeId(serverId)
		if (normalized !== null) {
			activeServers.delete(normalized)
		}
		return syncWithBridge()
	}

	const setActiveServers = (serverIds: Iterable<string>): HostServiceSyncResult => {
		replaceIdSet(activeServers, serverIds)
		return syncWithBridge()
	}

	const acquireTunnel = (tunnelId: string): HostServiceSyncResult => {
		const normalized = normalizeId(tunnelId)
		if (normalized !== null) {
			activeTunnels.add(normalized)
		}
		return syncWithBridge()
	}

	const releaseTunnel = (tunnelId: string): HostServiceSyncResult => {
		const normalized = normalizeId(tunnelId)
		if (normalized !== null) {
			activeTunnels.delete(normalized)
		}
		return syncWithBridge()
	}

	const setActiveTunnels = (tunnelIds: Iterable<string>): HostServiceSyncResult => {
		replaceIdSet(activeTunnels, tunnelIds)
		return syncWithBridge()
	}

	const acquireViewer = (viewerId: string): HostServiceSyncResult => {
		const normalized = normalizeId(viewerId)
		if (normalized !== null) {
			activeViewers.add(normalized)
		}
		return syncWithBridge()
	}

	const releaseViewer = (viewerId: string): HostServiceSyncResult => {
		const normalized = normalizeId(viewerId)
		if (normalized !== null) {
			activeViewers.delete(normalized)
		}
		return syncWithBridge()
	}

	const setActiveViewers = (viewerIds: Iterable<string>): HostServiceSyncResult => {
		replaceIdSet(activeViewers, viewerIds)
		return syncWithBridge()
	}

	const setLanDiscoveryActive = (active: boolean): HostServiceSyncResult => {
		requestedLanDiscoveryActive = active

		if (disposed) {
			return {
				ok: false,
				changed: false,
				error: i18n.t("errors.androidHost.disposed"),
				lanDiscoveryError: lastLanDiscoveryError,
				state: buildState(),
			}
		}

		const bridge = resolveBridge()
		if (!bridge) {
			syncedLanDiscoveryActive = null
			lastLanDiscoveryError = null
			const state = buildState()
			notifyListeners(state)
			return { ok: true, changed: false, error: null, lanDiscoveryError: null, state }
		}

		const needsSync =
			syncedLanDiscoveryActive === null ? active : syncedLanDiscoveryActive !== active
		if (!needsSync) {
			lastLanDiscoveryError = null
			const state = buildState()
			notifyListeners(state)
			return { ok: true, changed: false, error: null, lanDiscoveryError: null, state }
		}

		try {
			if (typeof bridge.syncLanDiscoveryDemand === "function") {
				const lockSynced = bridge.syncLanDiscoveryDemand(active)
				if (!lockSynced) {
					throw new Error(i18n.t("errors.androidHost.multicastSyncFailed"))
				}
			} else if (active) {
				throw new Error(i18n.t("errors.androidHost.multicastUnavailable"))
			}
			syncedLanDiscoveryActive = active
			lastLanDiscoveryError = null
			const state = buildState()
			notifyListeners(state)
			return { ok: true, changed: true, error: null, lanDiscoveryError: null, state }
		} catch (error: unknown) {
			lastLanDiscoveryError = formatErrorMessage(error)
			const state = buildState()
			notifyListeners(state)
			return {
				ok: true,
				changed: false,
				error: null,
				lanDiscoveryError: lastLanDiscoveryError,
				state,
			}
		}
	}

	const setRemoteIdleHosting = (enabled: boolean): HostServiceSyncResult => {
		requestedRemoteIdleHosting = enabled
		return syncWithBridge()
	}

	const subscribe = (listener: (state: HostServiceDemandState) => void): (() => void) => {
		listeners.add(listener)
		return () => {
			listeners.delete(listener)
		}
	}

	const dispose = (): void => {
		disposed = true
		listeners.clear()
		const bridge = resolveBridge()
		if (syncedLanDiscoveryActive === true && bridge?.syncLanDiscoveryDemand) {
			try {
				const lockReleased = bridge.syncLanDiscoveryDemand(false)
				if (!lockReleased) {
					console.error("[Ingot] Android multicast discovery lock could not be released.")
				}
			} catch (error: unknown) {
				console.error("[Ingot] Android multicast discovery lock release failed:", error)
			}
		}
		if (
			typeof window !== "undefined" &&
			window.__INGOT_ON_HOST_SERVICE_STOPPED__ === handleNativeServiceStopped
		) {
			delete window.__INGOT_ON_HOST_SERVICE_STOPPED__
		}
	}

	return {
		getState: buildState,
		subscribe,
		reconcile,
		acquireServer,
		releaseServer,
		setActiveServers,
		acquireTunnel,
		releaseTunnel,
		setActiveTunnels,
		acquireViewer,
		releaseViewer,
		setActiveViewers,
		setLanDiscoveryActive,
		setRemoteIdleHosting,
		handleNativeServiceStopped,
		dispose,
	}
}
