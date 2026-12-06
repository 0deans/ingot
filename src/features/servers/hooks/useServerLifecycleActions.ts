import { type MutationFilters, useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { serverKeys, useStartServer, useStopServer } from "@/features/servers/api/serversApi"
import { appKeys } from "@/features/shell/api/appApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { toast } from "@/shared/ui/sonner"

export const serverLifecycleFilter = (serverId: string): MutationFilters => {
	return {
		mutationKey: serverKeys.lifecycle(),
		predicate: (mutation) => {
			return mutation.state.variables === serverId
		},
	}
}

export const useServerLifecycleActions = () => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const { mutateAsync: start } = useStartServer()
	const { mutateAsync: stop } = useStopServer()

	return useCallback(
		async (serverId: string, action: "start" | "stop") => {
			if (queryClient.isMutating(serverLifecycleFilter(serverId)) > 0) {
				return
			}
			try {
				if (action === "start") {
					await start(serverId)
				} else {
					await stop(serverId)
				}
			} catch (error: unknown) {
				toast.error(getApiErrorMessage(error, t("servers.lifecycleFailed")))
			} finally {
				await Promise.all([
					queryClient.invalidateQueries({ queryKey: appKeys.quitBlockers() }),
					queryClient.invalidateQueries({ queryKey: appKeys.leftoverServers() }),
				])
			}
		},
		[queryClient, start, stop, t],
	)
}
