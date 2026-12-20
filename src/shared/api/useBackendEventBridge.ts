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
import { notifyBackgroundEvent } from "@/shared/lib/notify"
import { isAndroidApp } from "@/shared/lib/platform"
import { isTauriRuntime } from "@/shared/lib/tauriCommands"

const firstNonEmptyLine = (text: string): string | undefined => {
	const lines = text.split("\n")
	for (const line of lines) {
		const trimmed = line.trim()
		if (trimmed.length > 0) {
			return trimmed
		}
	}
	return undefined
}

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
						const fallbackExcerpt = firstNonEmptyLine(event.excerpt)
						notifyBackgroundEvent({
							title,
							message: event.description || fallbackExcerpt || undefined,
							level: "error",
							category: "instance",
							action: {
								label: i18n.t("play.contextMenu.viewLogs"),
								route: `/instances/${event.instanceId}/logs`,
							},
						})
						scheduleInstanceSync()
					}),
					rpc.events.on_version_change_crash.on((event) => {
						const isServer = event.targetKind === "server"
						const title = i18n.t("play.crashAlert.afterUpdateTitle", {
							defaultValue: "{{name}} crashed after updating to {{version}}",
							name: event.name,
							version: event.toGameVersion,
						})
						const firstExcerptLine = firstNonEmptyLine(event.excerpt)
						const suspectTitles = event.suspects.slice(0, 3).map((suspect) => {
							return suspect.title
						})
						const message =
							suspectTitles.length > 0
								? i18n.t("play.crashAlert.suspects", {
										defaultValue: "Possible culprits: {{names}}",
										names: suspectTitles.join(", "),
									})
								: firstExcerptLine
						notifyBackgroundEvent({
							title,
							message: message || undefined,
							level: "error",
							category: isServer ? "server" : "instance",
							action: isServer
								? {
										label: i18n.t("common.open"),
										route: "/servers",
									}
								: {
										label: i18n.t("play.contextMenu.viewLogs"),
										route: `/instances/${event.targetId}/logs`,
									},
						})
						scheduleInstanceSync()
					}),
					rpc.events.on_server_crash.on((event) => {
						const title = i18n.t("play.crashAlert.title", {
							name: event.serverName,
							code: event.exitCode ?? "?",
						})
						const fallbackExcerpt = firstNonEmptyLine(event.excerpt)
						notifyBackgroundEvent({
							title,
							message: event.description || fallbackExcerpt || undefined,
							level: "error",
							category: "server",
							action: {
								label: i18n.t("common.open"),
								route: "/servers",
							},
						})
						void queryClient.invalidateQueries({ queryKey: serverKeys.running() })
						void queryClient.invalidateQueries({ queryKey: serverKeys.list() })
						void queryClient.invalidateQueries({ queryKey: serverKeys.logs(event.serverId) })
						void queryClient.invalidateQueries({ queryKey: serverKeys.stats(event.serverId) })
						void queryClient.invalidateQueries({ queryKey: appKeys.quitBlockers() })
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

		const handleVisibilityChange = () => {
			if (isAndroidApp() && document.visibilityState === "visible") {
				scheduleInstanceSync()
			}
		}
		document.addEventListener("visibilitychange", handleVisibilityChange)

		void register()

		return () => {
			cancelled = true
			document.removeEventListener("visibilitychange", handleVisibilityChange)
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
