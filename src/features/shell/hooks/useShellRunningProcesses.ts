import { useMutationState } from "@tanstack/react-query"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import {
	useInstances,
	useKillInstanceProcess,
	useRunningInstances,
} from "@/features/play/api/instancesApi"
import {
	formatPlaytimeSeconds,
	getColorTagDefinition,
	getLoaderLabel,
} from "@/features/play/instanceModel"
import { serverKeys, useRunningServers, useServers } from "@/features/servers/api/serversApi"
import { useServerLifecycleActions } from "@/features/servers/hooks/useServerLifecycleActions"
import { SERVER_CORE_LABELS } from "@/features/servers/serverModel"
import { useQuitBlockers } from "@/features/shell/api/appApi"
import { type RunningProcess, useProcessStore } from "@/shared/stores/useProcessStore"

const buildInstanceProcessKey = (instanceId: string, pid: number): string => {
	return `instance:${instanceId}:${pid}`
}

export const useShellRunningProcesses = () => {
	const instancesQuery = useInstances()
	const runningQuery = useRunningInstances()
	const serversQuery = useServers()
	const runningServersQuery = useRunningServers()
	const blockers = useQuitBlockers()
	const changeServerState = useServerLifecycleActions()
	const { t } = useTranslation()
	const stoppingServers = useMutationState({
		filters: { mutationKey: [...serverKeys.lifecycle(), "stop"], status: "pending" },
		select: (mutation) => {
			return mutation.state.variables
		},
	})
	const { activeAccount } = useActiveAccount()
	const killProcessMutation = useKillInstanceProcess()
	const { storeProcesses, stopStoreProcess, stopAllStoreProcesses, spawnMockProcess } =
		useProcessStore(
			useShallow((s) => {
				return {
					storeProcesses: s.runningProcesses,
					stopStoreProcess: s.stopProcess,
					stopAllStoreProcesses: s.stopAllProcesses,
					spawnMockProcess: s.spawnMockProcess,
				}
			}),
		)

	const [stoppingIds, setStoppingIds] = useState<Set<string>>(() => {
		return new Set()
	})
	const [isStoppingAll, setIsStoppingAll] = useState(false)

	const instances = useMemo(() => {
		return instancesQuery.data ?? []
	}, [instancesQuery.data])
	const runningList = useMemo(() => {
		return runningQuery.data ?? []
	}, [runningQuery.data])

	const runningLookup = useMemo(() => {
		const map = new Map<string, { instanceId: string; pid: number }>()
		for (const running of runningList) {
			map.set(buildInstanceProcessKey(running.instanceId, running.pid), {
				instanceId: running.instanceId,
				pid: running.pid,
			})
		}
		return map
	}, [runningList])

	const instanceProcesses = useMemo<RunningProcess[]>(() => {
		const instanceEntries = instances.map((item) => {
			return [item.id, item] as const
		})
		const instancesById = new Map(instanceEntries)
		const countsByInstanceId = new Map<string, number>()
		for (const running of runningList) {
			countsByInstanceId.set(
				running.instanceId,
				(countsByInstanceId.get(running.instanceId) ?? 0) + 1,
			)
		}
		const seenByInstanceId = new Map<string, number>()
		const username = activeAccount?.username ?? "Player"

		return runningList.map((running) => {
			const instance = instancesById.get(running.instanceId)
			const loaderLabel = instance ? getLoaderLabel(instance.loader) : "Vanilla"
			const ramGb = ((instance?.memoryMaxMb ?? 4096) / 1024).toFixed(1)
			const colorDef = getColorTagDefinition(instance?.colorTag)
			const totalForInstance = countsByInstanceId.get(running.instanceId) ?? 1
			const indexForInstance = (seenByInstanceId.get(running.instanceId) ?? 0) + 1
			seenByInstanceId.set(running.instanceId, indexForInstance)
			const baseName = instance?.name ?? running.instanceId
			const displayName = totalForInstance > 1 ? `${baseName} #${indexForInstance}` : baseName

			return {
				id: buildInstanceProcessKey(running.instanceId, running.pid),
				name: displayName,
				kind: "instance",
				engine: loaderLabel,
				account: username,
				pid: running.pid,
				ram: `${ramGb} GB`,
				cpu: "—",
				uptime: `PID ${running.pid}`,
				colorDot: colorDef.dotClass,
				logs: [],
			}
		})
	}, [activeAccount?.username, instances, runningList])

	const serverProcesses = useMemo(() => {
		const configs = new Map(
			serversQuery.data?.map((server) => {
				return [server.id, server] as const
			}),
		)
		const processes = new Map<string, { serverId: string; row: RunningProcess }>()
		for (const running of runningServersQuery.data ?? []) {
			if (running.status === "stopped" || running.status === "sleeping") {
				continue
			}
			const config = configs.get(running.serverId)
			const id = `server:${running.serverId}:${running.pid}`
			processes.set(id, {
				serverId: running.serverId,
				row: {
					id,
					name: config?.name ?? running.serverId,
					kind: "server",
					engine: config ? SERVER_CORE_LABELS[config.core] : t("shell.processes.serverBadge"),
					account: t("shell.processes.serverPort", {
						defaultValue: "Port {{port}}",
						port: running.port,
					}),
					pid: running.pid,
					ram: "—",
					cpu: "—",
					uptime: formatPlaytimeSeconds(running.uptimeSeconds),
					colorDot: "bg-sky-500",
					logs: [],
					serverStatus: running.status,
				},
			})
		}
		const activeIds = new Set(
			Array.from(processes.values(), ({ serverId }) => {
				return serverId
			}),
		)
		for (const server of blockers.data?.servers ?? []) {
			if (!server.sleeping || activeIds.has(server.serverId)) {
				continue
			}
			const config = configs.get(server.serverId)
			const id = `server:${server.serverId}:sleeping`
			processes.set(id, {
				serverId: server.serverId,
				row: {
					id,
					name: server.name,
					kind: "server",
					engine: config ? SERVER_CORE_LABELS[config.core] : t("shell.processes.serverBadge"),
					account: t("shell.processes.waitingForPlayers", { defaultValue: "Waiting for players" }),
					pid: 0,
					ram: "—",
					cpu: "—",
					uptime: "",
					colorDot: "bg-sky-500",
					logs: [],
					serverStatus: "sleeping",
				},
			})
		}
		return processes
	}, [blockers.data, runningServersQuery.data, serversQuery.data, t])

	const runningProcesses = useMemo<RunningProcess[]>(() => {
		const serverRows = Array.from(serverProcesses.values(), ({ row }) => {
			return row
		})
		return [...instanceProcesses, ...serverRows, ...storeProcesses]
	}, [instanceProcesses, serverProcesses, storeProcesses])

	const stopServer = useCallback(
		(serverId: string) => {
			return changeServerState(serverId, "stop")
		},
		[changeServerState],
	)

	const stopProcess = useCallback(
		(id: string) => {
			if (stoppingIds.has(id)) {
				return
			}
			const server = serverProcesses.get(id)
			if (server) {
				if (server.row.serverStatus === "running" || server.row.serverStatus === "sleeping") {
					void stopServer(server.serverId)
				}
				return
			}
			const realProcess = runningLookup.get(id)
			if (realProcess) {
				setStoppingIds((prev) => {
					const next = new Set(prev)
					next.add(id)
					return next
				})
				killProcessMutation.mutate(realProcess, {
					onSettled: () => {
						setStoppingIds((prev) => {
							const next = new Set(prev)
							next.delete(id)
							return next
						})
					},
				})
				return
			}
			stopStoreProcess(id)
		},
		[
			killProcessMutation,
			runningLookup,
			serverProcesses,
			stopServer,
			stopStoreProcess,
			stoppingIds,
		],
	)

	const stopAllProcesses = useCallback(async () => {
		setIsStoppingAll(true)
		const allIds = runningProcesses.map((proc) => {
			return proc.id
		})
		setStoppingIds((prev) => {
			const next = new Set(prev)
			for (const id of allIds) {
				next.add(id)
			}
			return next
		})
		try {
			const killPromises = runningList.map((running) => {
				return killProcessMutation.mutateAsync({
					instanceId: running.instanceId,
					pid: running.pid,
				})
			})
			const stopPromises = Array.from(serverProcesses.values()).flatMap(({ row, serverId }) => {
				return row.serverStatus === "running" || row.serverStatus === "sleeping"
					? [stopServer(serverId)]
					: []
			})
			await Promise.allSettled([...killPromises, ...stopPromises])
			stopAllStoreProcesses()
		} finally {
			setIsStoppingAll(false)
			setStoppingIds(new Set())
		}
	}, [
		killProcessMutation,
		runningList,
		runningProcesses,
		serverProcesses,
		stopAllStoreProcesses,
		stopServer,
	])

	const pendingIds = useMemo(() => {
		const next = new Set(stoppingIds)
		for (const [id, server] of serverProcesses) {
			if (stoppingServers.includes(server.serverId)) {
				next.add(id)
			}
		}
		return next
	}, [serverProcesses, stoppingIds, stoppingServers])

	return {
		runningProcesses,
		stoppingIds: pendingIds,
		isStoppingAll,
		stopProcess,
		stopAllProcesses,
		spawnMockProcess,
	}
}
