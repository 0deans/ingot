import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type {
	RemoteConnectResult,
	RemoteMutationAction,
	RemoteOperationResult,
	RemoteServerSummary,
	RemoteServersPage,
	RemoteStreamEvent,
	RemoteSubscribeResult,
	RemoteSubscriptionKind,
} from "@/bindings"
import {
	RemoteSessionTracker,
	RemoteSubscriptionOwner,
	RetiredRemoteSessionError,
	connectRemotePeer,
	createRemoteOperationId,
	defaultRemoteSessionTracker,
	disconnectRemotePeer,
	fetchRemoteServersList,
	isAuthorizedEmptyRemoteServers,
	remoteServerKeys,
	useGetRemoteOperation,
	useIsRemoteActionPending,
	useRemoteServersList,
	useRemoteSubscription,
	useRunRemoteAction,
} from "@/features/servers/api/remoteServersApi"
import { serverKeys } from "@/features/servers/api/serversApi"
import { remoteKeys } from "@/features/settings/api/remoteApi"
import { successfulRemoteOperation } from "./remote-operation.fixture"

interface Deferred<T> {
	promise: Promise<T>
	resolve: (value: T) => void
	reject: (reason?: unknown) => void
}

const createDeferred = <T,>(): Deferred<T> => {
	let resolveRef: ((value: T) => void) | undefined
	let rejectRef: ((reason?: unknown) => void) | undefined
	const promise = new Promise<T>((resolve, reject) => {
		resolveRef = resolve
		rejectRef = reject
	})
	return {
		promise,
		resolve: (value: T) => {
			resolveRef?.(value)
		},
		reject: (reason?: unknown) => {
			rejectRef?.(reason)
		},
	}
}

const { remoteRpc, activeStreamListeners, emitStreamEvent, resetStreamListeners } = vi.hoisted(
	() => {
		const listeners = new Set<(event: RemoteStreamEvent) => void>()
		return {
			activeStreamListeners: listeners,
			emitStreamEvent: (event: RemoteStreamEvent) => {
				for (const listener of Array.from(listeners)) {
					listener(event)
				}
			},
			resetStreamListeners: () => {
				listeners.clear()
			},
			remoteRpc: {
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
				on_remote_stream_event_on: vi.fn((listener: (event: RemoteStreamEvent) => void) => {
					listeners.add(listener)
					let removed = false
					return Promise.resolve(() => {
						if (removed) {
							return
						}
						removed = true
						listeners.delete(listener)
					})
				}),
			},
		}
	},
)

vi.mock("@/shared/api/rpc", () => {
	return {
		rpc: {
			remote: {
				connect_peer: remoteRpc.connect_peer,
				disconnect_peer: remoteRpc.disconnect_peer,
				list_remote_servers: remoteRpc.list_remote_servers,
				subscribe_remote: remoteRpc.subscribe_remote,
				unsubscribe_remote: remoteRpc.unsubscribe_remote,
				run_remote_action: remoteRpc.run_remote_action,
				get_remote_operation: remoteRpc.get_remote_operation,
			},
			events: {
				on_remote_stream_event: {
					on: remoteRpc.on_remote_stream_event_on,
				},
			},
		},
	}
})

const PEER_A = "aa".repeat(32)

const sampleSummary = (
	serverId: string,
	displayName: string,
	lifecycleState: RemoteServerSummary["lifecycleState"] = "stopped",
): RemoteServerSummary => {
	return {
		serverId,
		displayName,
		lifecycleState,
		effectiveGrant: "admin",
		supportedActions: ["list", "viewStatus", "subscribeMetrics", "subscribeLogs"],
	}
}

const createQueryWrapper = () => {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
		},
	})
	const Wrapper = ({ children }: { children: ReactNode }) => {
		return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	}
	return { queryClient, Wrapper }
}

beforeEach(() => {
	defaultRemoteSessionTracker.clear()
	resetStreamListeners()
	remoteRpc.connect_peer.mockReset()
	remoteRpc.disconnect_peer.mockReset().mockResolvedValue(null)
	remoteRpc.list_remote_servers.mockReset()
	remoteRpc.subscribe_remote.mockReset()
	remoteRpc.unsubscribe_remote.mockReset().mockResolvedValue(null)
	remoteRpc.run_remote_action.mockReset()
	remoteRpc.get_remote_operation.mockReset()
	remoteRpc.on_remote_stream_event_on.mockClear()
})

