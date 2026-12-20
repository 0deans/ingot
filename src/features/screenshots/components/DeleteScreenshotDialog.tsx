import { convertFileSrc } from "@tauri-apps/api/core"
import { Loader2, Trash2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ScreenshotInfo } from "@/bindings"
import { useDeleteScreenshot } from "@/features/screenshots/api/screenshotsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import { toast } from "@/shared/ui/sonner"

interface DeleteScreenshotDialogProps {
	screenshot: ScreenshotInfo | null
	onOpenChange: (open: boolean) => void
	onDeleted: (deletedId: string) => void
}

const DeleteScreenshotDialog = ({
	screenshot,
	onOpenChange,
	onDeleted,
}: DeleteScreenshotDialogProps) => {
	const { t } = useTranslation()
	const deleteMutation = useDeleteScreenshot()

	const handleConfirm = () => {
		if (!screenshot) {
			return
		}
		const deletedId = screenshot.id
		deleteMutation.mutate(
			{ instanceId: screenshot.instanceId, fileName: screenshot.fileName },
			{
				onSuccess: () => {
					toast.success(t("screenshots.actions.deleteSuccess"))
					onDeleted(deletedId)
					onOpenChange(false)
				},
				onError: (err) => {
					toast.error(t("screenshots.actions.deleteError"), {
						description: getApiErrorMessage(err, t("screenshots.actions.deleteError")),
					})
				},
			},
		)
	}

	return (
		<Dialog open={screenshot !== null} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("screenshots.deleteDialog.title")}</DialogTitle>
					<DialogDescription>
						{screenshot
							? t("screenshots.deleteDialog.description", { fileName: screenshot.fileName })
							: ""}
					</DialogDescription>
				</DialogHeader>

				{screenshot ? (
					<div className="overflow-hidden border border-border bg-foreground/4">
						<img
							src={convertFileSrc(screenshot.thumbnailPath ?? screenshot.filePath)}
							alt={screenshot.fileName}
							decoding="async"
							className="aspect-video w-full object-cover"
						/>
					</div>
				) : null}

				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={deleteMutation.isPending}
						onClick={() => {
							onOpenChange(false)
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						variant="destructive"
						size="sm"
						disabled={deleteMutation.isPending}
						onClick={handleConfirm}
						className="cursor-pointer rounded-xl text-xs"
					>
						{deleteMutation.isPending ? (
							<Loader2 className="size-3.5 shrink-0 animate-spin" />
						) : (
							<Trash2 className="size-3.5 shrink-0" />
						)}
						<span>
							{deleteMutation.isPending
								? t("screenshots.deleteDialog.deleting")
								: t("screenshots.deleteDialog.confirm")}
						</span>
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

export default DeleteScreenshotDialog
