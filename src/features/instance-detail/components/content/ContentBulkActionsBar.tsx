import { CheckCircle2, PowerOff, Trash2 } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
	useDeleteContent,
	useSetContentEnabledBulk,
} from "@/features/instance-detail/api/instanceContentApi"
import { useInstanceContentContext } from "@/features/instance-detail/components/content/InstanceContentContext"
import { useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

const ContentBulkActionsBar = () => {
	const { t } = useTranslation()
	const { scope, list, selection } = useInstanceContentContext()
	const isRunning = useIsInstanceRunning(scope.instanceId)
	const setEnabledBulkMutation = useSetContentEnabledBulk()
	const deleteBulkMutation = useDeleteContent()

	const selectedCount = selection.selectedFiles.size
	const hasSelection = selectedCount > 0

	const [prevHasSelection, setPrevHasSelection] = useState(hasSelection)
	const [prevCategory, setPrevCategory] = useState(scope.category)
	const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)

	if (prevHasSelection !== hasSelection) {
		setPrevHasSelection(hasSelection)
		if (!hasSelection) {
			setConfirmBulkDelete(false)
		}
	}

	if (prevCategory !== scope.category) {
		setPrevCategory(scope.category)
		if (confirmBulkDelete) {
			setConfirmBulkDelete(false)
		}
	}

	const handleClearClick = () => {
		setConfirmBulkDelete(false)
		selection.clearSelection()
	}

	const handleBulkEnable = (enabled: boolean) => {
		if (list.isPlaceholderData) {
			return
		}
		const fileNames = Array.from(selection.selectedFiles)
		if (fileNames.length === 0) {
			return
		}
		setEnabledBulkMutation.mutate(
			{
				instanceId: scope.instanceId,
				category: scope.category,
				fileNames,
				enabled,
			},
			{
				onSuccess: () => {
					selection.clearSelection()
				},
				onError: (err) => {
					toast.error(t("instanceDetail.content.toggleError"), {
						description: getApiErrorMessage(err, t("instanceDetail.content.toggleError")),
					})
				},
			},
		)
	}

	const handleBulkDelete = () => {
		if (list.isPlaceholderData) {
			return
		}
		const fileNames = Array.from(selection.selectedFiles)
		if (fileNames.length === 0) {
			return
		}
		deleteBulkMutation.mutate(
			{
				instanceId: scope.instanceId,
				category: scope.category,
				fileNames,
			},
			{
				onSuccess: () => {
					setConfirmBulkDelete(false)
					selection.clearSelection()
				},
				onError: (err) => {
					toast.error(t("instanceDetail.content.deleteError"), {
						description: getApiErrorMessage(err, t("instanceDetail.content.deleteError")),
					})
				},
			},
		)
	}

	return (
		<AnimatedCollapse show={hasSelection} innerClassName="pt-3.5">
			<div className="flex flex-col gap-2 rounded-2xl border border-border bg-card px-3.5 py-2.5 text-xs @lg:flex-row @lg:items-center @lg:justify-between">
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-semibold whitespace-nowrap text-foreground">
						{t("instanceDetail.content.selectedCount", {
							count: selectedCount,
						})}
					</span>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={selection.selectAllVisible}
						className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
					>
						{t("common.selectAll")}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={handleClearClick}
						className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
					>
						{t("common.clear")}
					</Button>
				</div>

				<div className="flex flex-wrap items-center gap-1.5 @lg:gap-2">
					<Button
						type="button"
						variant="secondary"
						size="xs"
						title={t("common.enable")}
						disabled={isRunning || list.isPlaceholderData || setEnabledBulkMutation.isPending}
						onClick={() => {
							handleBulkEnable(true)
						}}
						className="h-8 min-w-fit flex-1 rounded-lg px-2 text-xs @lg:h-7 @lg:flex-none @lg:px-2.5"
					>
						<CheckCircle2 className="hidden size-3.5 shrink-0 text-primary @md:block" />
						<span className="truncate">{t("common.enable")}</span>
					</Button>
					<Button
						type="button"
						variant="secondary"
						size="xs"
						title={t("common.disable")}
						disabled={isRunning || list.isPlaceholderData || setEnabledBulkMutation.isPending}
						onClick={() => {
							handleBulkEnable(false)
						}}
						className="h-8 min-w-fit flex-1 rounded-lg px-2 text-xs @lg:h-7 @lg:flex-none @lg:px-2.5"
					>
						<PowerOff className="hidden size-3.5 shrink-0 @md:block" />
						<span className="truncate">{t("common.disable")}</span>
					</Button>
					{confirmBulkDelete ? (
						<div className="flex w-full flex-wrap items-center gap-1.5 @lg:w-auto">
							<Button
								type="button"
								variant="destructive"
								size="xs"
								disabled={list.isPlaceholderData || deleteBulkMutation.isPending}
								onClick={handleBulkDelete}
								className="h-7 min-w-0 flex-1 rounded-lg px-2.5 text-xs @lg:flex-none"
							>
								<Trash2 className="size-3.5 shrink-0" />
								<span className="truncate">{t("common.confirmDelete")}</span>
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="xs"
								onClick={() => {
									setConfirmBulkDelete(false)
								}}
								className="h-7 rounded-lg px-2 text-xs"
							>
								{t("common.cancel")}
							</Button>
						</div>
					) : (
						<Button
							type="button"
							variant="destructive"
							size="xs"
							title={t("common.delete")}
							disabled={isRunning || list.isPlaceholderData}
							onClick={() => {
								setConfirmBulkDelete(true)
							}}
							className="h-8 min-w-fit flex-1 rounded-lg px-2 text-xs @lg:h-7 @lg:flex-none @lg:px-2.5"
						>
							<Trash2 className="hidden size-3.5 shrink-0 @md:block" />
							<span className="truncate">{t("common.delete")}</span>
						</Button>
					)}
				</div>
			</div>
		</AnimatedCollapse>
	)
}

export default ContentBulkActionsBar
