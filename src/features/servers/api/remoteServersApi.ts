import {
	type MutationFilters,
	type QueryClient,
	queryOptions,
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState } from "react"
import type {
	RemoteConnectResult,
	RemoteMutationAction,
	RemoteOperationResult,
	RemoteServerLifecycleState,
	RemoteServerMetrics,
	RemoteServerSummary,
	RemoteServersPage,
	RemoteStreamErrorCode,
	RemoteStreamEvent,
	RemoteStreamLogSeverity,
	RemoteSubscribeResult,
	RemoteSubscriptionKind,
} from "@/bindings"
import { rpc } from "@/shared/api/rpc"
import { i18n } from "@/shared/i18n/i18n"

const MAX_RETIRED_SESSIONS = 512
const MAX_CATALOG_PAGES = 64
export const DEFAULT_MAX_EARLY_BUFFERED_EVENTS = 128
export const DEFAULT_MAX_LOG_ENTRIES = 1000
export const DEFAULT_MAX_METRICS_HISTORY = 60

export const remoteServerKeys = {
	all: ["remoteServers"] as const,
	peer: (peerId: string) => {
		return [...remoteServerKeys.all, peerId] as const
	},
	session: (peerId: string, sessionId: string) => {
		return [...remoteServerKeys.all, peerId, sessionId] as const
	},
	list: (peerId: string, sessionId: string) => {
		return [...remoteServerKeys.all, peerId, sessionId, "list"] as const
	},
	server: (peerId: string, sessionId: string, serverId: string) => {
		return [...remoteServerKeys.all, peerId, sessionId, serverId] as const
	},
	status: (peerId: string, sessionId: string, serverId: string) => {
		return [...remoteServerKeys.all, peerId, sessionId, serverId, "status"] as const
	},
	metrics: (peerId: string, sessionId: string, serverId: string) => {
		return [...remoteServerKeys.all, peerId, sessionId, serverId, "metrics"] as const
	},
	logs: (peerId: string, sessionId: string, serverId: string) => {
		return [...remoteServerKeys.all, peerId, sessionId, serverId, "logs"] as const
	},
	action: (peerId: string, serverId: string) => {
		return [...remoteServerKeys.all, peerId, serverId, "action"] as const
	},
	operation: (peerId: string, sessionId: string, operationId: string) => {
		return [...remoteServerKeys.all, peerId, sessionId, "operation", operationId] as const
	},
}

export class RetiredRemoteSessionError extends Error {
	readonly peerId: string
	readonly sessionId: string

	constructor(peerId: string, sessionId: string, message?: string) {
		super(
			message ??
				i18n.t("errors.remoteSessionRetired", {
					sessionId,
					peerId,
				}),
		)
		this.name = "RetiredRemoteSessionError"
		this.peerId = peerId
		this.sessionId = sessionId
	}
}

export class RemoteSessionTracker {
	private readonly activeByPeer = new Map<string, string>()
	private readonly connectGenerationByPeer = new Map<string, number>()
	private readonly retiredOrder: string[] = []
	private readonly retiredReasons = new Map<string, string | null>()

	beginConnect = (peerId: string): number => {
		const next = (this.connectGenerationByPeer.get(peerId) ?? 0) + 1
		this.connectGenerationByPeer.set(peerId, next)
		return next
	}

	cancelConnect = (peerId: string): void => {
		const next = (this.connectGenerationByPeer.get(peerId) ?? 0) + 1
		this.connectGenerationByPeer.set(peerId, next)
	}

	isConnectCurrent = (peerId: string, generation: number): boolean => {
		return this.connectGenerationByPeer.get(peerId) === generation
	}

	activateSession = (peerId: string, sessionId: string): void => {
		const previous = this.activeByPeer.get(peerId)
		if (previous !== undefined && previous !== sessionId) {
			this.markRetiredId(previous)
		}
		this.activeByPeer.set(peerId, sessionId)
	}

