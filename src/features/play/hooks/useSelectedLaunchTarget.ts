import { useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, LaunchProgressEvent, RunningInstanceSummary } from "@/bindings"
import {
	useBedrockClientStatus,
	useInstallBedrockClient,
	useLaunchBedrockClient,
} from "@/features/play/api/bedrockApi"
import {
	useCancelLaunch,
	useKillInstance,
	useKillInstanceProcess,
	useLaunchInstance,
} from "@/features/play/api/instancesApi"
import { reportLaunchError } from "@/features/play/api/reportLaunchError"
import {
	useInstanceLaunchProgress,
	useInstanceRuntimeStore,
	useRunningInstanceList,
	useSelectedInstance,
} from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { toast } from "@/shared/ui/sonner"

export interface JavaLaunchTarget {
	kind: "java"
	instance: InstanceConfig
	runningInstances: readonly RunningInstanceSummary[]
	isRunning: boolean
	progress: LaunchProgressEvent | null
	isLaunching: boolean
}

export interface BedrockLaunchTarget {
	kind: "bedrock"
	isInstalled: boolean
	version: string | null
	isLaunching: boolean
}

export type SelectedLaunchTarget = JavaLaunchTarget | BedrockLaunchTarget

export interface QuickPlayTarget {
	server: string | null
	world: string | null
}

export interface SelectedLaunchTargetActions {
	launch: (quickPlay?: QuickPlayTarget | null) => void
	cancelLaunch: () => void
	stop: () => void
	stopProcess: (pid: number) => void
}

export interface UseSelectedLaunchTargetResult {
	isStopping: boolean
	target: SelectedLaunchTarget | null
	actions: SelectedLaunchTargetActions
}

export const useSelectedLaunchTarget = (): UseSelectedLaunchTargetResult => {
	const { t } = useTranslation()
	const { selectedInstanceId, selectedInstance } = useSelectedInstance()
	const isBedrockSelected = selectedInstanceId === "bedrock"
	const javaTargetId = !isBedrockSelected && selectedInstance ? selectedInstance.id : ""

	const runningInstances = useRunningInstanceList(javaTargetId)
	const progress = useInstanceLaunchProgress(javaTargetId)
	const bedrockStatusQuery = useBedrockClientStatus()
	const launchBedrockMutation = useLaunchBedrockClient()
	const installBedrockMutation = useInstallBedrockClient()
	const launchMutation = useLaunchInstance()
	const cancelLaunchMutation = useCancelLaunch()
	const killMutation = useKillInstance()
	const killProcessMutation = useKillInstanceProcess()

	const bedrockStatus = bedrockStatusQuery.data
	const isBedrockInstalled = bedrockStatus?.isInstalled ?? false
	const bedrockVersion = bedrockStatus?.version ?? null
	const isBedrockLaunching = launchBedrockMutation.isPending || installBedrockMutation.isPending

	const target = useMemo<SelectedLaunchTarget | null>(() => {
		if (isBedrockSelected) {
			return {
				kind: "bedrock",
				isInstalled: isBedrockInstalled,
				version: bedrockVersion,
				isLaunching: isBedrockLaunching,
			}
		}
		if (!selectedInstance) {
			return null
		}
		return {
			kind: "java",
			instance: selectedInstance,
			runningInstances,
			isRunning: runningInstances.length > 0,
			progress,
			isLaunching: progress !== null,
		}
	}, [
		bedrockVersion,
		isBedrockInstalled,
		isBedrockLaunching,
		isBedrockSelected,
		progress,
		runningInstances,
		selectedInstance,
	])

	const launch = useCallback(
		(quickPlay?: QuickPlayTarget | null) => {
			if (isBedrockSelected) {
				if (isBedrockInstalled) {
					launchBedrockMutation.mutate()
					return
				}
				installBedrockMutation.mutate()
				return
			}
			if (!selectedInstance) {
				return
			}
			const launchId = selectedInstance.id
			useInstanceRuntimeStore
				.getState()
				.setInitialLaunchProgress(launchId, t("instanceDetail.preparingLaunch"))
			launchMutation.mutate(
				{ instanceId: launchId, quickPlay: quickPlay ?? null },
				{
					onError: (error) => {
						reportLaunchError(error, {
							instanceId: selectedInstance.id,
							instanceName: selectedInstance.name,
						})
						useInstanceRuntimeStore.getState().clearLaunchProgress(launchId)
					},
				},
			)
		},
		[
			installBedrockMutation,
			isBedrockInstalled,
			isBedrockSelected,
			launchBedrockMutation,
			launchMutation,
			selectedInstance,
			t,
		],
	)

	const cancelLaunch = useCallback(() => {
		if (!selectedInstance) {
			return
		}
		const cancelId = selectedInstance.id
		useInstanceRuntimeStore.getState().clearLaunchProgress(cancelId)
		cancelLaunchMutation.mutate(cancelId, {
			onError: (error) => {
				toast.error(t("instanceDetail.stopError"), {
					description: getApiErrorMessage(error, t("instanceDetail.stopError")),
				})
			},
		})
	}, [cancelLaunchMutation, selectedInstance, t])

	const stop = useCallback(() => {
		if (!selectedInstance) {
			return
		}
		killMutation.mutate(selectedInstance.id, {
			onError: (error) => {
				toast.error(t("instanceDetail.stopError"), {
					description: getApiErrorMessage(error, t("instanceDetail.stopError")),
				})
			},
		})
	}, [killMutation, selectedInstance, t])

	const stopProcess = useCallback(
		(pid: number) => {
			if (!selectedInstance) {
				return
			}
			killProcessMutation.mutate(
				{ instanceId: selectedInstance.id, pid },
				{
					onError: (error) => {
						toast.error(t("instanceDetail.stopError"), {
							description: getApiErrorMessage(error, t("instanceDetail.stopError")),
						})
					},
				},
			)
		},
		[killProcessMutation, selectedInstance, t],
	)

	const actions = useMemo<SelectedLaunchTargetActions>(() => {
		return {
			launch,
			cancelLaunch,
			stop,
			stopProcess,
		}
	}, [cancelLaunch, launch, stop, stopProcess])

	return { target, actions, isStopping: killMutation.isPending || killProcessMutation.isPending }
}
