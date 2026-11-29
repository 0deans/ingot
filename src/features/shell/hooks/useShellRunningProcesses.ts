import { useCallback, useMemo, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import {
	useInstances,
	useKillInstanceProcess,
	useRunningInstances,
} from "@/features/play/api/instancesApi"
import { getColorTagDefinition, getLoaderLabel } from "@/features/play/instanceModel"
import { type RunningProcess, useProcessStore } from "@/shared/stores/useProcessStore"

const buildInstanceProcessKey = (instanceId: string, pid: number): string => {
	return `instance:${instanceId}:${pid}`
}

export const useShellRunningProcesses = () => {
	const instancesQuery = useInstances()
	const runningQuery = useRunningInstances()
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

	const runningProcesses = useMemo<RunningProcess[]>(() => {
		return [...instanceProcesses, ...storeProcesses]
	}, [instanceProcesses, storeProcesses])

	const stopProcess = useCallback(
		(id: string) => {
			if (stoppingIds.has(id)) {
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
		[killProcessMutation, runningLookup, stopStoreProcess, stoppingIds],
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
			await Promise.allSettled(killPromises)
			stopAllStoreProcesses()
		} finally {
			setIsStoppingAll(false)
			setStoppingIds(new Set())
		}
	}, [killProcessMutation, runningList, runningProcesses, stopAllStoreProcesses])

	return {
		runningProcesses,
		stoppingIds,
		isStoppingAll,
		stopProcess,
		stopAllProcesses,
		spawnMockProcess,
	}
}