	retireSession = (sessionId: string, peerId?: string): void => {
		this.markRetiredId(sessionId)
		if (peerId !== undefined) {
			if (this.activeByPeer.get(peerId) === sessionId) {
				this.activeByPeer.delete(peerId)
			}
			const nextGen = (this.connectGenerationByPeer.get(peerId) ?? 0) + 1
			this.connectGenerationByPeer.set(peerId, nextGen)
			return
		}
		for (const [entryPeerId, activeSessionId] of this.activeByPeer.entries()) {
			if (activeSessionId === sessionId) {
				this.activeByPeer.delete(entryPeerId)
				const nextGen = (this.connectGenerationByPeer.get(entryPeerId) ?? 0) + 1
				this.connectGenerationByPeer.set(entryPeerId, nextGen)
			}
		}
	}

	isSessionRetired = (peerId: string, sessionId: string): boolean => {
		if (this.retiredReasons.has(sessionId)) {
			return true
		}
		const active = this.activeByPeer.get(peerId)
		return active !== undefined && active !== sessionId
	}

	getActiveSession = (peerId: string): string | null => {
		return this.activeByPeer.get(peerId) ?? null
	}

	clear = (): void => {
		this.activeByPeer.clear()
		this.connectGenerationByPeer.clear()
		this.retiredOrder.length = 0
		this.retiredReasons.clear()
	}

	recordEarlyDisconnect = (sessionId: string, reason: string | null): void => {
		this.markRetiredId(sessionId, reason)
	}

	getRetiredReason = (sessionId: string): string | null | undefined => {
		return this.retiredReasons.get(sessionId)
	}

	private markRetiredId = (sessionId: string, reason: string | null = null): void => {
		if (this.retiredReasons.has(sessionId)) {
			return
		}
		this.retiredReasons.set(sessionId, reason)
		this.retiredOrder.push(sessionId)
		while (this.retiredOrder.length > MAX_RETIRED_SESSIONS) {
			const oldest = this.retiredOrder.shift()
			if (oldest !== undefined) {
				this.retiredReasons.delete(oldest)
			}
		}
	}
}

export const defaultRemoteSessionTracker = new RemoteSessionTracker()

export interface RemoteServersListResult {
	peerId: string
	sessionId: string
	servers: RemoteServerSummary[]
	grantRevision: string
	authorized: true
}

export interface ConnectRemotePeerOptions {
	tracker?: RemoteSessionTracker
	queryClient?: QueryClient
}

export interface DisconnectRemotePeerOptions {
	peerId?: string
	tracker?: RemoteSessionTracker
	queryClient?: QueryClient
}

export interface FetchRemoteServersOptions {
	tracker?: RemoteSessionTracker
	signal?: AbortSignal
}

export interface UseRemoteServersListOptions {
	enabled?: boolean
	tracker?: RemoteSessionTracker
}

export const isAuthorizedEmptyRemoteServers = (
	result: RemoteServersListResult | undefined,
): boolean => {
	return result !== undefined && result.authorized && result.servers.length === 0
}

export const connectRemotePeer = async (
	peerId: string,
	options?: ConnectRemotePeerOptions,
): Promise<RemoteConnectResult> => {
	const tracker = options?.tracker ?? defaultRemoteSessionTracker
	const previousSessionId = tracker.getActiveSession(peerId)
	const generation = tracker.beginConnect(peerId)
	const result = await rpc.remote.connect_peer(peerId)

	if (!tracker.isConnectCurrent(peerId, generation)) {
		// Another connect or disconnect superseded this attempt while dialing.
		try {
			await rpc.remote.disconnect_peer(result.sessionId)
		} catch {
			// Best-effort cleanup of superseded session.
		}
		throw new RetiredRemoteSessionError(peerId, result.sessionId)
	}

	tracker.activateSession(result.peerId, result.sessionId)

	if (
		options?.queryClient !== undefined &&
		previousSessionId !== null &&
		previousSessionId !== result.sessionId
	) {
		void options.queryClient.cancelQueries({
			queryKey: remoteServerKeys.session(peerId, previousSessionId),
		})
		options.queryClient.removeQueries({
			queryKey: remoteServerKeys.session(peerId, previousSessionId),
		})
	}

	return result
}

