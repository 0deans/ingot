import { Archive, Clock, Download, FolderOpen, MoreHorizontal, RotateCcw } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { WorldDimension, WorldSummary } from "@/bindings"
import { useBackupWorld, useExportWorld, useOpenWorldFolder } from "@/features/worlds/api/worldsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import { toast } from "@/shared/ui/sonner"

interface WorldCardActionsMenuProps {
	world: WorldSummary
	isRunning: boolean
	onViewBackups: (world: WorldSummary) => void
	onResetDimension: (world: WorldSummary, dimension: WorldDimension) => void
}

const WorldCardActionsMenu = ({
	world,
	isRunning,
	onViewBackups,
	onResetDimension,
}: WorldCardActionsMenuProps) => {
	const { t } = useTranslation()
	const openFolderMutation = useOpenWorldFolder()
	const backupMutation = useBackupWorld()
	const exportMutation = useExportWorld()
	const isAndroid = isAndroidApp()

	const handleOpenFolder = () => {
		openFolderMutation.mutate(
			{ instanceId: world.instanceId, folderName: world.folderName },
			{
				onError: (err) => {
					toast.error(t("worlds.actions.openFolderError"), {
						description: getApiErrorMessage(err, t("worlds.actions.openFolderError")),
					})
				},
			},
		)
	}

	const handleCreateBackup = () => {
		backupMutation.mutate(
			{ instanceId: world.instanceId, folderName: world.folderName },
			{
				onSuccess: () => {
					toast.success(t("worlds.actions.backupSuccess"))
				},
				onError: (err) => {
					toast.error(t("worlds.actions.backupError"), {
						description: getApiErrorMessage(err, t("worlds.actions.backupError")),
					})
				},
			},
		)
	}

	const handleExport = () => {
		exportMutation.mutate(
			{ instanceId: world.instanceId, folderName: world.folderName, dest: null },
			{
				onSuccess: (exportedPath) => {
					if (isAndroid) {
						window.IngotHost?.shareFile?.(
							exportedPath,
							"application/zip",
							`${world.displayName}.zip`,
						)
					}
					toast.success(t("worlds.actions.exportSuccess"))
				},
				onError: (err) => {
					toast.error(t("worlds.actions.exportError"), {
						description: getApiErrorMessage(err, t("worlds.actions.exportError")),
					})
				},
			},
		)
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={t("worlds.actions.moreAria")}
						className="shrink-0 cursor-pointer rounded-lg text-muted-foreground hover:text-foreground"
					/>
				}
			>
				<MoreHorizontal className="size-4" />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="w-max max-w-[min(20rem,var(--available-width))] min-w-48"
			>
				{!isAndroid ? (
					<DropdownMenuItem onClick={handleOpenFolder}>
						<FolderOpen className="size-3.5" />
						<span>{t("worlds.actions.openFolder")}</span>
					</DropdownMenuItem>
				) : null}
				<DropdownMenuItem
					disabled={isRunning || backupMutation.isPending}
					onClick={handleCreateBackup}
				>
					<Archive className="size-3.5" />
					<span>{t("worlds.actions.createBackup")}</span>
				</DropdownMenuItem>
				<DropdownMenuItem disabled={isRunning || exportMutation.isPending} onClick={handleExport}>
					<Download className="size-3.5" />
					<span>{t("worlds.actions.exportZip")}</span>
				</DropdownMenuItem>
				<DropdownMenuItem
					onClick={() => {
						onViewBackups(world)
					}}
				>
					<Clock className="size-3.5" />
					<span>{t("worlds.actions.viewBackups")}</span>
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem
					disabled={isRunning || !world.hasNether}
					onClick={() => {
						onResetDimension(world, "nether")
					}}
				>
					<RotateCcw className="size-3.5" />
					<span>{t("worlds.actions.resetNether")}</span>
				</DropdownMenuItem>
				<DropdownMenuItem
					disabled={isRunning || !world.hasTheEnd}
					onClick={() => {
						onResetDimension(world, "the-end")
					}}
				>
					<RotateCcw className="size-3.5" />
					<span>{t("worlds.actions.resetTheEnd")}</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

export default WorldCardActionsMenu
