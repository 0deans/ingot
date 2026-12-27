import { useMutationState } from "@tanstack/react-query"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import {
	useCancelLaunch,
	useInstances,
	useKillInstanceProcess,
	useRunningInstances,
} from "@/features/play/api/instancesApi"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import {
	formatPlaytimeSeconds,
	getColorTagDefinition,
	getLoaderLabel,
} from "@/features/play/instanceModel"
import { serverKeys, useRunningServers, useServers } from "@/features/servers/api/serversApi"
import { useServerLifecycleActions } from "@/features/servers/hooks/useServerLifecycleActions"
import { SERVER_CORE_LABELS } from "@/features/servers/serverModel"
import { useQuitBlockers } from "@/features/shell/api/appApi"
import { formatGigabytes } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { useContentInstallStore } from "@/shared/stores/useContentInstallStore"
import { type RunningProcess, useProcessStore } from "@/shared/stores/useProcessStore"

const buildInstanceProcessKey = (instanceId: string, pid: number): string => {
	return `instance:${instanceId}:${pid}`
}

const buildLaunchProcessKey = (instanceId: string): string => {
	return `launch:${instanceId}`
}

const INSTALLING_PROGRESS_PREFIX = "installing:"
const INSTANCE_ROW_ID_REGEX = /^instance:([^:]+):/

const PENDING_SLOT_TTL_MS = 5_000

interface SlotEntry {
	slot: number
	lastSeenMs: number
}

let nextProcessSlot = 1
const processSlots = new Map<string, SlotEntry>()

const buildStartingServerKey = (serverId: string): string => {
	return `server-starting:${serverId}`
}

const isPendingSlotKey = (key: string): boolean => {
	return key.startsWith("launch:") || key.startsWith("server-starting:")
}

const getStableProcessOrder = (rows: RunningProcess[]): RunningProcess[] => {
	const now = Date.now()
	const currentIds = new Set(
		rows.map((row) => {
			return row.id
		}),
	)

	// Inherit the slot from a pending launch/starting row so items stay in place once running.
	for (const row of rows) {
		const existing = processSlots.get(row.id)
		if (existing) {
			existing.lastSeenMs = now
			continue
		}
		if (row.kind === "instance" && !row.launchInstanceId && !row.isPendingInstall) {
			const match = INSTANCE_ROW_ID_REGEX.exec(row.id)
			const launchKey = match?.[1] ? buildLaunchProcessKey(match[1]) : null
			const inherited = launchKey ? processSlots.get(launchKey) : undefined
			if (launchKey && inherited && !currentIds.has(launchKey)) {
				processSlots.set(row.id, { slot: inherited.slot, lastSeenMs: now })
				processSlots.delete(launchKey)
				continue
			}
		}
		if (row.kind === "server" && row.serverId && row.serverStatus !== "starting") {
			const startingKey = buildStartingServerKey(row.serverId)
			const inherited = processSlots.get(startingKey)
			if (inherited && !currentIds.has(startingKey)) {
				processSlots.set(row.id, { slot: inherited.slot, lastSeenMs: now })
				processSlots.delete(startingKey)
				continue
			}
		}
		processSlots.set(row.id, { slot: nextProcessSlot, lastSeenMs: now })
		nextProcessSlot += 1
	}

	for (const [key, entry] of processSlots.entries()) {
		if (currentIds.has(key)) {
			continue
		}
		if (isPendingSlotKey(key) && now - entry.lastSeenMs < PENDING_SLOT_TTL_MS) {
			continue
		}
		processSlots.delete(key)
	}

	const ordered = [...rows]
	ordered.sort((left, right) => {
		const leftSlot = processSlots.get(left.id)?.slot ?? 0
		const rightSlot = processSlots.get(right.id)?.slot ?? 0
		return leftSlot - rightSlot
	})
	return ordered
}