export const disconnectRemotePeer = async (
	sessionId: string,
	options?: DisconnectRemotePeerOptions,
): Promise<void> => {
	const tracker = options?.tracker ?? defaultRemoteSessionTracker
	tracker.retireSession(sessionId, options?.peerId)

	if (options?.queryClient !== undefined && options.peerId !== undefined) {
		await options.queryClient.cancelQueries({
			queryKey: remoteServerKeys.session(options.peerId, sessionId),
		})
		options.queryClient.removeQueries({
			queryKey: remoteServerKeys.session(options.peerId, sessionId),
		})
	}

	await rpc.remote.disconnect_peer(sessionId)
}

export const fetchRemoteServersList = async (
	peerId: string,
	sessionId: string,
	options?: FetchRemoteServersOptions,
): Promise<RemoteServersListResult> => {
	const tracker = options?.tracker ?? defaultRemoteSessionTracker
	const signal = options?.signal

	const assertActive = (): void => {
		if (signal?.aborted || tracker.isSessionRetired(peerId, sessionId)) {
			throw new RetiredRemoteSessionError(peerId, sessionId)
		}
	}

	assertActive()

	const servers: RemoteServerSummary[] = []
	let cursor: string | null = null
	let grantRevision = "0"

	for (let pageIndex = 0; pageIndex < MAX_CATALOG_PAGES; pageIndex += 1) {
		const page: RemoteServersPage = await rpc.remote.list_remote_servers(sessionId, cursor, null)
		assertActive()

		if (page.sessionId !== sessionId || page.peerId !== peerId) {
			throw new RetiredRemoteSessionError(peerId, sessionId, i18n.t("errors.remoteCatalogMismatch"))
		}

		grantRevision = page.grantRevision
		servers.push(...page.servers)

		if (page.nextCursor === null) {
			break
		}
		cursor = page.nextCursor
	}

	return {
		peerId,
		sessionId,
		servers,
		grantRevision,
		authorized: true,
	}
}

export const remoteServersListQueryOptions = (
	peerId: string,
	sessionId: string,
	options?: UseRemoteServersListOptions,
) => {
	const tracker = options?.tracker ?? defaultRemoteSessionTracker
	const enabled =
		peerId.length > 0 &&
		sessionId.length > 0 &&
		!tracker.isSessionRetired(peerId, sessionId) &&
		(options?.enabled ?? true)

	return queryOptions({
		queryKey: remoteServerKeys.list(peerId, sessionId),
		queryFn: ({ signal }) => {
			return fetchRemoteServersList(peerId, sessionId, { tracker, signal })
		},
		enabled,
		retry: false,
		refetchOnWindowFocus: false,
	})
}

export const useConnectRemotePeer = (
	tracker: RemoteSessionTracker = defaultRemoteSessionTracker,
) => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (peerId: string) => {
			return connectRemotePeer(peerId, { tracker, queryClient })
		},
	})
}

export const useDisconnectRemotePeer = (
	tracker: RemoteSessionTracker = defaultRemoteSessionTracker,
) => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { sessionId: string; peerId?: string }) => {
			return disconnectRemotePeer(input.sessionId, {
				peerId: input.peerId,
				tracker,
				queryClient,
			})
		},
	})
}

export const useRemoteServersList = (
	peerId: string,
	sessionId: string,
	options?: UseRemoteServersListOptions,
) => {
	return useQuery(remoteServersListQueryOptions(peerId, sessionId, options))
}

export type RemoteSubscriptionStatus =
	| "idle"
	| "subscribing"
	| "active"
	| "reconciling"
	| "closed"
	| "error"

export interface RemoteLogLineEntry {
	kind: "line"
	sequence: number
	severity: RemoteStreamLogSeverity
	text: string
	truncated: boolean
}

