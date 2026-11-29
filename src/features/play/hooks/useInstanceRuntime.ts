import { useMemo } from "react"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import type {
	InstanceConfig,
	InstanceCrashEvent,
	LaunchProgressEvent,
	RunningInstanceSummary,
} from "@/bindings"
import { useInstances, useRunningInstances } from "@/features/play/api/instancesApi"

const SELECTED_INSTANCE_STORAGE_KEY = "ingot:selected-instance-id"

const readStoredSelectedInstanceId = (): string | null => {
	try {
		return window.localStorage.getItem(SELECTED_INSTANCE_STORAGE_KEY)
	} catch {
		return null
	}
}

const writeStoredSelectedInstanceId = (id: string | null): void => {
	try {
		if (id === null) {
			window.localStorage.removeItem(SELECTED_INSTANCE_STORAGE_KEY)
			return
		}
		window.localStorage.setItem(SELECTED_INSTANCE_STORAGE_KEY, id)
	} catch {
		// Ignore storage quota or private-mode errors
	}
}

interface InstanceRuntimeState {
	progressByInstance: Record<string, LaunchProgressEvent>
	selectedInstanceId: string | null
	setSelectedInstanceId: (id: string | null) => void
	setInitialLaunchProgress: (instanceId: string, detail: string) => void
	setLaunchProgress: (event: LaunchProgressEvent) => void
	clearLaunchProgress: (instanceId: string) => void
	recordCrash: (event: InstanceCrashEvent) => void
}

export const useInstanceRuntimeStore = create<InstanceRuntimeState>((set) => {
	return {
		progressByInstance: {},
		selectedInstanceId: readStoredSelectedInstanceId(),
		setSelectedInstanceId: (id) => {
			writeStoredSelectedInstanceId(id)
			set({ selectedInstanceId: id })
		},
		setInitialLaunchProgress: (instanceId, detail) => {
			set((state) => {
				return {
					progressByInstance: {
						...state.progressByInstance,
						[instanceId]: {
							instanceId,
							phase: "preparing",
							currentStep: 0,
							totalSteps: 1,
							percentage: null,
							detail,
						},
					},
				}
			})
		},
		setLaunchProgress: (event) => {
			set((state) => {
				return {
					progressByInstance: {
						...state.progressByInstance,
						[event.instanceId]: event,
					},
				}
			})
		},
		clearLaunchProgress: (instanceId) => {
			set((state) => {
				if (!(instanceId in state.progressByInstance)) {
					return state
				}
				const next = { ...state.progressByInstance }
				delete next[instanceId]
				return { progressByInstance: next }
			})
		},
		recordCrash: (event) => {
			set((state) => {
				if (!(event.instanceId in state.progressByInstance)) {
					return state
				}
				const nextProgress = { ...state.progressByInstance }
				delete nextProgress[event.instanceId]
				return { progressByInstance: nextProgress }
			})
		},
	}
})

export const useInstanceById = (
	instanceId: string,
): { instance: InstanceConfig | undefined; isLoading: boolean; isError: boolean } => {
	const { data, isLoading, isError } = useInstances()
	const instance = useMemo(() => {
		return data?.find((item) => {
			return item.id === instanceId
		})
	}, [data, instanceId])

	return { instance, isLoading, isError }
}

export const useIsInstanceRunning = (instanceId: string): boolean => {
	const { data } = useRunningInstances()
	return useMemo(() => {
		return Boolean(
			data?.some((item) => {
				return item.instanceId === instanceId
			}),
		)
	}, [data, instanceId])
}

export const useRunningInstanceList = (instanceId: string): RunningInstanceSummary[] => {
	const { data } = useRunningInstances()
	return useMemo(() => {
		if (!data) {
			return []
		}
		const matching = data.filter((item) => {
			return item.instanceId === instanceId
		})
		matching.sort((a, b) => {
			return a.startedAt - b.startedAt
		})
		return matching
	}, [data, instanceId])
}

export const useIsInstanceLaunching = (instanceId: string | null): boolean => {
	return useInstanceRuntimeStore((state) => {
		return instanceId !== null && Boolean(state.progressByInstance[instanceId])
	})
}

export const useInstanceLaunchProgress = (instanceId: string): LaunchProgressEvent | null => {
	return useInstanceRuntimeStore((state) => {
		return state.progressByInstance[instanceId] ?? null
	})
}

export const useSelectedInstance = (): {
	selectedInstanceId: string | null
	selectedInstance: InstanceConfig | null
	selectInstance: (id: string | null) => void
} => {
	const instancesQuery = useInstances()
	const { selectedInstanceId, setSelectedInstanceId } = useInstanceRuntimeStore(
		useShallow((state) => {
			return {
				selectedInstanceId: state.selectedInstanceId,
				setSelectedInstanceId: state.setSelectedInstanceId,
			}
		}),
	)

	const selectedInstance = useMemo<InstanceConfig | null>(() => {
		const instances = instancesQuery.data ?? []
		if (instances.length === 0) {
			return null
		}
		if (selectedInstanceId !== null) {
			const matched = instances.find((inst) => {
				return inst.id === selectedInstanceId
			})
			if (matched) {
				return matched
			}
		}
		return instances[0]
	}, [instancesQuery.data, selectedInstanceId])

	return {
		selectedInstanceId,
		selectedInstance,
		selectInstance: setSelectedInstanceId,
	}
}
