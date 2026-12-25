import { useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useEffectEvent } from "react"
import { useShallow } from "zustand/react/shallow"
import type { RemoteConnectionChangedEvent } from "@/bindings"
import {
	defaultRemoteSessionTracker,
	RetiredRemoteSessionError,
	remoteServerKeys,
	useConnectRemotePeer,
	useDisconnectRemotePeer,
} from "@/features/servers/api/remoteServersApi"
import { useRemoteConnectionStore } from "@/features/servers/stores/remoteConnectionStore"
import { useRemotePeers } from "@/features/settings/api/remoteApi"
import { rpc } from "@/shared/api/rpc"

const reconnectDelaysMs = [2_000, 5_000, 10_000, 20_000, 30_000]

const isNetworkDisconnect = (reason: string | null) => {
	return reason === "Connection timed out" || reason === "Connection reset by peer"
}

const isUnavailable = (error: unknown) => {
	return (
		typeof error === "object" &&
		error !== null &&
		"kind" in error &&
		error.kind === "providerUnavailable"
	)
}

export const useRemoteConnectionBridge = () => {
	const queryClient = useQueryClient()
	const { connectPeer } = useRemotePeerActions()
	const reconnect = useEffectEvent(connectPeer)
	const applyConnectionChanged = useRemoteConnectionStore((state) => {
		return state.applyConnectionChanged
	})

	useEffect(() => {
		let cancelled = false
		let unlisten: (() => void) | null = null
		const retries = new Map<string, ReturnType<typeof setTimeout>>()

		const scheduleRetry = (peerId: string, attempt: number) => {
			const delay = reconnectDelaysMs[attempt]
			const expected = useRemoteConnectionStore.getState().sessionsByPeer[peerId]
			if (cancelled || delay === undefined || expected?.state !== "disconnected") {
				return
			}
			clearTimeout(retries.get(peerId))
			const timer = setTimeout(async () => {
				retries.delete(peerId)
				// Manual actions and peer removal replace the record, invalidating this retry.
				if (useRemoteConnectionStore.getState().sessionsByPeer[peerId] !== expected) {
					return
				}
				await reconnect(peerId)
				const latest = useRemoteConnectionStore.getState().sessionsByPeer[peerId]
				if (latest && (isUnavailable(latest.error) || isNetworkDisconnect(latest.reason))) {
					scheduleRetry(peerId, attempt + 1)
				}
			}, delay)
			retries.set(peerId, timer)
		}

		const handleEvent = (event: RemoteConnectionChangedEvent) => {
			if (
				cancelled ||
				defaultRemoteSessionTracker.isSessionRetired(event.peerId, event.sessionId)
			) {
				return
			}
			const current = useRemoteConnectionStore.getState().sessionsByPeer[event.peerId]
			if (current?.state === "connecting" && event.state === "disconnected") {
				// TauRPC may deliver the close before the connect response identifies the session.
				defaultRemoteSessionTracker.recordEarlyDisconnect(event.sessionId, event.reason)
				return
			}
			if (!current || current.sessionId !== event.sessionId) {
				return
			}

			if (event.state === "disconnected") {
				defaultRemoteSessionTracker.retireSession(event.sessionId, event.peerId)
				void queryClient.cancelQueries({
					queryKey: remoteServerKeys.session(event.peerId, event.sessionId),
				})
				queryClient.removeQueries({
					queryKey: remoteServerKeys.session(event.peerId, event.sessionId),
				})
			}

			applyConnectionChanged(event)
			if (event.state === "disconnected" && isNetworkDisconnect(event.reason)) {
				scheduleRetry(event.peerId, 0)
			}
		}

		const register = async () => {
			try {
				const fn = await rpc.events.on_remote_connection_changed.on(handleEvent)
				if (cancelled) {
					fn()
					return
				}
				unlisten = fn
			} catch {
				console.error("[Remote] Failed to subscribe to connection changes")
			}
		}

		void register()

		return () => {
			cancelled = true
			for (const timer of retries.values()) {
				clearTimeout(timer)
			}
			if (unlisten !== null) {
				unlisten()
				unlisten = null
			}
		}
	}, [applyConnectionChanged, queryClient])
}

