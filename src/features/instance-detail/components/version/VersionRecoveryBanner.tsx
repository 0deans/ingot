import { AlertTriangle, RefreshCw, RotateCcw, Trash2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import {
	useDiscardInstanceVersionBackup,
	useInstanceVersionTransactionStatus,
	useRecoverInstanceVersionChange,
	useUndoInstanceVersionChange,
} from "@/features/instance-detail/api/instanceVersionChangeApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { Button } from "@/shared/ui/button"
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

	const handleRecover = () => {
		recoverVersionMutation.mutate(instanceId, {
			onSuccess: () => {
				onRecovered()
				toast.success(t("instanceVersion.recoveredToast"))
			},
			onError: (err) => {
				toast.error(t("instanceVersion.recoverError"), {
					description: getApiErrorMessage(err, t("instanceVersion.recoverError")),
				})
			},
		})
	}

	const handleUndo = () => {
		undoVersionMutation.mutate(instanceId, {
			onSuccess: () => {
				onRecovered()
				toast.success(t("instanceVersion.undoneToast"))
			},
			onError: (err) => {
				toast.error(t("instanceVersion.undoError"), {
					description: getApiErrorMessage(err, t("instanceVersion.undoError")),
				})
			},
		})
	}

	const handleDiscard = () => {
		discardBackupMutation.mutate(instanceId, {
			onSuccess: () => {
				toast.success(t("instanceVersion.discardedToast"))
			},
			onError: (err) => {
				toast.error(t("instanceVersion.discardError"), {
					description: getApiErrorMessage(err, t("instanceVersion.discardError")),
				})
			},
		})
	}

	return (
		<AnimatedCollapse show={hasBackupOrRecovery} innerClassName="pb-4">
			<section className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-700 dark:text-amber-200">
				<div className="flex flex-col gap-3">
					<div className="flex items-start gap-2.5 font-medium">
						<AlertTriangle className="mt-0.5 size-4 shrink-0" />
						<div className="min-w-0">
							<p>
								{versionTx?.isIncomplete
									? t("instanceVersion.incompleteMigration")
									: t("instanceVersion.backupAvailable", {
											fromLoader: versionBackup?.fromLoader
												? formatLoaderLabel(versionBackup.fromLoader, t)
												: "",
											fromVer: versionBackup?.fromGameVersion ?? "",
											toLoader: versionBackup?.toLoader
												? formatLoaderLabel(versionBackup.toLoader, t)
												: "",
											toVer: versionBackup?.toGameVersion ?? "",
										})}
							</p>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{versionTx?.canRecover ? (
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={recoverVersionMutation.isPending || isRunning}
								onClick={handleRecover}
								className="h-8 rounded-xl text-xs"
							>
								<RefreshCw className="size-3.5" />
								<span>{t("instanceVersion.recoverButton")}</span>
							</Button>
						) : null}
						{versionBackup ? (
							<>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={undoVersionMutation.isPending || isRunning}
									onClick={handleUndo}
									className="h-8 rounded-xl text-xs"
								>
									<RotateCcw className="size-3.5" />
									<span>{t("instanceVersion.undoButton")}</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={discardBackupMutation.isPending}
									onClick={handleDiscard}
									className="h-8 rounded-xl text-xs"
								>
									<Trash2 className="size-3.5" />
									<span>{t("instanceVersion.discardButton")}</span>
								</Button>
							</>
						) : null}
					</div>
				</div>
			</section>
		</AnimatedCollapse>
	)
}

export default VersionRecoveryBanner
