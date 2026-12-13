import { useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect } from "react"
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

const subscribeConnectionChanged = async (
	listener: (event: RemoteConnectionChangedEvent) => void,
): Promise<(() => void) | null> => {
	const eventsApi: unknown = Reflect.get(rpc, "events")
	if (typeof eventsApi !== "object" || eventsApi === null) {
		return null
	}
	const changedApi: unknown = Reflect.get(eventsApi, "on_remote_connection_changed")
	if (typeof changedApi !== "object" || changedApi === null) {
		return null
	}
	const onFn: unknown = Reflect.get(changedApi, "on")
	if (typeof onFn !== "function") {
		return null
	}
	return rpc.events.on_remote_connection_changed.on(listener)
}

export const useRemoteConnectionBridge = () => {
	const queryClient = useQueryClient()
	const peersQuery = useRemotePeers()

	const { applyConnectionChanged, pruneRemovedPeers } = useRemoteConnectionStore(
		useShallow((state) => {
			return {
				applyConnectionChanged: state.applyConnectionChanged,
				pruneRemovedPeers: state.pruneRemovedPeers,
			}
		}),
	)

	useEffect(() => {
		let cancelled = false
		let unlisten: (() => void) | null = null

		const handleEvent = (event: RemoteConnectionChangedEvent) => {
			if (defaultRemoteSessionTracker.isSessionRetired(event.peerId, event.sessionId)) {
				return
			}
			const current = useRemoteConnectionStore.getState().sessionsByPeer[event.peerId]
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
		}

		const register = async () => {
			try {
				const fn = await subscribeConnectionChanged(handleEvent)
				if (fn === null) {
					return
				}
				if (cancelled) {
					fn()
					return
				}
				unlisten = fn
			} catch {
				// Event subscription may be unavailable in non-Tauri environments.
			}
		}

		void register()

		return () => {
			cancelled = true
			if (unlisten !== null) {
				unlisten()
				unlisten = null
			}
		}
	}, [applyConnectionChanged, queryClient])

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
