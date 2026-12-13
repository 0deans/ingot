import { useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import type { InstanceConfig } from "@/bindings"
import { instanceKeys } from "@/features/play/api/instancesApi"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { serverKeys } from "@/features/servers/api/serversApi"
import { remoteKeys } from "@/features/settings/api/remoteApi"
import { settingsKeys } from "@/features/settings/api/settingsApi"
import { appKeys } from "@/features/shell/api/appApi"
import { rpc } from "@/shared/api/rpc"
import { i18n } from "@/shared/i18n/i18n"
import { isTauriRuntime } from "@/shared/lib/tauriCommands"
import { useNotificationStore } from "@/shared/stores/useNotificationStore"

export const useBackendEventBridge = () => {
	const queryClient = useQueryClient()

	useEffect(() => {
		if (!isTauriRuntime()) {
			return
		}

		let cancelled = false
		let invalidationTimer: ReturnType<typeof setTimeout> | null = null
		const unlisteners: (() => void)[] = []

		const scheduleInstanceSync = () => {
			if (invalidationTimer !== null) {
				return
			}
			invalidationTimer = setTimeout(() => {
				invalidationTimer = null
				void queryClient.invalidateQueries({ queryKey: instanceKeys.running() })
				void queryClient.invalidateQueries({ queryKey: instanceKeys.list() })
			}, 20)
		}

		const register = async () => {
			try {
				const subs = await Promise.all([
					rpc.events.on_instance_status_changed.on((event) => {
						useInstanceRuntimeStore.getState().clearLaunchProgress(event.instanceId)
						scheduleInstanceSync()
					}),
					rpc.events.on_launch_progress.on((event) => {
						useInstanceRuntimeStore.getState().setLaunchProgress(event)
					}),
					rpc.events.on_instance_crash.on((event) => {
						useInstanceRuntimeStore.getState().recordCrash(event)
						const cachedInstances = queryClient.getQueryData<InstanceConfig[]>(instanceKeys.list())
						const foundInstance = cachedInstances?.find((instance) => {
							return instance.id === event.instanceId
						})
						const instanceName = foundInstance?.name ?? event.instanceId
						const title = i18n.t("play.crashAlert.title", {
							name: instanceName,
							code: event.exitCode ?? "?",
						})
						useNotificationStore.getState().pushNotification({
							title,
							message: event.description || undefined,
							level: "error",
							category: "instance",
							action: {
								label: i18n.t("play.contextMenu.viewLogs"),
								route: `/instances/${event.instanceId}/logs`,
							},
						})
						scheduleInstanceSync()
					}),
					rpc.events.on_server_status_changed.on((event) => {
						void queryClient.invalidateQueries({ queryKey: serverKeys.running() })
						void queryClient.invalidateQueries({ queryKey: serverKeys.list() })
						void queryClient.invalidateQueries({ queryKey: serverKeys.logs(event.serverId) })
						void queryClient.invalidateQueries({ queryKey: serverKeys.stats(event.serverId) })
						void queryClient.invalidateQueries({ queryKey: appKeys.quitBlockers() })
					}),
					rpc.events.on_leftover_servers.on(() => {
						void queryClient.invalidateQueries({ queryKey: appKeys.leftoverServers() })
					}),
					rpc.events.on_memory_changed.on((nextMemory) => {
						queryClient.setQueryData(settingsKeys.memory(), nextMemory)
					}),
					rpc.events.on_remote_pairing_changed.on((event) => {
						if (event.state.phase === "paired") {
							void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
							void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
						}
					}),
				])

				if (cancelled) {
					for (const unlisten of subs) {
						unlisten()
					}
					return
				}

				unlisteners.push(...subs)
			} catch (error: unknown) {
				console.error("[Ingot] Failed to subscribe to backend event bridge:", error)
			}
		}

		void register()

		return () => {
			cancelled = true
			if (invalidationTimer !== null) {
				clearTimeout(invalidationTimer)
				invalidationTimer = null
			}
			for (const unlisten of unlisteners) {
				unlisten()
			}
		}
	}, [queryClient])
}
