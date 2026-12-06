import { useMemo } from "react"
import { useRunningServers } from "@/features/servers/api/serversApi"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { useLeftoverServers, useQuitBlockers } from "@/features/shell/api/appApi"

export const useServerRuntime = () => {
	const running = useRunningServers()
	const blockers = useQuitBlockers()
	const leftovers = useLeftoverServers()

	const ready = running.isSuccess && blockers.isSuccess && leftovers.isSuccess
	const error = running.error ?? blockers.error ?? leftovers.error
	const isFetching = running.isFetching || blockers.isFetching || leftovers.isFetching

	const runtimeById = useMemo(() => {
		const runtime = new Map<string, ServerRuntimeStatus>()
		for (const blocker of blockers.data?.servers ?? []) {
			runtime.set(blocker.serverId, blocker.sleeping ? "sleeping" : "busy")
		}
		for (const leftover of leftovers.data ?? []) {
			runtime.set(leftover.serverId, "leftover")
		}
		for (const summary of running.data ?? []) {
			runtime.set(summary.serverId, summary.status)
		}
		return runtime
	}, [blockers.data, leftovers.data, running.data])

	const getStatus = (serverId: string): ServerRuntimeStatus => {
		const status = runtimeById.get(serverId)
		if (running.isSuccess && status === "running") {
			return status
		}
		if (!ready) {
			return "unknown"
		}
		return status ?? "stopped"
	}

	const refresh = async () => {
		await Promise.all([running.refetch(), blockers.refetch(), leftovers.refetch()])
	}

	return { getStatus, isFetching, error, refresh }
}
