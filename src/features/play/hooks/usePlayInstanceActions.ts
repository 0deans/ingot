import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, SyncConflictInfo } from "@/bindings"
import { useDeleteInstance, useLaunchInstance } from "@/features/play/api/instancesApi"
import { reportLaunchError } from "@/features/play/api/reportLaunchError"
import type { InstanceCardActions } from "@/features/play/components/InstanceCardActionsContext"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { rpc } from "@/shared/api/rpc"
import { toast } from "@/shared/ui/sonner"

export interface PendingSyncConflict {
	instance: InstanceConfig
	quickPlay?: { server: string | null; world: string | null } | null
	conflict: SyncConflictInfo
}

interface SnapshotState<T> {
	active: T | null
	snapshot: T | null
}

export const usePlayInstanceActions = () => {
	const { t } = useTranslation()
	const { mutate: mutateLaunch } = useLaunchInstance()
	const { mutate: mutateDelete, isPending: isDeletePending } = useDeleteInstance()

	const [deleteState, setDeleteState] = useState<SnapshotState<InstanceConfig>>({
		active: null,
		snapshot: null,
	})
	const [conflictState, setConflictState] = useState<SnapshotState<PendingSyncConflict>>({
		active: null,
		snapshot: null,
	})

	const startLaunch = useCallback(
		(
			instance: InstanceConfig,
			quickPlay?: { server: string | null; world: string | null } | null,
		) => {
			useInstanceRuntimeStore
				.getState()
				.setInitialLaunchProgress(instance.id, t("instanceDetail.preparingLaunch"))
			mutateLaunch(
				{ instanceId: instance.id, quickPlay: quickPlay ?? null },
				{
					onError: (error) => {
						reportLaunchError(error, { instanceId: instance.id, instanceName: instance.name })
						useInstanceRuntimeStore.getState().clearLaunchProgress(instance.id)
					},
				},
			)
		},
		[mutateLaunch, t],
	)

	const handleLaunch = useCallback(
		(
			instance: InstanceConfig,
			quickPlay?: { server: string | null; world: string | null } | null,
		) => {
			void (async () => {
				try {
					const conflict = await rpc.instances.sync.check_sync_conflict(instance.id)
					if (conflict) {
						const nextConflict = { instance, quickPlay, conflict }
						setConflictState({ active: nextConflict, snapshot: nextConflict })
						return
					}
				} catch {
					// Proceed with launch if sync conflict check is unavailable
				}
				startLaunch(instance, quickPlay)
			})()
		},
		[startLaunch],
	)

	const handleConflictResolved = useCallback(
		(resolved: PendingSyncConflict) => {
			setConflictState((prev) => {
				return { active: null, snapshot: prev.snapshot }
			})
			startLaunch(resolved.instance, resolved.quickPlay)
		},
		[startLaunch],
	)

	const handleDismissConflict = useCallback(() => {
		setConflictState((prev) => {
			return { active: null, snapshot: prev.snapshot }
		})
	}, [])

	const handleRequestDelete = useCallback((instance: InstanceConfig) => {
		setDeleteState({ active: instance, snapshot: instance })
	}, [])

	const handleDeleteOpenChange = useCallback((nextOpen: boolean) => {
		if (!nextOpen) {
			setDeleteState((prev) => {
				return { active: null, snapshot: prev.snapshot }
			})
		}
	}, [])

	const handleConfirmDelete = useCallback(() => {
		const target = deleteState.active
		if (!target) {
			return
		}
		mutateDelete(target.id, {
			onSuccess: () => {
				setDeleteState((prev) => {
					return { active: null, snapshot: prev.snapshot }
				})
			},
			onError: (err) => {
				toast.error(t("instanceDetail.deleteError"), {
					description: getApiErrorMessage(err, t("instanceDetail.deleteError")),
				})
			},
		})
	}, [deleteState.active, mutateDelete, t])

	const cardActions = useMemo<InstanceCardActions>(() => {
		return {
			onLaunch: handleLaunch,
			onDelete: handleRequestDelete,
		}
	}, [handleLaunch, handleRequestDelete])

	const syncConflict = useMemo(() => {
		return {
			open: conflictState.active !== null,
			conflict: conflictState.snapshot,
			onResolved: handleConflictResolved,
			onDismiss: handleDismissConflict,
		}
	}, [conflictState.active, conflictState.snapshot, handleConflictResolved, handleDismissConflict])

	const deleteDialog = useMemo(() => {
		return {
			open: deleteState.active !== null,
			instance: deleteState.snapshot,
			isPending: isDeletePending,
			onOpenChange: handleDeleteOpenChange,
			onConfirm: handleConfirmDelete,
		}
	}, [
		deleteState.active,
		deleteState.snapshot,
		handleConfirmDelete,
		handleDeleteOpenChange,
		isDeletePending,
	])

	return {
		cardActions,
		syncConflict,
		deleteDialog,
	}
}