export const useShellRunningProcesses = () => {
	const instancesQuery = useInstances()
	const runningQuery = useRunningInstances()
	const serversQuery = useServers()
	const runningServersQuery = useRunningServers()
	const blockers = useQuitBlockers()
	const changeServerState = useServerLifecycleActions()
	const { t } = useTranslation()
	const locale = useAppLocale()
	const stoppingServers = useMutationState({
		filters: { mutationKey: [...serverKeys.lifecycle(), "stop"], status: "pending" },
		select: (mutation) => {
			return mutation.state.variables
		},
	})
	const startingServers = useMutationState({
		filters: { mutationKey: [...serverKeys.lifecycle(), "start"], status: "pending" },
		select: (mutation) => {
			return mutation.state.variables
		},
	})
	const { activeAccount } = useActiveAccount()
	const killProcessMutation = useKillInstanceProcess()
	const cancelLaunchMutation = useCancelLaunch()
	const progressByInstance = useInstanceRuntimeStore((s) => {
		return s.progressByInstance
	})
	const activeInstalls = useContentInstallStore((s) => {
		return s.activeInstalls
	})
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
		const username = activeAccount?.username ?? t("common.defaultPlayerName")

		const sortedRunning = [...runningList].sort((left, right) => {
			return left.startedAt - right.startedAt
		})
		return sortedRunning.map((running) => {
			const instance = instancesById.get(running.instanceId)
			const loaderLabel = instance ? getLoaderLabel(instance.loader) : t("play.loaders.vanilla")
			const ramGb = (instance?.memoryMaxMb ?? 4096) / 1024
			const colorDef = getColorTagDefinition(instance?.colorTag)
			const totalForInstance = countsByInstanceId.get(running.instanceId) ?? 1
			const indexForInstance = (seenByInstanceId.get(running.instanceId) ?? 0) + 1
			seenByInstanceId.set(running.instanceId, indexForInstance)
			const baseName = instance?.name ?? running.instanceId
			const displayName =
				totalForInstance > 1
					? t("shell.processes.instanceNumbered", { name: baseName, index: indexForInstance })
					: baseName

			return {
				id: buildInstanceProcessKey(running.instanceId, running.pid),
				name: displayName,
				kind: "instance",
				engine: loaderLabel,
				account: username,
				pid: running.pid,
				ram: formatGigabytes(
					ramGb,
					locale,
					{ minimumFractionDigits: 1, maximumFractionDigits: 1 },
					t,
				),
				ramMb: instance?.memoryMaxMb ?? 4096,
				cpu: t("common.notAvailableShort"),
				uptime: "",
				colorDot: colorDef.dotClass,
				logs: [],
				icon: instance?.icon ?? null,
				loader: instance?.loader ?? "vanilla",
			}
		})
	}, [activeAccount?.username, instances, locale, runningList, t])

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
					account: "",
					pid: running.pid,
					ram: "—",
					cpu: "—",
					uptime: formatPlaytimeSeconds(running.uptimeSeconds, t, locale),
					colorDot: "bg-sky-500",
					logs: [],
					serverStatus: running.status,
					serverId: running.serverId,
					serverCore: config?.core,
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
					account: t("shell.processes.waitingForPlayers"),
					pid: 0,
					ram: "—",
					cpu: "—",
					uptime: "",
					colorDot: "bg-sky-500",
					logs: [],
					serverStatus: "sleeping",
					serverId: server.serverId,
					serverCore: config?.core,
				},
			})
		}
		return processes
	}, [blockers.data, locale, runningServersQuery.data, serversQuery.data, t])

	const downloadProcesses = useMemo<RunningProcess[]>(() => {
		const installs = Object.values(activeInstalls)
		if (installs.length === 0) {
			return []
		}
		installs.sort((left, right) => {
			return left.startedAt - right.startedAt
		})
		return installs.map((install) => {
			const event = install.trackingId ? progressByInstance[install.trackingId] : undefined
			const detail = event?.detail || install.subtitle
			return {
				id: install.taskId,
				name: install.title,
				kind: "download",
				engine:
					install.kind === "modpack"
						? t("modpacks.types.modpack")
						: t("shell.processes.downloadBadge"),
				account: "",
				pid: 0,
				ram: "—",
				cpu: "—",
				uptime: "",
				colorDot: "bg-primary",
				logs: [],
				progress: {
					phase: event?.phase ?? "installing",
					detail,
					percentage: event?.percentage ?? null,
				},
				isPendingInstall: true,
			}
		})
	}, [activeInstalls, progressByInstance, t])

	const trackedInstallKeys = useMemo(() => {
		const keys = new Set<string>()
		for (const install of Object.values(activeInstalls)) {
			if (install.trackingId) {
				keys.add(install.trackingId)
			}
		}
		return keys
	}, [activeInstalls])

	const launchingProcesses = useMemo<RunningProcess[]>(() => {
		const entries = Object.entries(progressByInstance)
		if (entries.length === 0) {
			return []
		}
		const instancesById = new Map(
			instances.map((item) => {
				return [item.id, item] as const
			}),
		)
		const rows: RunningProcess[] = []
		for (const [key, event] of entries) {
			if (trackedInstallKeys.has(key)) {
				continue
			}
			const isInstall = key.startsWith(INSTALLING_PROGRESS_PREFIX)
			const progress = {
				phase: event.phase,
				detail: event.detail,
				percentage: event.percentage,
			}
			if (isInstall) {
				const packName = key.slice(INSTALLING_PROGRESS_PREFIX.length).trim()
				rows.push({
					id: key,
					name: packName || t("shell.processes.installingPack"),
					kind: "download",
					engine: t("modpacks.installing"),
					account: "",
					pid: 0,
					ram: "—",
					cpu: "—",
					uptime: "",
					colorDot: "bg-primary",
					logs: [],
					progress,
					isPendingInstall: true,
				})
				continue
			}
			const instance = instancesById.get(key)
			const loaderLabel = instance ? getLoaderLabel(instance.loader) : t("play.loaders.vanilla")
			const colorDef = getColorTagDefinition(instance?.colorTag)
			rows.push({
				id: buildLaunchProcessKey(key),
				name: instance?.name ?? key,
				kind: "instance",
				engine: loaderLabel,
				account: activeAccount?.username ?? t("common.defaultPlayerName"),
				pid: 0,
				ram: "—",
				cpu: "—",
				uptime: "",
				colorDot: colorDef.dotClass,
				logs: [],
				icon: instance?.icon ?? null,
				loader: instance?.loader ?? "vanilla",
				progress,
				launchInstanceId: key,
			})
		}
		return rows
	}, [activeAccount?.username, instances, progressByInstance, t, trackedInstallKeys])

	const startingServerProcesses = useMemo<RunningProcess[]>(() => {
		if (startingServers.length === 0) {
			return []
		}
		const activeServerIds = new Set(
			Array.from(serverProcesses.values(), ({ serverId }) => {
				return serverId
			}),
		)
		const configs = new Map(
			serversQuery.data?.map((server) => {
				return [server.id, server] as const
			}),
		)
		const rows: RunningProcess[] = []
		const seen = new Set<string>()
		for (const serverId of startingServers) {
			if (typeof serverId !== "string" || activeServerIds.has(serverId) || seen.has(serverId)) {
				continue
			}
			seen.add(serverId)
			const config = configs.get(serverId)
			rows.push({
				id: buildStartingServerKey(serverId),
				name: config?.name ?? serverId,
				kind: "server",
				engine: config ? SERVER_CORE_LABELS[config.core] : t("shell.processes.serverBadge"),
				account: "",
				pid: 0,
				ram: "—",
				cpu: "—",
				uptime: "",
				colorDot: "bg-sky-500",
				logs: [],
				serverStatus: "starting",
				serverId,
				serverCore: config?.core,
				progress: {
					phase: "starting",
					detail: t("servers.status.starting"),
					percentage: null,
				},
			})
		}
		return rows
	}, [serverProcesses, serversQuery.data, startingServers, t])

	const launchingLookup = useMemo(() => {
		const map = new Map<string, string>()
		for (const row of launchingProcesses) {
			if (row.launchInstanceId) {
				map.set(row.id, row.launchInstanceId)
			}
		}
		return map
	}, [launchingProcesses])

	const runningProcesses = useMemo<RunningProcess[]>(() => {
		const serverRows = Array.from(serverProcesses.values(), ({ row }) => {
			return row
		})
		const combined = [
			...instanceProcesses,
			...serverRows,
			...downloadProcesses,
			...launchingProcesses,
			...startingServerProcesses,
			...storeProcesses,
		]
		return getStableProcessOrder(combined)
	}, [
		downloadProcesses,
		instanceProcesses,
		launchingProcesses,
		serverProcesses,
		startingServerProcesses,
		storeProcesses,
	])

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
			const launchInstanceId = launchingLookup.get(id)
			if (launchInstanceId) {
				setStoppingIds((prev) => {
					const next = new Set(prev)
					next.add(id)
					return next
				})
				cancelLaunchMutation.mutate(launchInstanceId, {
					onSettled: () => {
						useInstanceRuntimeStore.getState().clearLaunchProgress(launchInstanceId)
						setStoppingIds((prev) => {
							const next = new Set(prev)
							next.delete(id)
							return next
						})
					},
				})
				return
			}
			const isPendingInstall =
				downloadProcesses.some((row) => {
					return row.id === id
				}) ||
				launchingProcesses.some((row) => {
					return row.id === id && row.isPendingInstall
				})
			const isStartingServer = startingServerProcesses.some((row) => {
				return row.id === id
			})
			if (isPendingInstall || isStartingServer) {
				return
			}
			stopStoreProcess(id)
		},
		[
			cancelLaunchMutation,
			downloadProcesses,
			killProcessMutation,
			launchingLookup,
			launchingProcesses,
			runningLookup,
			serverProcesses,
			startingServerProcesses,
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
			const cancelPromises = Array.from(launchingLookup.values()).map((instanceId) => {
				return cancelLaunchMutation.mutateAsync(instanceId).finally(() => {
					useInstanceRuntimeStore.getState().clearLaunchProgress(instanceId)
				})
			})
			await Promise.allSettled([...killPromises, ...stopPromises, ...cancelPromises])
			stopAllStoreProcesses()
		} finally {
			setIsStoppingAll(false)
			setStoppingIds(new Set())
		}
	}, [
		cancelLaunchMutation,
		killProcessMutation,
		launchingLookup,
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
