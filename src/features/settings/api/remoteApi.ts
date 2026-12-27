import {
	queryOptions,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query"
import type {
	RemoteAuditPage,
	RemoteConnectivityMode,
	RemoteGrantLevel,
	RemoteReconciliationResolution,
	RemoteTrustSummary,
} from "@/bindings"
import { rpc } from "@/shared/api/rpc"

export const DEFAULT_LOCAL_AUDIT_PAGE_LIMIT = 50
const getInitialAuditCursor = (): string | null => {
	return null
}

export const remoteKeys = {
	all: ["remote"] as const,
	settings: () => {
		return [...remoteKeys.all, "settings"] as const
	},
	peers: () => {
		return [...remoteKeys.all, "peers"] as const
	},
	pairing: () => {
		return [...remoteKeys.all, "pairing"] as const
	},
	unresolvedOperations: () => {
		return [...remoteKeys.all, "unresolvedOperations"] as const
	},
	audit: (limit: number = DEFAULT_LOCAL_AUDIT_PAGE_LIMIT) => {
		return [...remoteKeys.all, "audit", limit] as const
	},
}

export const remoteSettingsQueryOptions = () => {
	return queryOptions({
		queryKey: remoteKeys.settings(),
		queryFn: () => {
			return rpc.remote.get_remote_settings()
		},
		refetchOnWindowFocus: true,
	})
}

export const remotePeersQueryOptions = () => {
	return queryOptions({
		queryKey: remoteKeys.peers(),
		queryFn: () => {
			return rpc.remote.list_peers()
		},
		refetchOnWindowFocus: true,
	})
}

export const remoteUnresolvedOperationsQueryOptions = () => {
	return queryOptions({
		queryKey: remoteKeys.unresolvedOperations(),
		queryFn: () => {
			return rpc.remote.list_unresolved_operations()
		},
		refetchOnWindowFocus: true,
	})
}

export const useRemoteSettings = () => {
	return useQuery(remoteSettingsQueryOptions())
}

export const useRemotePeers = () => {
	return useQuery(remotePeersQueryOptions())
}

export const useUnresolvedOperations = () => {
	return useQuery(remoteUnresolvedOperationsQueryOptions())
}

export const useSetHostEnabled = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (enabled: boolean) => {
			return rpc.remote.set_host_enabled(enabled)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(remoteKeys.settings(), updated)
		},
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useSetRemoteConnectivity = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (mode: RemoteConnectivityMode) => {
			return rpc.remote.set_connectivity(mode)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(remoteKeys.settings(), updated)
		},
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useSetCustomRelay = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (url: string) => {
			return rpc.remote.set_custom_relay(url)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(remoteKeys.settings(), updated)
		},
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useClearCustomRelay = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: () => {
			return rpc.remote.clear_custom_relay()
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(remoteKeys.settings(), updated)
		},
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useSetRemoteGrant = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { peerId: string; serverId: string; level: RemoteGrantLevel }) => {
			return rpc.remote.set_grant(input.peerId, input.serverId, input.level)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(remoteKeys.peers(), updated)
		},
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const fetchLocalRemoteAuditPage = (
	cursor: string | null,
	limit: number | null = DEFAULT_LOCAL_AUDIT_PAGE_LIMIT,
): Promise<RemoteAuditPage> => {
	return rpc.remote.list_local_audit(cursor, limit)
}

export const useLocalRemoteAudit = (limit: number = DEFAULT_LOCAL_AUDIT_PAGE_LIMIT) => {
	return useInfiniteQuery({
		queryKey: remoteKeys.audit(limit),
		initialPageParam: getInitialAuditCursor(),
		queryFn: ({ pageParam }) => {
			return fetchLocalRemoteAuditPage(pageParam, limit)
		},
		getNextPageParam: (lastPage) => {
			return lastPage.nextCursor ?? undefined
		},
		refetchOnWindowFocus: true,
	})
}

export const useRevokeRemotePeer = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (peerId: string) => {
			return rpc.remote.revoke_peer(peerId)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(remoteKeys.peers(), updated)
		},
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useReconcileUnresolvedOperation = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: {
			peerId: string
			operationId: string
			resolution: RemoteReconciliationResolution
		}) => {
			return rpc.remote.reconcile_unresolved_operation(
				input.peerId,
				input.operationId,
				input.resolution,
			)
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.unresolvedOperations() })
			void queryClient.invalidateQueries({ queryKey: [...remoteKeys.all, "audit"] })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useCompletePendingPairing = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (attemptId: string) => {
			return rpc.remote.complete_pending_pairing(attemptId)
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.pairing() })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useSetPeerAddresses = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { peerId: string; addresses: string[] }) => {
			return rpc.remote.set_peer_addresses(input.peerId, input.addresses)
		},
		onSuccess: (updatedPeer) => {
			queryClient.setQueryData<RemoteTrustSummary>(remoteKeys.peers(), (previous) => {
				if (!previous) {
					return previous
				}
				const nextPeers = previous.peers.map((peer) => {
					if (peer.peerId !== updatedPeer.peerId) {
						return peer
					}
					return updatedPeer
				})
				return {
					...previous,
					peers: nextPeers,
				}
			})
			void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		},
	})
}

export const useSetPeerDisplayName = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { peerId: string; displayName: string | null }) => {
			return rpc.remote.set_peer_display_name(input.peerId, input.displayName)
		},
		onSuccess: (updatedPeer) => {
			queryClient.setQueryData<RemoteTrustSummary>(remoteKeys.peers(), (previous) => {
				if (!previous) {
					return previous
				}
				const nextPeers = previous.peers.map((peer) => {
					if (peer.peerId !== updatedPeer.peerId) {
						return peer
					}
					return updatedPeer
				})
				return {
					...previous,
					peers: nextPeers,
				}
			})
			void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
		},
	})
}

import { i18n } from "@/shared/i18n/i18n"

export const getRemotePeerDisplayName = (peer: {
	displayName: string | null
	peerId: string
}): string => {
	const customName = peer.displayName?.trim() ?? ""
	if (customName.length > 0) {
		return customName
	}
	return i18n.t("settings.remote.defaultDeviceName", {
		id: peer.peerId.slice(0, 6).toUpperCase(),
	})
}