export interface RemoteLogGapEntry {
	kind: "gap"
	sequence: number
	droppedCount: number
}

export type RemoteLogEntry = RemoteLogLineEntry | RemoteLogGapEntry

export interface RemoteSubscriptionSnapshot {
	status: RemoteSubscriptionStatus
	peerId: string
	sessionId: string
	serverId: string
	kind: RemoteSubscriptionKind
	subscriptionId: string | null
	baselineCursor: number | null
	lastSequence: number
	summary: RemoteServerSummary | null
	lifecycleState: RemoteServerLifecycleState | null
	metrics: RemoteServerMetrics | null
	metricsHistory: RemoteServerMetrics[]
	logs: RemoteLogEntry[]
	gapCount: number
	streamError: RemoteStreamErrorCode | null
	setupError: unknown
}

export interface RemoteSubscriptionOwnerOptions {
	peerId: string
	sessionId: string
	serverId: string
	kind: RemoteSubscriptionKind
	maxBufferedEvents?: number
	maxLogEntries?: number
	onSnapshot?: (snapshot: RemoteSubscriptionSnapshot) => void
}

const createInitialSnapshot = (
	options: RemoteSubscriptionOwnerOptions,
): RemoteSubscriptionSnapshot => {
	return {
		status: "idle",
		peerId: options.peerId,
		sessionId: options.sessionId,
		serverId: options.serverId,
		kind: options.kind,
		subscriptionId: null,
		baselineCursor: null,
		lastSequence: 0,
		summary: null,
		lifecycleState: null,
		metrics: null,
		metricsHistory: [],
		logs: [],
		gapCount: 0,
		streamError: null,
		setupError: null,
	}
}

export class RemoteSubscriptionOwner {
	private readonly peerId: string
	private readonly sessionId: string
	private readonly serverId: string
	private readonly kind: RemoteSubscriptionKind
	private readonly maxBufferedEvents: number
	private readonly maxLogEntries: number
	private readonly onSnapshot?: (snapshot: RemoteSubscriptionSnapshot) => void

	private state: RemoteSubscriptionSnapshot
	private started = false
	private disposed = false
	private streamClosed = false
	private unlisten: (() => void) | null = null
	private readonly earlyBuffer: RemoteStreamEvent[] = []
	private readonly unsubscribedIds = new Set<string>()
	private reconciling = false

	constructor(options: RemoteSubscriptionOwnerOptions) {
		this.peerId = options.peerId
		this.sessionId = options.sessionId
		this.serverId = options.serverId
		this.kind = options.kind
		this.maxBufferedEvents = Math.max(
			1,
			options.maxBufferedEvents ?? DEFAULT_MAX_EARLY_BUFFERED_EVENTS,
		)
		this.maxLogEntries = Math.max(1, options.maxLogEntries ?? DEFAULT_MAX_LOG_ENTRIES)
		this.onSnapshot = options.onSnapshot
		this.state = createInitialSnapshot(options)
	}

	getSnapshot = (): RemoteSubscriptionSnapshot => {
		return this.state
	}

	start = async (): Promise<void> => {
		if (this.disposed || this.started) {
			return
		}
		this.started = true
		this.state = {
			...this.state,
			status: "subscribing",
			setupError: null,
			streamError: null,
		}

		let unlisten: (() => void) | null = null
		try {
			// Register event listener BEFORE calling subscribe_remote so no early frames are missed.
			unlisten = await rpc.events.on_remote_stream_event.on((event) => {
				this.handleStreamEvent(event)
			})
		} catch (error: unknown) {
			if (!this.disposed) {
				this.state = {
					...this.state,
					status: "error",
					setupError: error,
				}
				this.emitSnapshot()
			}
			return
		}

		if (this.disposed) {
			this.safeUnlisten(unlisten)
			return
		}
		this.unlisten = unlisten
		this.emitSnapshot()

		await this.openAndApplySubscription()
	}

