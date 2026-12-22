import { useIsMutating, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import { instanceContentKeys } from "@/features/instance-detail/api/instanceContentApi"
import {
	contentInstallKeys,
	type InstallContentFileInput,
	type InstallModpackInstanceInput,
	useInstallContentFile,
	useInstallModpackInstance,
} from "@/features/modpacks/api/contentApi"
import { instanceKeys } from "@/features/play/api/instancesApi"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage, isApiError } from "@/shared/api/apiError"
import {
	type ActiveContentInstall,
	buildFileTaskId,
	buildPackTaskId,
	buildPackTrackingId,
	findActiveInstallForProject,
	useContentInstallStore,
} from "@/shared/stores/useContentInstallStore"
import { toast } from "@/shared/ui/sonner"

interface InstallOperation {
	task: ActiveContentInstall
	submit: () => Promise<void>
	successMessage: string
	invalidateKeys: readonly (readonly string[])[]
	onConflict?: () => void
}

interface UseContentInstallOptions {
	projectKey: string
	projectType: string
	title: string
	name: string
	instanceId: string
	instanceName?: string
	filename: string
}

const useContentInstall = ({
	projectKey,
	projectType,
	title,
	name,
	instanceId,
	instanceName,
	filename,
}: UseContentInstallOptions) => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()

	const mountedRef = useRef(true)

	const activeInstalls = useContentInstallStore((state) => {
		return state.activeInstalls
	})
	const registerInstall = useContentInstallStore((state) => {
		return state.registerInstall
	})
	const removeInstall = useContentInstallStore((state) => {
		return state.removeInstall
	})

	const installPackMutation = useInstallModpackInstance(name)
	const installFileMutation = useInstallContentFile(instanceId, filename)

	const packKey = contentInstallKeys.pack(name)
	const fileKey = contentInstallKeys.file(instanceId, filename)
	const pendingPacks = useIsMutating({ mutationKey: packKey, exact: true })
	const pendingFiles = useIsMutating({ mutationKey: fileKey, exact: true })

	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
		}
	}, [])

	const packTaskId = buildPackTaskId(name)
	const fileTaskId = instanceId && filename ? buildFileTaskId(instanceId, filename) : ""
	const activeInstall =
		findActiveInstallForProject(activeInstalls, projectKey) ??
		activeInstalls[packTaskId] ??
		(fileTaskId ? activeInstalls[fileTaskId] : undefined) ??
		null

	const pending = activeInstall !== null || pendingPacks > 0 || pendingFiles > 0
	const observedPackTrackingId = pendingPacks > 0 ? buildPackTrackingId(name) : undefined
	const trackingId = activeInstall?.trackingId ?? observedPackTrackingId
	const progress = useInstanceRuntimeStore((state) => {
		return trackingId ? state.progressByInstance[trackingId] : undefined
	})

	const runInstall = async (operation: InstallOperation) => {
		registerInstall(operation.task)
		const toastId = toast.loading(
			t("modpacks.installingNamed", {
				defaultValue: "Installing {{name}}…",
				name: operation.task.title,
			}),
		)
		try {
			await operation.submit()
			for (const queryKey of operation.invalidateKeys) {
				void queryClient.invalidateQueries({ queryKey })
			}
			toast.success(operation.successMessage, { id: toastId })
		} catch (error: unknown) {
			if (operation.onConflict && isApiError(error) && error.kind === "conflict") {
				toast.error(
					t("modpacks.replaceConflict", {
						defaultValue: "A file with this name already exists.",
					}),
					{ id: toastId },
				)
				if (mountedRef.current) {
					operation.onConflict()
				}
				return
			}
			toast.error(
				getApiErrorMessage(
					error,
					t("modpacks.installFailed", { defaultValue: "Installation failed." }),
				),
				{ id: toastId },
			)
		} finally {
			if (operation.task.trackingId) {
				useInstanceRuntimeStore.getState().clearLaunchProgress(operation.task.trackingId)
			}
			removeInstall(operation.task.taskId)
		}
	}

	const installPack = (input: InstallModpackInstanceInput) => {
		const trimmedName = input.name.trim()
		const taskId = buildPackTaskId(trimmedName)
		if (
			pending ||
			taskId in useContentInstallStore.getState().activeInstalls ||
			queryClient.isMutating({ mutationKey: packKey, exact: true }) > 0
		) {
			return
		}
		const submittedTrackingId = buildPackTrackingId(trimmedName)
		useInstanceRuntimeStore.getState().clearLaunchProgress(submittedTrackingId)
		void runInstall({
			task: {
				taskId,
				kind: "modpack",
				projectKey,
				projectType: "modpack",
				title: trimmedName,
				subtitle: t("modpacks.installingPackSubtitle", {
					defaultValue: "Downloading and setting up modpack…",
				}),
				trackingId: submittedTrackingId,
				packName: trimmedName,
				filename: input.filename,
				startedAt: Date.now(),
			},
			submit: async () => {
				await installPackMutation.mutateAsync(input)
			},
			successMessage: t("modpacks.installCompleteNamed", {
				defaultValue: "Installed {{name}}.",
				name: trimmedName,
			}),
			invalidateKeys: [instanceKeys.list()],
		})
	}

	const installFile = (input: InstallContentFileInput, onConflict: () => void) => {
		const taskId = buildFileTaskId(input.instanceId, input.filename)
		if (
			pending ||
			taskId in useContentInstallStore.getState().activeInstalls ||
			queryClient.isMutating({ mutationKey: fileKey, exact: true }) > 0
		) {
			return
		}
		const targetLabel = instanceName?.trim() || input.instanceId
		void runInstall({
			task: {
				taskId,
				kind: "content",
				projectKey,
				projectType,
				title,
				subtitle: t("modpacks.installingFileSubtitle", {
					defaultValue: "Installing to {{instance}}…",
					instance: targetLabel,
				}),
				instanceId: input.instanceId,
				filename: input.filename,
				startedAt: Date.now(),
			},
			submit: async () => {
				await installFileMutation.mutateAsync(input)
			},
			successMessage: t("modpacks.fileInstalledNamed", {
				defaultValue: "Installed {{name}}.",
				name: title,
			}),
			invalidateKeys: [instanceContentKeys.all],
			onConflict,
		})
	}

	return {
		pending,
		activeInstall,
		progress,
		installPack,
		installFile,
	}
}

export default useContentInstall
