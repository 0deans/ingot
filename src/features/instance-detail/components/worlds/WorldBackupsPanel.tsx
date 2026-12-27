import { Archive, Trash2 } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatRelativeTimestamp } from "@/features/play/instanceModel"
import {
	useBackupWorld,
	useDeleteWorldBackup,
	useWorldBackups,
} from "@/features/worlds/api/worldsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatBytes } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface WorldBackupsListProps {
	instanceId: string
	folderName: string
}

const WorldBackupsList = ({ instanceId, folderName }: WorldBackupsListProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const { data: backups, isLoading, isError } = useWorldBackups(instanceId, folderName)
	const deleteBackupMutation = useDeleteWorldBackup()

	const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null)

	if (isLoading) {
		return (
			<p className="text-[11px] text-muted-foreground">
				{t("instanceDetail.worlds.loadingBackups")}
			</p>
		)
	}
	if (isError) {
		return (
			<p className="text-[11px] text-destructive">{t("instanceDetail.worlds.loadBackupsError")}</p>
		)
	}
	if (!backups || backups.length === 0) {
		return (
			<p className="text-[11px] text-muted-foreground">{t("instanceDetail.worlds.noBackups")}</p>
		)
	}

	return (
		<div className="flex flex-col gap-1.5">
			{backups.map((backup) => {
				const isConfirming = confirmDeleteFile === backup.fileName
				return (
					<div
						key={backup.fileName}
						className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/50 px-3 py-2"
					>
						<div className="min-w-0 flex-1">
							<p className="truncate font-mono text-[11px] text-foreground">{backup.fileName}</p>
							<p className="text-[11px] text-muted-foreground">
								{t("common.metaPair", {
									first: formatBytes(backup.sizeBytes, locale, t),
									second: formatRelativeTimestamp(backup.createdAt, undefined, t, locale),
								})}
							</p>
						</div>
						{isConfirming ? (
							<div className="flex items-center gap-1.5">
								<Button
									type="button"
									variant="ghost"
									size="xs"
									onClick={() => {
										setConfirmDeleteFile(null)
									}}
									className="h-7 rounded-lg px-2 text-xs"
								>
									{t("common.cancel")}
								</Button>
								<Button
									type="button"
									variant="destructive"
									size="xs"
									disabled={deleteBackupMutation.isPending}
									onClick={() => {
										deleteBackupMutation.mutate(
											{ instanceId, fileName: backup.fileName },
											{
												onSuccess: () => {
													setConfirmDeleteFile(null)
												},
												onError: (err) => {
													toast.error(t("instanceDetail.worlds.deleteBackupError"), {
														description: getApiErrorMessage(
															err,
															t("instanceDetail.worlds.deleteBackupError"),
														),
													})
												},
											},
										)
									}}
									className="h-7 rounded-lg px-2.5 text-xs"
								>
									{t("common.confirm")}
								</Button>
							</div>
						) : (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								onClick={() => {
									setConfirmDeleteFile(backup.fileName)
								}}
								className="h-7 rounded-lg text-xs text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
							>
								<Trash2 className="size-3" />
								<span>{t("common.delete")}</span>
							</Button>
						)}
					</div>
				)
			})}
		</div>
	)
}

interface WorldBackupsPanelProps {
	instanceId: string
	folderName: string
}

const WorldBackupsPanel = ({ instanceId, folderName }: WorldBackupsPanelProps) => {
	const { t } = useTranslation()
	const backupMutation = useBackupWorld()

	return (
		<div className="flex flex-col gap-2.5 border-t border-border/70 pt-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-xs font-medium text-foreground">
					{t("instanceDetail.worlds.backups")}
				</span>
				<Button
					type="button"
					variant="outline"
					size="xs"
					disabled={backupMutation.isPending}
					onClick={() => {
						backupMutation.mutate(
							{ instanceId, folderName },
							{
								onError: (err) => {
									toast.error(t("instanceDetail.worlds.createBackupError"), {
										description: getApiErrorMessage(
											err,
											t("instanceDetail.worlds.createBackupError"),
										),
									})
								},
							},
						)
					}}
					className="h-7 rounded-lg text-xs"
				>
					<Archive className="size-3" />
					<span>
						{backupMutation.isPending
							? t("instanceDetail.worlds.creatingBackup")
							: t("instanceDetail.worlds.createBackup")}
					</span>
				</Button>
			</div>

			<WorldBackupsList instanceId={instanceId} folderName={folderName} />
		</div>
	)
}

export default WorldBackupsPanel