	dispose = (): void => {
		if (this.disposed) {
			return
		}
		this.disposed = true
		this.earlyBuffer.length = 0
		this.disposeListenerOnly()

		const activeSubId = this.state.subscriptionId
		if (activeSubId !== null && !this.streamClosed) {
			this.triggerHostUnsubscribe(activeSubId)
		}
	}

	private openAndApplySubscription = async (): Promise<void> => {
		let result: RemoteSubscribeResult
		try {
			result = await rpc.remote.subscribe_remote(this.sessionId, this.serverId, this.kind)
		} catch (error: unknown) {
			this.earlyBuffer.length = 0
			this.reconciling = false
			this.disposeListenerOnly()
			if (!this.disposed) {
				this.state = {
					...this.state,
					status: "error",
					setupError: error,
				}
				this.emitSnapshot()
			}
			return
		}

		if (this.disposed) {
			this.earlyBuffer.length = 0
			this.disposeListenerOnly()
			this.triggerHostUnsubscribe(result.subscriptionId)
			return
		}

		if (
			result.sessionId !== this.sessionId ||
			result.serverId !== this.serverId ||
			result.kind !== this.kind
		) {
			this.earlyBuffer.length = 0
			this.reconciling = false
			this.disposeListenerOnly()
			this.triggerHostUnsubscribe(result.subscriptionId)
			this.state = {
				...this.state,
				status: "error",
				setupError: new Error(i18n.t("errors.remoteSessionMismatch")),
			}
			this.emitSnapshot()
			return
		}

		this.applyBaselineResult(result)
		const needsGapReconcile = this.drainAndReconcileEarlyBuffer(
			result.subscriptionId,
			result.baselineCursor,
		)
		this.reconciling = false

		if (needsGapReconcile && !this.streamClosed && !this.disposed) {
			this.state = {
				...this.state,
				status: "reconciling",
			}
			this.emitSnapshot()
			void this.reconcileStatusOrMetricsGap()
			return
		}

		this.emitSnapshot()
	}

	private applyBaselineResult = (result: RemoteSubscribeResult): void => {
		let nextSummary = this.state.summary
		let nextLifecycle = this.state.lifecycleState
		let nextMetrics = this.state.metrics
		let nextMetricsHistory = this.state.metricsHistory

		if (result.baseline.kind === "status") {
			nextSummary = result.baseline.summary
			nextLifecycle = result.baseline.summary.lifecycleState
		} else if (result.baseline.kind === "metrics") {
			nextSummary = result.baseline.summary
			nextLifecycle = result.baseline.summary.lifecycleState
			nextMetrics = result.baseline.metrics
			nextMetricsHistory =
				result.baseline.metrics !== null
					? this.appendMetricsSample(this.state.metricsHistory, result.baseline.metrics)
					: this.state.metricsHistory
		}

		this.streamClosed = false
		this.state = {
			...this.state,
			status: "active",
			subscriptionId: result.subscriptionId,
			baselineCursor: result.baselineCursor,
			lastSequence: result.baselineCursor,
			summary: nextSummary,
			lifecycleState: nextLifecycle,
			metrics: nextMetrics,
			metricsHistory: nextMetricsHistory,
			streamError: null,
			setupError: null,
		}
	}

	private drainAndReconcileEarlyBuffer = (
		subscriptionId: string,
		baselineCursor: number,
	): boolean => {
		const pending = this.earlyBuffer.splice(0, this.earlyBuffer.length)
		const matching = pending
			.filter((event) => {
				return event.subscriptionId === subscriptionId && event.sequence > baselineCursor
			})
			.sort((left, right) => {
				return left.sequence - right.sequence
			})

		let needsGapReconcile = false
		for (const event of matching) {
			if (this.applyLiveEvent(event)) {
				needsGapReconcile = true
			}
			if (this.streamClosed || this.disposed) {
				break
			}
		}
		return needsGapReconcile
	}

