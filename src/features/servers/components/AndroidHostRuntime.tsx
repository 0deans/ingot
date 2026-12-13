import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import { runningServersQueryOptions } from "@/features/servers/api/serversApi"
import { playitStatusQueryOptions } from "@/features/servers/api/serverTransferAndTunnelApi"
import { useRemoteSettings } from "@/features/settings/api/remoteApi"
import {
	createAndroidHostServiceCoordinator,
	type AndroidHostServiceCoordinator,
} from "@/shared/lib/androidHostService"
import { toast } from "@/shared/ui/sonner"

const AndroidHostRuntime = () => {
	const { t } = useTranslation()
	const discoveryActive = useRemoteSettings().data?.lanDiscoveryActive
	const servers = useQuery({ ...runningServersQueryOptions(), refetchOnWindowFocus: true })
	const tunnel = useQuery({
		...playitStatusQueryOptions(),
		refetchOnWindowFocus: true,
		refetchInterval: (query) => {
			if (query.state.data?.isRunning || query.state.status === "error") {
				return 5_000
			}
			return false
		},
	})

	const owner = useRef<AndroidHostServiceCoordinator | null>(null)
	const hasTunnel = tunnel.data?.isRunning
	const activeServers = servers.data
	const statusUnknown = servers.isError || tunnel.isError

	useEffect(() => {
		const coordinator = createAndroidHostServiceCoordinator()
		owner.current = coordinator
		return () => {
			owner.current = null
			coordinator.dispose()
		}
	}, [])

	useEffect(() => {
		const coordinator = owner.current
		if (!coordinator) {
			return
		}
		if (statusUnknown) {
			toast.error(t("servers.hostStatusUnavailable"), { id: "android-host-status" })
		}
		// A partial snapshot may establish demand but must never stop a live service.
		const incomplete = activeServers === undefined || hasTunnel === undefined || statusUnknown
		if (incomplete && !activeServers?.length && !hasTunnel) {
			if (
				discoveryActive !== undefined &&
				coordinator.setLanDiscoveryActive(discoveryActive).lanDiscoveryError
			) {
				toast.error(t("servers.hostDiscoveryFailed"), { id: "android-host-discovery" })
			}
			return
		}
		const serverIds = activeServers?.map((server) => {
			return server.serverId
		})
		const result = coordinator.reconcile({
			servers: serverIds,
			tunnels: hasTunnel ? ["playit"] : [],
			lanDiscoveryActive: discoveryActive,
		})
		if (!result.ok) {
			toast.error(t("servers.hostServiceFailed"), { id: "android-host-service" })
		}
		if (result.lanDiscoveryError) {
			toast.error(t("servers.hostDiscoveryFailed"), { id: "android-host-discovery" })
		}
	}, [activeServers, hasTunnel, discoveryActive, statusUnknown, t])

	return null
}

export default AndroidHostRuntime
