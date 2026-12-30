import { useTranslation } from "react-i18next"
import {
	useDiscardInstanceVersionBackup,
	useInstanceVersionTransactionStatus,
	useRecoverInstanceVersionChange,
	useUndoInstanceVersionChange,
} from "@/features/instance-detail/api/instanceVersionChangeApi"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import VersionRecoveryCard, { type RecoveryAction } from "@/shared/components/VersionRecoveryCard"
import { toast } from "@/shared/ui/sonner"

interface VersionRecoveryBannerProps {
	instanceId: string
	isRunning: boolean
	onRecovered: () => void
}

const VersionRecoveryBanner = ({
	instanceId,
	isRunning,
	onRecovered,
}: VersionRecoveryBannerProps) => {
	const { t } = useTranslation()
	const versionTxQuery = useInstanceVersionTransactionStatus(instanceId)
	const undoVersionMutation = useUndoInstanceVersionChange()
	const discardBackupMutation = useDiscardInstanceVersionBackup()
	const recoverVersionMutation = useRecoverInstanceVersionChange()

	const versionTx = versionTxQuery.data
	const versionBackup = versionTx?.backup ?? null
	const hasBackupOrRecovery = Boolean(versionBackup) || Boolean(versionTx?.isIncomplete)

	const pending =
		recoverVersionMutation.isPending ||
		undoVersionMutation.isPending ||
		discardBackupMutation.isPending
	const runRecovery = async (action: RecoveryAction) => {
		const mutation = {
			recover: recoverVersionMutation,
			undo: undoVersionMutation,
			discard: discardBackupMutation,
		}[action]
		await mutation.mutateAsync(instanceId)
		if (action === "discard") {
			void versionTxQuery.refetch()
			toast.success(t("instanceVersion.discardedToast"))
			return
		}
		onRecovered()
		toast.success(
			action === "recover" ? t("instanceVersion.recoveredToast") : t("instanceVersion.undoneToast"),
		)
	}
	return (
		<AnimatedCollapse show={hasBackupOrRecovery} innerClassName="pb-3">
			{versionTx && (
				<VersionRecoveryCard
					key={instanceId}
					target="instance"
					transaction={versionTx}
					stopped={!isRunning}
					pending={pending}
					onAction={runRecovery}
				/>
			)}
		</AnimatedCollapse>
	)
}
export default VersionRecoveryBanner