	private handleStreamEvent = (event: RemoteStreamEvent): void => {
		if (this.disposed) {
			return
		}
		if (
			event.sessionId !== this.sessionId ||
			event.serverId !== this.serverId ||
			event.kind !== this.kind
		) {
			return
		}

		const activeSubId = this.state.subscriptionId
		if (activeSubId === null || this.reconciling) {
			if (this.earlyBuffer.length >= this.maxBufferedEvents) {
				this.earlyBuffer.shift()
			}
			this.earlyBuffer.push(event)
			return
		}

		if (event.subscriptionId !== activeSubId) {
			return
		}

		const needsGapReconcile = this.applyLiveEvent(event)
		if (needsGapReconcile && !this.streamClosed && !this.disposed) {
			this.state = {
				...this.state,
				status: "reconciling",
			}
			this.emitSnapshot()
			void this.reconcileStatusOrMetricsGap()
			return
		}

		this.emitSnapshot()
	}

	private applyLiveEvent = (event: RemoteStreamEvent): boolean => {
		if (event.sequence <= this.state.lastSequence) {
			return false
		}

		const expectedSequence = this.state.lastSequence + 1
		const missingCount = event.sequence > expectedSequence ? event.sequence - expectedSequence : 0
		this.state = {
			...this.state,
			lastSequence: event.sequence,
			gapCount: this.state.gapCount + missingCount,
		}

		const payload = event.payload
		switch (payload.type) {
			case "statusChanged": {
				const nextSummary =
					this.state.summary !== null
						? { ...this.state.summary, lifecycleState: payload.lifecycleState }
						: null
				this.state = {
					...this.state,
					summary: nextSummary,
					lifecycleState: payload.lifecycleState,
				}
				return missingCount > 0
			}
			case "statusReconciled": {
				this.state = {
					...this.state,
					status: "active",
					summary: payload.summary,
					lifecycleState: payload.summary.lifecycleState,
				}
				return false
			}
			case "metricsSample": {
				const nextHistory =
					payload.metrics !== null
						? this.appendMetricsSample(this.state.metricsHistory, payload.metrics)
						: this.state.metricsHistory
				this.state = {
					...this.state,
					metrics: payload.metrics,
					metricsHistory: nextHistory,
				}
				return missingCount > 0
			}
			case "metricsReconciled": {
				const nextHistory =
					payload.metrics !== null
						? this.appendMetricsSample(this.state.metricsHistory, payload.metrics)
						: this.state.metricsHistory
				this.state = {
					...this.state,
					status: "active",
					metrics: payload.metrics,
					metricsHistory: nextHistory,
				}
				return false
			}
			case "logLine": {
				const additions: RemoteLogEntry[] = []
				if (missingCount > 0) {
					additions.push({
						kind: "gap",
						sequence: expectedSequence,
						droppedCount: missingCount,
					})
				}
				additions.push({
					kind: "line",
					sequence: event.sequence,
					severity: payload.severity,
					text: payload.text,
					truncated: payload.truncated,
				})
				this.appendLogEntries(additions)
				return false
			}
			case "logGap": {
				const additions: RemoteLogEntry[] = []
				if (missingCount > 0) {
					additions.push({
						kind: "gap",
						sequence: expectedSequence,
						droppedCount: missingCount,
					})
				}
				additions.push({
					kind: "gap",
					sequence: event.sequence,
					droppedCount: payload.droppedCount,
				})
				this.appendLogEntries(additions)
				return false
			}
			case "closed": {
				this.streamClosed = true
				this.disposeListenerOnly()
				this.state = {
					...this.state,
					status: payload.error !== null ? "error" : "closed",
					streamError: payload.error,
				}
				return false
			}
		}
	}

	private appendMetricsSample = (
		history: readonly RemoteServerMetrics[],
		sample: RemoteServerMetrics,
	): RemoteServerMetrics[] => {
		const last = history.at(-1)
		if (last && last.sampleTimeUnixMs === sample.sampleTimeUnixMs) {
			return [...history.slice(0, -1), sample]
		}
		const combined = [...history, sample]
		if (combined.length > DEFAULT_MAX_METRICS_HISTORY) {
			return combined.slice(combined.length - DEFAULT_MAX_METRICS_HISTORY)
		}
		return combined
	}

