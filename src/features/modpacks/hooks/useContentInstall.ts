import { useIsMutating, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
	contentInstallKeys,
	type InstallContentFileInput,
	type InstallModpackInstanceInput,
	useInstallContentFile,
	useInstallModpackInstance,
} from "@/features/modpacks/api/contentApi"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage, isApiError } from "@/shared/api/apiError"
import { toast } from "@/shared/ui/sonner"

interface InstallOperation {
	submit: () => Promise<void>
	successMessage: string
	trackingId?: string
	onConflict?: () => void
}

interface ActiveInstall {
	trackingId?: string
}

const useContentInstall = (name: string, instanceId: string, filename: string) => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()

	const [activeInstall, setActiveInstall] = useState<ActiveInstall | null>(null)

	const installPackMutation = useInstallModpackInstance(name)
	const installFileMutation = useInstallContentFile(instanceId, filename)

	const packKey = contentInstallKeys.pack(name)
	const fileKey = contentInstallKeys.file(instanceId, filename)
	const pendingPacks = useIsMutating({ mutationKey: packKey, exact: true })
	const pendingFiles = useIsMutating({ mutationKey: fileKey, exact: true })

	const pending = activeInstall !== null || pendingPacks > 0 || pendingFiles > 0
	const observedPackTrackingId = pendingPacks > 0 ? `installing:${name.trim()}` : undefined
	const trackingId = activeInstall ? activeInstall.trackingId : observedPackTrackingId
	const progress = useInstanceRuntimeStore((state) => {
		return trackingId ? state.progressByInstance[trackingId] : undefined
	})

	const runInstall = async (operation: InstallOperation) => {
		setActiveInstall({ trackingId: operation.trackingId })
		const toastId = toast.loading(t("modpacks.installing", { defaultValue: "Installing…" }))
		try {
			await operation.submit()
			toast.success(operation.successMessage, { id: toastId })
		} catch (error: unknown) {
			if (operation.onConflict && isApiError(error) && error.kind === "conflict") {
				toast.error(
					t("modpacks.replaceConflict", { defaultValue: "A file with this name already exists." }),
					{ id: toastId },
				)
				operation.onConflict()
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
			if (operation.trackingId) {
				useInstanceRuntimeStore.getState().clearLaunchProgress(operation.trackingId)
			}
			setActiveInstall(null)
		}
	}

	const installPack = (input: InstallModpackInstanceInput) => {
		if (pending || queryClient.isMutating({ mutationKey: packKey, exact: true }) > 0) {
			return
		}
		const submittedTrackingId = `installing:${input.name.trim()}`
		useInstanceRuntimeStore.getState().clearLaunchProgress(submittedTrackingId)
		void runInstall({
			submit: async () => {
				await installPackMutation.mutateAsync(input)
			},
			successMessage: t("modpacks.installComplete", { defaultValue: "Modpack installed." }),
			trackingId: submittedTrackingId,
		})
	}

	const installFile = (input: InstallContentFileInput, onConflict: () => void) => {
		if (pending || queryClient.isMutating({ mutationKey: fileKey, exact: true }) > 0) {
			return
		}
		void runInstall({
			submit: async () => {
				await installFileMutation.mutateAsync(input)
			},
			successMessage: t("modpacks.fileInstalled", { defaultValue: "Content installed." }),
			onConflict,
		})
	}

	return {
		pending,
		progress,
		installPack,
		installFile,
	}
}

export default useContentInstall