export const useRemotePeerPruning = () => {
	const queryClient = useQueryClient()
	const peersQuery = useRemotePeers()
	const pruneRemovedPeers = useRemoteConnectionStore((state) => {
		return state.pruneRemovedPeers
	})

	useEffect(() => {
		if (!peersQuery.isSuccess) {
			return
		}

		const activePeerIds = new Set(
			peersQuery.data.peers.map((peer) => {
				return peer.peerId
			}),
		)
		const sessions = useRemoteConnectionStore.getState().sessionsByPeer
		for (const [peerId, record] of Object.entries(sessions)) {
			if (activePeerIds.has(peerId)) {
				continue
			}
			if (record.sessionId !== null) {
				defaultRemoteSessionTracker.retireSession(record.sessionId, peerId)
				void queryClient.cancelQueries({
					queryKey: remoteServerKeys.session(peerId, record.sessionId),
				})
				queryClient.removeQueries({
					queryKey: remoteServerKeys.session(peerId, record.sessionId),
				})
			} else if (record.state === "connecting") {
				defaultRemoteSessionTracker.cancelConnect(peerId)
			}
		}

		pruneRemovedPeers(activePeerIds)
	}, [peersQuery.isSuccess, peersQuery.data, pruneRemovedPeers, queryClient])
}

export const useRemotePeerActions = () => {
	const connectMutation = useConnectRemotePeer()
	const disconnectMutation = useDisconnectRemotePeer()

	const {
		setPeerConnecting,
		setPeerConnected,
		setPeerDisconnected,
		setPeerConnectError,
		setPeerExpanded,
		togglePeerExpanded,
	} = useRemoteConnectionStore(
		useShallow((state) => {
			return {
				setPeerConnecting: state.setPeerConnecting,
				setPeerConnected: state.setPeerConnected,
				setPeerDisconnected: state.setPeerDisconnected,
				setPeerConnectError: state.setPeerConnectError,
				setPeerExpanded: state.setPeerExpanded,
				togglePeerExpanded: state.togglePeerExpanded,
			}
		}),
	)

	const connectPeer = useCallback(
		async (peerId: string): Promise<void> => {
			setPeerExpanded(peerId, true)
			setPeerConnecting(peerId)
			try {
				const result = await connectMutation.mutateAsync(peerId)
				const currentRecord = useRemoteConnectionStore.getState().sessionsByPeer[peerId]
				const reason = defaultRemoteSessionTracker.getRetiredReason(result.sessionId)
				if (
					reason !== undefined &&
					defaultRemoteSessionTracker.getActiveSession(peerId) === result.sessionId
				) {
					defaultRemoteSessionTracker.retireSession(result.sessionId, peerId)
					if (currentRecord?.state === "connecting") {
						setPeerDisconnected(peerId, reason)
					}
					return
				}
				if (
					defaultRemoteSessionTracker.isSessionRetired(result.peerId, result.sessionId) ||
					currentRecord?.state !== "connecting"
				) {
					try {
						await disconnectMutation.mutateAsync({ sessionId: result.sessionId, peerId })
					} catch {
						// Best-effort teardown of session that completed after peer removal/disconnect.
					}
					return
				}
				setPeerConnected(result)
			} catch (error: unknown) {
				if (error instanceof RetiredRemoteSessionError) {
					return
				}
				const currentRecord = useRemoteConnectionStore.getState().sessionsByPeer[peerId]
				if (currentRecord?.state !== "connecting") {
					return
				}
				setPeerConnectError(peerId, error)
			}
		},
		[
			connectMutation,
			disconnectMutation,
			setPeerConnectError,
			setPeerConnected,
			setPeerConnecting,
			setPeerDisconnected,
			setPeerExpanded,
		],
	)

	const disconnectPeer = useCallback(
		async (peerId: string, sessionId: string): Promise<void> => {
			setPeerDisconnected(peerId)
			try {
				await disconnectMutation.mutateAsync({ sessionId, peerId })
			} catch {
				// Local session is already retired and UI updated; host teardown errors are non-fatal.
			}
		},
		[disconnectMutation, setPeerDisconnected],
	)

	return {
		connectPeer,
		disconnectPeer,
		setPeerExpanded,
		togglePeerExpanded,
	}
}