	private appendLogEntries = (additions: RemoteLogEntry[]): void => {
		const combined = [...this.state.logs, ...additions]
		const trimmed =
			combined.length > this.maxLogEntries
				? combined.slice(combined.length - this.maxLogEntries)
				: combined
		this.state = {
			...this.state,
			logs: trimmed,
		}
	}

	private reconcileStatusOrMetricsGap = async (): Promise<void> => {
		if (this.disposed || this.reconciling || this.kind === "logs") {
			return
		}
		this.reconciling = true
		const previousSubId = this.state.subscriptionId
		this.state = {
			...this.state,
			subscriptionId: null,
		}
		if (previousSubId !== null) {
			this.triggerHostUnsubscribe(previousSubId)
		}
		await this.openAndApplySubscription()
	}

	private triggerHostUnsubscribe = (subscriptionId: string): void => {
		if (this.unsubscribedIds.has(subscriptionId)) {
			return
		}
		this.unsubscribedIds.add(subscriptionId)
		void rpc.remote.unsubscribe_remote(this.sessionId, subscriptionId).catch(() => {
			// Best-effort cleanup; host session teardown or duplicate calls are harmless.
		})
	}

	private disposeListenerOnly = (): void => {
		const unlisten = this.unlisten
		if (unlisten === null) {
			return
		}
		this.unlisten = null
		this.safeUnlisten(unlisten)
	}

	private safeUnlisten = (unlisten: () => void): void => {
		try {
			unlisten()
		} catch {
			// Listener teardown must remain idempotent.
		}
	}

	private emitSnapshot = (): void => {
		if (this.disposed) {
			return
		}
		this.onSnapshot?.(this.state)
	}
}

export interface UseRemoteSubscriptionOptions {
	peerId: string
	sessionId: string
	serverId: string
	kind: RemoteSubscriptionKind
	enabled?: boolean
	maxBufferedEvents?: number
	maxLogEntries?: number
}

export const useRemoteSubscription = (
	options: UseRemoteSubscriptionOptions,
): RemoteSubscriptionSnapshot => {
	const {
		peerId,
		sessionId,
		serverId,
		kind,
		enabled = true,
		maxBufferedEvents,
		maxLogEntries,
	} = options

	const ownerRef = useRef<RemoteSubscriptionOwner | null>(null)

	const [snapshot, setSnapshot] = useState<RemoteSubscriptionSnapshot>(() => {
		return createInitialSnapshot({ peerId, sessionId, serverId, kind })
	})

	const shouldRun = useMemo(() => {
		return enabled && peerId.length > 0 && sessionId.length > 0 && serverId.length > 0
	}, [enabled, peerId, sessionId, serverId])

	useEffect(() => {
		if (!shouldRun) {
			return
		}

		const owner = new RemoteSubscriptionOwner({
			peerId,
			sessionId,
			serverId,
			kind,
			maxBufferedEvents,
			maxLogEntries,
			onSnapshot: (next) => {
				setSnapshot(next)
			},
		})
		ownerRef.current = owner
		void owner.start()

		return () => {
			owner.dispose()
			if (ownerRef.current === owner) {
				ownerRef.current = null
			}
		}
	}, [shouldRun, peerId, sessionId, serverId, kind, maxBufferedEvents, maxLogEntries])

	const matchesCurrentTarget =
		snapshot.peerId === peerId &&
		snapshot.sessionId === sessionId &&
		snapshot.serverId === serverId &&
		snapshot.kind === kind

	if (!shouldRun || !matchesCurrentTarget) {
		return createInitialSnapshot({ peerId, sessionId, serverId, kind })
	}

	return snapshot
}