afterEach(() => {
	defaultRemoteSessionTracker.clear()
	resetStreamListeners()
})

describe("remoteServersApi", () => {
	it("scopes query keys strictly by remoteServers/peerId/sessionId/serverId without sharing local keys", () => {
		const listKey = remoteServerKeys.list(PEER_A, "session-1")
		const statusKey = remoteServerKeys.status(PEER_A, "session-1", "srv-1")
		const metricsKey = remoteServerKeys.metrics(PEER_A, "session-1", "srv-1")
		const logsKey = remoteServerKeys.logs(PEER_A, "session-1", "srv-1")

		expect(listKey).toEqual(["remoteServers", PEER_A, "session-1", "list"])
		expect(statusKey).toEqual(["remoteServers", PEER_A, "session-1", "srv-1", "status"])
		expect(metricsKey).toEqual(["remoteServers", PEER_A, "session-1", "srv-1", "metrics"])
		expect(logsKey).toEqual(["remoteServers", PEER_A, "session-1", "srv-1", "logs"])
		expect(listKey[0]).not.toBe(serverKeys.all[0])
		expect(listKey[0]).not.toBe(remoteKeys.all[0])
	})

	it("prevents a late response from a retired sessionId from populating query cache or affecting a new session", async () => {
		const { queryClient, Wrapper } = createQueryWrapper()
		const tracker = new RemoteSessionTracker()
		const session1Deferred = createDeferred<RemoteServersPage>()

		remoteRpc.connect_peer
			.mockResolvedValueOnce({
				sessionId: "session-1",
				peerId: PEER_A,
				state: "connected",
				pathKind: "direct",
				negotiatedCapabilities: ["catalog", "metrics", "statusStream"],
			})
			.mockResolvedValueOnce({
				sessionId: "session-2",
				peerId: PEER_A,
				state: "connected",
				pathKind: "direct",
				negotiatedCapabilities: ["catalog", "metrics", "statusStream"],
			})

		remoteRpc.list_remote_servers.mockImplementation((sessionId) => {
			if (sessionId === "session-1") {
				return session1Deferred.promise
			}
			return Promise.resolve({
				sessionId: "session-2",
				peerId: PEER_A,
				servers: [sampleSummary("srv-new", "New Session Server", "running")],
				nextCursor: null,
				grantRevision: "2",
				authorized: true,
			})
		})

		const firstConn = await connectRemotePeer(PEER_A, { tracker, queryClient })
		expect(firstConn.sessionId).toBe("session-1")

		const { result, rerender } = renderHook(
			({ sessionId }: { sessionId: string }) => {
				return useRemoteServersList(PEER_A, sessionId, { tracker })
			},
			{
				wrapper: Wrapper,
				initialProps: { sessionId: "session-1" },
			},
		)

		await waitFor(() => {
			expect(remoteRpc.list_remote_servers).toHaveBeenCalledWith("session-1", null, null)
		})

		// Retire session-1 by disconnecting and connecting a fresh session-2 while session-1 is still in flight.
		await disconnectRemotePeer("session-1", { peerId: PEER_A, tracker, queryClient })
		const secondConn = await connectRemotePeer(PEER_A, { tracker, queryClient })
		expect(secondConn.sessionId).toBe("session-2")

		rerender({ sessionId: "session-2" })

		await waitFor(() => {
			expect(result.current.isSuccess).toBe(true)
		})
		expect(result.current.data?.sessionId).toBe("session-2")
		expect(result.current.data?.servers.map((s) => s.serverId)).toEqual(["srv-new"])

		// Now resolve the late response from retired session-1.
		await act(async () => {
			session1Deferred.resolve({
				sessionId: "session-1",
				peerId: PEER_A,
				servers: [sampleSummary("srv-stale", "Stale Server", "stopped")],
				nextCursor: null,
				grantRevision: "1",
				authorized: true,
			})
			await Promise.resolve()
		})

		expect(queryClient.getQueryData(remoteServerKeys.list(PEER_A, "session-1"))).toBeUndefined()
		expect(result.current.data?.sessionId).toBe("session-2")
		expect(result.current.data?.servers.map((s) => s.serverId)).toEqual(["srv-new"])

		// Direct fetch on retired session-1 also rejects with RetiredRemoteSessionError even when RPC returns data.
		remoteRpc.list_remote_servers.mockResolvedValueOnce({
			sessionId: "session-1",
			peerId: PEER_A,
			servers: [sampleSummary("srv-stale", "Stale Server", "stopped")],
			nextCursor: null,
			grantRevision: "1",
			authorized: true,
		})
		await expect(fetchRemoteServersList(PEER_A, "session-1", { tracker })).rejects.toBeInstanceOf(
			RetiredRemoteSessionError,
		)
	})

	it("disposes listener immediately on unmount before subscribe_remote resolves and calls unsubscribe_remote once resolved", async () => {
		const subscribeDeferred = createDeferred<RemoteSubscribeResult>()
		remoteRpc.subscribe_remote.mockReturnValueOnce(subscribeDeferred.promise)

		const { Wrapper } = createQueryWrapper()
		const { unmount } = renderHook(
			() => {
				return useRemoteSubscription({
					peerId: PEER_A,
					sessionId: "session-1",
					serverId: "srv-alpha",
					kind: "status",
				})
			},
			{ wrapper: Wrapper },
		)

		await waitFor(() => {
			expect(remoteRpc.on_remote_stream_event_on).toHaveBeenCalledTimes(1)
			expect(remoteRpc.subscribe_remote).toHaveBeenCalledWith("session-1", "srv-alpha", "status")
		})
		expect(activeStreamListeners.size).toBe(1)

		// Unmount BEFORE subscribe_remote resolves.
		unmount()

		expect(activeStreamListeners.size).toBe(0)
		expect(remoteRpc.unsubscribe_remote).not.toHaveBeenCalled()

		// Resolve subscribe_remote after unmount -> host subscription must be cleaned up immediately.
		await act(async () => {
			subscribeDeferred.resolve({
				subscriptionId: "sub-race-1",
				sessionId: "session-1",
				serverId: "srv-alpha",
				kind: "status",
				baselineCursor: 0,
				baseline: {
					kind: "status",
					summary: sampleSummary("srv-alpha", "Alpha", "stopped"),
				},
			})
			await Promise.resolve()
		})

		await waitFor(() => {
			expect(remoteRpc.unsubscribe_remote).toHaveBeenCalledTimes(1)
			expect(remoteRpc.unsubscribe_remote).toHaveBeenCalledWith("session-1", "sub-race-1")
		})
		expect(activeStreamListeners.size).toBe(0)
	})

	it("reconciles early buffered events against baselineCursor, enforces buffer cap, and surfaces log gaps", async () => {
		const subscribeDeferred = createDeferred<RemoteSubscribeResult>()
		remoteRpc.subscribe_remote.mockReturnValueOnce(subscribeDeferred.promise)

		const snapshots: Array<ReturnType<RemoteSubscriptionOwner["getSnapshot"]>> = []
		const owner = new RemoteSubscriptionOwner({
			peerId: PEER_A,
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "logs",
			maxBufferedEvents: 3,
			onSnapshot: (snap) => {
				snapshots.push(snap)
			},
		})

		const startPromise = owner.start()

		await waitFor(() => {
			expect(remoteRpc.on_remote_stream_event_on).toHaveBeenCalledTimes(1)
			expect(remoteRpc.subscribe_remote).toHaveBeenCalledTimes(1)
		})

		// Emit events for another server (ignored) plus early events 1..5 while subscribe_remote is pending.
		emitStreamEvent({
			sessionId: "session-1",
			subscriptionId: "sub-other",
			serverId: "srv-other",
			kind: "logs",
			sequence: 1,
			payload: { type: "logLine", severity: "info", text: "wrong-server", truncated: false },
		})

		for (let seq = 1; seq <= 5; seq += 1) {
			emitStreamEvent({
				sessionId: "session-1",
				subscriptionId: "sub-logs-1",
				serverId: "srv-alpha",
				kind: "logs",
				sequence: seq,
				payload: {
					type: "logLine",
					severity: "info",
					text: `line-${seq}`,
					truncated: false,
				},
			})
		}

		// With maxBufferedEvents=3, buffer kept [3, 4, 5]. BaselineCursor=2 means seq<=2 discarded and 3..5 apply cleanly with no gap!
		subscribeDeferred.resolve({
			subscriptionId: "sub-logs-1",
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "logs",
			baselineCursor: 2,
			baseline: { kind: "logs" },
		})
		await startPromise

		const snapAfterBaseline = owner.getSnapshot()
		expect(snapAfterBaseline.status).toBe("active")
		expect(snapAfterBaseline.logs).toEqual([
			{ kind: "line", sequence: 3, severity: "info", text: "line-3", truncated: false },
			{ kind: "line", sequence: 4, severity: "info", text: "line-4", truncated: false },
			{ kind: "line", sequence: 5, severity: "info", text: "line-5", truncated: false },
		])

		// Explicit logGap event and sequence jump both surface log loss markers.
		emitStreamEvent({
			sessionId: "session-1",
			subscriptionId: "sub-logs-1",
			serverId: "srv-alpha",
			kind: "logs",
			sequence: 8,
			payload: { type: "logGap", droppedCount: 12 },
		})

		const snapAfterGap = owner.getSnapshot()
		expect(snapAfterGap.logs).toEqual([
			{ kind: "line", sequence: 3, severity: "info", text: "line-3", truncated: false },
			{ kind: "line", sequence: 4, severity: "info", text: "line-4", truncated: false },
			{ kind: "line", sequence: 5, severity: "info", text: "line-5", truncated: false },
			{ kind: "gap", sequence: 6, droppedCount: 2 },
			{ kind: "gap", sequence: 8, droppedCount: 12 },
		])
		expect(snapshots.length).toBeGreaterThan(0)

		owner.dispose()
		expect(activeStreamListeners.size).toBe(0)
	})

	it("marks overflowed early log buffer with a gap marker and reconciles status gaps via resubscribe", async () => {
		// 1. Bounded early buffer overflow for logs when baselineCursor=0
		const logsDeferred = createDeferred<RemoteSubscribeResult>()
		remoteRpc.subscribe_remote.mockReturnValueOnce(logsDeferred.promise)

		const logOwner = new RemoteSubscriptionOwner({
			peerId: PEER_A,
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "logs",
			maxBufferedEvents: 2,
		})
		const logStart = logOwner.start()
		await waitFor(() => {
			expect(remoteRpc.subscribe_remote).toHaveBeenCalledTimes(1)
		})

		for (let seq = 1; seq <= 4; seq += 1) {
			emitStreamEvent({
				sessionId: "session-1",
				subscriptionId: "sub-log-cap",
				serverId: "srv-alpha",
				kind: "logs",
				sequence: seq,
				payload: { type: "logLine", severity: "info", text: `msg-${seq}`, truncated: false },
			})
		}
		logsDeferred.resolve({
			subscriptionId: "sub-log-cap",
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "logs",
			baselineCursor: 0,
			baseline: { kind: "logs" },
		})
		await logStart
		expect(logOwner.getSnapshot().logs).toEqual([
			{ kind: "gap", sequence: 1, droppedCount: 2 },
			{ kind: "line", sequence: 3, severity: "info", text: "msg-3", truncated: false },
			{ kind: "line", sequence: 4, severity: "info", text: "msg-4", truncated: false },
		])
		logOwner.dispose()

		// 2. Status gap triggers fresh baseline reconciliation
		remoteRpc.subscribe_remote
			.mockResolvedValueOnce({
				subscriptionId: "sub-status-1",
				sessionId: "session-1",
				serverId: "srv-alpha",
				kind: "status",
				baselineCursor: 0,
				baseline: {
					kind: "status",
					summary: sampleSummary("srv-alpha", "Alpha", "stopped"),
				},
			})
			.mockResolvedValueOnce({
				subscriptionId: "sub-status-2",
				sessionId: "session-1",
				serverId: "srv-alpha",
				kind: "status",
				baselineCursor: 0,
				baseline: {
					kind: "status",
					summary: sampleSummary("srv-alpha", "Alpha", "running"),
				},
			})

		const statusOwner = new RemoteSubscriptionOwner({
			peerId: PEER_A,
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "status",
		})
		await statusOwner.start()
		expect(statusOwner.getSnapshot().lifecycleState).toBe("stopped")

		// Sequence jump 0 -> 2 triggers gap reconciliation
		emitStreamEvent({
			sessionId: "session-1",
			subscriptionId: "sub-status-1",
			serverId: "srv-alpha",
			kind: "status",
			sequence: 2,
			payload: { type: "statusChanged", lifecycleState: "starting", coalesced: false },
		})

		await waitFor(() => {
			expect(statusOwner.getSnapshot().subscriptionId).toBe("sub-status-2")
		})
		expect(statusOwner.getSnapshot().status).toBe("active")
		expect(statusOwner.getSnapshot().lifecycleState).toBe("running")
		expect(remoteRpc.unsubscribe_remote).toHaveBeenCalledWith("session-1", "sub-status-1")

		statusOwner.dispose()
		expect(activeStreamListeners.size).toBe(0)
	})

	it("disposes listener on setup failure and keeps repeated dispose idempotent", async () => {
		const deniedError = { kind: "unauthorized", message: "Logs require Admin" }
		remoteRpc.subscribe_remote.mockRejectedValueOnce(deniedError)

		const owner = new RemoteSubscriptionOwner({
			peerId: PEER_A,
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "logs",
		})
		await owner.start()

		expect(owner.getSnapshot().status).toBe("error")
		expect(owner.getSnapshot().setupError).toEqual(deniedError)
		expect(activeStreamListeners.size).toBe(0)
		expect(remoteRpc.unsubscribe_remote).not.toHaveBeenCalled()

		// Repeated dispose after setup failure is harmless.
		owner.dispose()
		owner.dispose()
		expect(remoteRpc.unsubscribe_remote).not.toHaveBeenCalled()

		// Active subscription: repeated dispose calls unsubscribe_remote only once.
		remoteRpc.subscribe_remote.mockResolvedValueOnce({
			subscriptionId: "sub-dup-1",
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "metrics",
			baselineCursor: 0,
			baseline: {
				kind: "metrics",
				summary: sampleSummary("srv-alpha", "Alpha", "running"),
				metrics: {
					sampleTimeUnixMs: 1000,
					cpuPercent: 12.5,
					memoryMb: 512,
					tps: 20,
					onlinePlayers: 0,
				},
			},
		})
		const activeOwner = new RemoteSubscriptionOwner({
			peerId: PEER_A,
			sessionId: "session-1",
			serverId: "srv-alpha",
			kind: "metrics",
		})
		await activeOwner.start()
		expect(activeStreamListeners.size).toBe(1)

		activeOwner.dispose()
		activeOwner.dispose()
		activeOwner.dispose()

		expect(activeStreamListeners.size).toBe(0)
		expect(remoteRpc.unsubscribe_remote).toHaveBeenCalledTimes(1)
		expect(remoteRpc.unsubscribe_remote).toHaveBeenCalledWith("session-1", "sub-dup-1")
	})

	it("distinguishes authorized empty server list from offline/error state and surfaces invalid session errors", async () => {
		const { Wrapper } = createQueryWrapper()
		const tracker = new RemoteSessionTracker()

		// 1. Authorized empty server list
		remoteRpc.list_remote_servers.mockResolvedValueOnce({
			sessionId: "session-1",
			peerId: PEER_A,
			servers: [],
			nextCursor: null,
			grantRevision: "4",
			authorized: true,
		})

		const { result: emptyResult } = renderHook(
			() => {
				return useRemoteServersList(PEER_A, "session-1", { tracker })
			},
			{ wrapper: Wrapper },
		)
		await waitFor(() => {
			expect(emptyResult.current.isSuccess).toBe(true)
		})
		expect(emptyResult.current.isError).toBe(false)
		expect(isAuthorizedEmptyRemoteServers(emptyResult.current.data)).toBe(true)
		expect(emptyResult.current.data?.servers).toEqual([])

		// 2. Offline / host unavailable error (must NOT look like authorized empty list)
		const offlineError = { kind: "providerUnavailable", message: "Host is offline" }
		remoteRpc.list_remote_servers.mockRejectedValueOnce(offlineError)

		const { result: offlineResult } = renderHook(
			() => {
				return useRemoteServersList(PEER_A, "session-2", { tracker })
			},
			{ wrapper: Wrapper },
		)
		await waitFor(() => {
			expect(offlineResult.current.isError).toBe(true)
		})
		expect(offlineResult.current.data).toBeUndefined()
		expect(offlineResult.current.error).toEqual(offlineError)
		expect(isAuthorizedEmptyRemoteServers(offlineResult.current.data)).toBe(false)

		// 3. Invalid session ID error
		const invalidSessionError = { kind: "invalidInput", message: "invalid remote session ID" }
		remoteRpc.list_remote_servers.mockRejectedValueOnce(invalidSessionError)

		const { result: invalidResult } = renderHook(
			() => {
				return useRemoteServersList(PEER_A, "bad-session-id", { tracker })
			},
			{ wrapper: Wrapper },
		)
		await waitFor(() => {
			expect(invalidResult.current.isError).toBe(true)
		})
		expect(invalidResult.current.error).toEqual(invalidSessionError)
	})

	it("disables automatic retries for run/get mutations, isolates pending state by (peerId, serverId), and enforces retired sessions", async () => {
		const { queryClient, Wrapper } = createQueryWrapper()
		const PEER_B = "bb".repeat(32)
		defaultRemoteSessionTracker.activateSession(PEER_A, "sess-a")
		defaultRemoteSessionTracker.activateSession(PEER_B, "sess-b")

		const localSnapshot = { id: "srv-1", name: "Local" }
		queryClient.setQueryData(serverKeys.list(), [localSnapshot])

		const opA = createRemoteOperationId()
		const opA2 = createRemoteOperationId()
		expect(opA).toMatch(/^\d{13}-[a-f0-9-]+$/)
		expect(opA).not.toBe(opA2)

		const deferred = createDeferred<RemoteOperationResult>()
		remoteRpc.run_remote_action.mockReturnValueOnce(deferred.promise)

		const { result: runHookA } = renderHook(
			() => {
				return {
					mutation: useRunRemoteAction(PEER_A, "sess-a", "srv-1"),
					pendingAlphaSrv1: useIsRemoteActionPending(PEER_A, "srv-1"),
					pendingBetaSrv1: useIsRemoteActionPending(PEER_B, "srv-1"),
					pendingAlphaSrv2: useIsRemoteActionPending(PEER_A, "srv-2"),
				}
			},
			{ wrapper: Wrapper },
		)

		act(() => {
			runHookA.current.mutation.mutate({ operationId: opA, action: { kind: "start" } })
		})

		await waitFor(() => {
			expect(runHookA.current.pendingAlphaSrv1).toBe(true)
		})
		expect(runHookA.current.pendingBetaSrv1).toBe(false)
		expect(runHookA.current.pendingAlphaSrv2).toBe(false)
		expect(queryClient.getQueryData(serverKeys.list())).toEqual([localSnapshot])

		// Reject with transient providerUnavailable -> retry MUST remain false (called only once).
		await act(async () => {
			deferred.reject({ kind: "providerUnavailable", message: "Lost reply" })
		})
		await waitFor(() => {
			expect(runHookA.current.mutation.isError).toBe(true)
		})
		expect(remoteRpc.run_remote_action).toHaveBeenCalledTimes(1)

		// Manual get_remote_operation queries preserved operationId without auto-retrying run_remote_action.
		const uncertainResult: RemoteOperationResult = successfulRemoteOperation({
			sessionId: "sess-a",
			peerId: PEER_A,
			operationId: opA,
			serverId: "srv-1",
			actionCategory: "start",
		})
		remoteRpc.get_remote_operation.mockResolvedValueOnce(uncertainResult)
		const { result: getHook } = renderHook(
			() => {
				return useGetRemoteOperation(PEER_A, "sess-a")
			},
			{ wrapper: Wrapper },
		)
		let queried: RemoteOperationResult | undefined
		await act(async () => {
			queried = await getHook.current.mutateAsync(opA)
		})
		expect(queried).toEqual(uncertainResult)
		expect(remoteRpc.get_remote_operation).toHaveBeenCalledTimes(1)
		expect(remoteRpc.run_remote_action).toHaveBeenCalledTimes(1)

		// Retiring sess-a prevents run/get from issuing RPC calls.
		defaultRemoteSessionTracker.retireSession("sess-a", PEER_A)
		await expect(
			runHookA.current.mutation.mutateAsync({ operationId: opA2, action: { kind: "stop" } }),
		).rejects.toBeInstanceOf(RetiredRemoteSessionError)
		await expect(getHook.current.mutateAsync(opA)).rejects.toBeInstanceOf(RetiredRemoteSessionError)
		expect(remoteRpc.run_remote_action).toHaveBeenCalledTimes(1)
		expect(remoteRpc.get_remote_operation).toHaveBeenCalledTimes(1)
	})
})
