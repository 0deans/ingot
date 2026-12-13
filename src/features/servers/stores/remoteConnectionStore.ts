import { create } from "zustand"
import type {
	RemoteConnectionChangedEvent,
	RemoteConnectionState,
	RemoteControlCapability,
	RemotePathKind,
} from "@/bindings"

export interface RemotePeerSessionRecord {
	sessionId: string | null
	state: RemoteConnectionState
	pathKind: RemotePathKind
	negotiatedCapabilities: readonly RemoteControlCapability[]
	error: unknown
	reason: string | null
}

export const DEFAULT_REMOTE_PEER_SESSION: RemotePeerSessionRecord = {
	sessionId: null,
	state: "disconnected",
	pathKind: "resolving",
	negotiatedCapabilities: [],
	error: null,
	reason: null,
}

export interface RemoteConnectionStoreState {
	sessionsByPeer: Record<string, RemotePeerSessionRecord>
	expandedByPeer: Record<string, boolean>
	setPeerConnecting: (peerId: string) => void
	setPeerConnected: (input: {
		peerId: string
		sessionId: string
		state: RemoteConnectionState
		pathKind: RemotePathKind
		negotiatedCapabilities: readonly RemoteControlCapability[]
	}) => void
	setPeerDisconnected: (peerId: string, reason?: string | null) => void
	setPeerConnectError: (peerId: string, error: unknown) => void
	applyConnectionChanged: (event: RemoteConnectionChangedEvent) => void
	pruneRemovedPeers: (activePeerIds: ReadonlySet<string>) => void
	setPeerExpanded: (peerId: string, expanded: boolean) => void
	togglePeerExpanded: (peerId: string) => void
	reset: () => void
}

export const selectRemotePeerSession = (
	state: RemoteConnectionStoreState,
	peerId: string,
): RemotePeerSessionRecord => {
	const found = state.sessionsByPeer[peerId]
	return found ?? DEFAULT_REMOTE_PEER_SESSION
}

export const selectRemotePeerExpanded = (
	state: RemoteConnectionStoreState,
	peerId: string,
): boolean => {
	const found = state.expandedByPeer[peerId]
	return found ?? true
}

export const useRemoteConnectionStore = create<RemoteConnectionStoreState>((set) => {
	return {
		sessionsByPeer: {},
		expandedByPeer: {},

		setPeerConnecting: (peerId) => {
			set((state) => {
				return {
					sessionsByPeer: {
						...state.sessionsByPeer,
						[peerId]: {
							sessionId: null,
							state: "connecting",
							pathKind: "resolving",
							negotiatedCapabilities: [],
							error: null,
							reason: null,
						},
					},
				}
			})
		},

		setPeerConnected: (input) => {
			set((state) => {
				return {
					sessionsByPeer: {
						...state.sessionsByPeer,
						[input.peerId]: {
							sessionId: input.sessionId,
							state: input.state,
							pathKind: input.pathKind,
							negotiatedCapabilities: input.negotiatedCapabilities,
							error: null,
							reason: null,
						},
					},
				}
			})
		},

		setPeerDisconnected: (peerId, reason = null) => {
			set((state) => {
				return {
					sessionsByPeer: {
						...state.sessionsByPeer,
						[peerId]: {
							sessionId: null,
							state: "disconnected",
							pathKind: "resolving",
							negotiatedCapabilities: [],
							error: null,
							reason,
						},
					},
				}
			})
		},

		setPeerConnectError: (peerId, error) => {
			set((state) => {
				return {
					sessionsByPeer: {
						...state.sessionsByPeer,
						[peerId]: {
							sessionId: null,
							state: "disconnected",
							pathKind: "resolving",
							negotiatedCapabilities: [],
							error,
							reason: null,
						},
					},
				}
			})
		},

		applyConnectionChanged: (event) => {
			set((state) => {
				const current = state.sessionsByPeer[event.peerId]
				if (!current || current.sessionId !== event.sessionId) {
					return state
				}

				if (event.state === "disconnected") {
					return {
						sessionsByPeer: {
							...state.sessionsByPeer,
							[event.peerId]: {
								sessionId: null,
								state: "disconnected",
								pathKind: "resolving",
								negotiatedCapabilities: [],
								error: null,
								reason: event.reason,
							},
						},
					}
				}

				return {
					sessionsByPeer: {
						...state.sessionsByPeer,
						[event.peerId]: {
							...current,
							state: event.state,
							pathKind: event.pathKind,
							reason: event.reason,
						},
					},
				}
			})
		},

		pruneRemovedPeers: (activePeerIds) => {
			set((state) => {
				let changed = false
				const nextSessions: Record<string, RemotePeerSessionRecord> = {}
				for (const [peerId, record] of Object.entries(state.sessionsByPeer)) {
					if (activePeerIds.has(peerId)) {
						nextSessions[peerId] = record
					} else {
						changed = true
					}
				}

				const nextExpanded: Record<string, boolean> = {}
				for (const [peerId, expanded] of Object.entries(state.expandedByPeer)) {
					if (activePeerIds.has(peerId)) {
						nextExpanded[peerId] = expanded
					} else {
						changed = true
					}
				}

				if (!changed) {
					return state
				}
				return {
					sessionsByPeer: nextSessions,
					expandedByPeer: nextExpanded,
				}
			})
		},

		setPeerExpanded: (peerId, expanded) => {
			set((state) => {
				return {
					expandedByPeer: {
						...state.expandedByPeer,
						[peerId]: expanded,
					},
				}
			})
		},

		togglePeerExpanded: (peerId) => {
			set((state) => {
				const current = state.expandedByPeer[peerId] ?? true
				return {
					expandedByPeer: {
						...state.expandedByPeer,
						[peerId]: !current,
					},
				}
			})
		},

		reset: () => {
			set({
				sessionsByPeer: {},
				expandedByPeer: {},
			})
		},
	}
})