export interface RunRemoteActionInput {
	peerId: string
	sessionId: string
	serverId: string
	operationId: string
	action: RemoteMutationAction
}

export interface GetRemoteOperationInput {
	peerId: string
	sessionId: string
	operationId: string
}

export const createRemoteOperationId = (): string => {
	const createdAtMs = Date.now()
	if (
		typeof globalThis.crypto !== "undefined" &&
		typeof globalThis.crypto.randomUUID === "function"
	) {
		return `${createdAtMs}-${globalThis.crypto.randomUUID()}`
	}
	const bytes = new Uint8Array(16)
	if (
		typeof globalThis.crypto !== "undefined" &&
		typeof globalThis.crypto.getRandomValues === "function"
	) {
		globalThis.crypto.getRandomValues(bytes)
	} else {
		for (let index = 0; index < bytes.length; index += 1) {
			bytes[index] = Math.floor(Math.random() * 256)
		}
	}
	const hex = Array.from(bytes, (byte) => {
		return byte.toString(16).padStart(2, "0")
	}).join("")
	return `${createdAtMs}-${hex}`
}

export const remoteActionMutationFilter = (peerId: string, serverId: string): MutationFilters => {
	return {
		mutationKey: remoteServerKeys.action(peerId, serverId),
	}
}

export const useIsRemoteActionPending = (peerId: string, serverId: string): boolean => {
	return useIsMutating(remoteActionMutationFilter(peerId, serverId)) > 0
}

export const runRemoteAction = async (
	input: RunRemoteActionInput,
	tracker: RemoteSessionTracker = defaultRemoteSessionTracker,
): Promise<RemoteOperationResult> => {
	if (tracker.isSessionRetired(input.peerId, input.sessionId)) {
		throw new RetiredRemoteSessionError(input.peerId, input.sessionId)
	}
	const result = await rpc.remote.run_remote_action(
		input.sessionId,
		input.serverId,
		input.operationId,
		input.action,
	)
	if (tracker.isSessionRetired(input.peerId, input.sessionId)) {
		throw new RetiredRemoteSessionError(input.peerId, input.sessionId)
	}
	return result
}

export const getRemoteOperation = async (
	input: GetRemoteOperationInput,
	tracker: RemoteSessionTracker = defaultRemoteSessionTracker,
): Promise<RemoteOperationResult> => {
	if (tracker.isSessionRetired(input.peerId, input.sessionId)) {
		throw new RetiredRemoteSessionError(input.peerId, input.sessionId)
	}
	const result = await rpc.remote.get_remote_operation(input.sessionId, input.operationId)
	if (tracker.isSessionRetired(input.peerId, input.sessionId)) {
		throw new RetiredRemoteSessionError(input.peerId, input.sessionId)
	}
	return result
}

export const useRunRemoteAction = (
	peerId: string,
	sessionId: string,
	serverId: string,
	tracker: RemoteSessionTracker = defaultRemoteSessionTracker,
) => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationKey: remoteServerKeys.action(peerId, serverId),
		retry: false,
		mutationFn: (input: { operationId: string; action: RemoteMutationAction }) => {
			return runRemoteAction(
				{
					peerId,
					sessionId,
					serverId,
					operationId: input.operationId,
					action: input.action,
				},
				tracker,
			)
		},
		onSettled: (_data, error) => {
			if (error instanceof RetiredRemoteSessionError) {
				return
			}
			if (!tracker.isSessionRetired(peerId, sessionId)) {
				void queryClient.invalidateQueries({
					queryKey: remoteServerKeys.list(peerId, sessionId),
				})
			}
		},
	})
}

export const useGetRemoteOperation = (
	peerId: string,
	sessionId: string,
	tracker: RemoteSessionTracker = defaultRemoteSessionTracker,
) => {
	return useMutation({
		retry: false,
		mutationFn: (operationId: string) => {
			return getRemoteOperation(
				{
					peerId,
					sessionId,
					operationId,
				},
				tracker,
			)
		},
	})
}
