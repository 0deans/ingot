import { convertFileSrc } from "@tauri-apps/api/core"
import { Copy, FolderOpen, HardDrive, Trash2 } from "lucide-react"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import type { ScreenshotInfo } from "@/bindings"
import { useRevealScreenshotFile } from "@/features/screenshots/api/screenshotsApi"
import { useCopyScreenshotImage } from "@/features/screenshots/hooks/useCopyScreenshotImage"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ImageLightbox from "@/shared/components/ImageLightbox"
import { formatBytes } from "@/shared/lib/formatBytes"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

const DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
	year: "numeric",
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
})

interface LightboxModalProps {
	screenshot: ScreenshotInfo | null
	currentIndex: number
	totalCount: number
	disabledKeyboard: boolean
	onClose: () => void
	onPrevious: () => void
	onNext: () => void
	onRequestDelete: (screenshot: ScreenshotInfo) => void
}

const LightboxModal = ({
	screenshot,
	currentIndex,
	totalCount,
	disabledKeyboard,
	onClose,
	onPrevious,
	onNext,
	onRequestDelete,
}: LightboxModalProps) => {
	const { t } = useTranslation()
	const reveal = useRevealScreenshotFile()
	const copy = useCopyScreenshotImage()
	const isAndroid = isAndroidApp()

	useEffect(() => {
		if (!screenshot || disabledKeyboard) {
			return
		}
		const handleDelete = (event: KeyboardEvent) => {
			if (event.key === "Delete") {
				onRequestDelete(screenshot)
			}
		}
		window.addEventListener("keydown", handleDelete)
		return () => {
			window.removeEventListener("keydown", handleDelete)
		}
	}, [screenshot, disabledKeyboard, onRequestDelete])

	const header = screenshot ? (
		<span className="flex min-w-0 items-center gap-2">
			<span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/15 bg-white/8 px-2 py-0.5 text-[11px] font-medium text-white/90">
				<HardDrive className="size-3 shrink-0" />
				<span className="max-w-44 truncate">{screenshot.instanceName}</span>
			</span>
			<span className="truncate">{screenshot.fileName}</span>
		</span>
	) : undefined

	const actions = screenshot ? (
		<>
			{!isAndroid ? (
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					disabled={copy.isPending || disabledKeyboard}
					aria-label={t("screenshots.actions.copyImage")}
					onClick={() => {
						copy.mutate(screenshot.filePath)
					}}
					className="rounded-xl text-white/80 hover:bg-white/12 hover:text-white"
				>
					<Copy className="size-4" />
				</Button>
			) : null}
			{!isAndroid ? (
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					disabled={disabledKeyboard}
					aria-label={t("screenshots.actions.revealInFolder")}
					onClick={() => {
						reveal.mutate(screenshot.filePath, {
							onError: (error) => {
								toast.error(t("screenshots.actions.revealError"), {
									description: getApiErrorMessage(error, t("screenshots.actions.revealError")),
								})
							},
						})
					}}
					className="rounded-xl text-white/80 hover:bg-white/12 hover:text-white"
				>
					<FolderOpen className="size-4" />
				</Button>
			) : null}
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				disabled={disabledKeyboard}
				aria-label={t("screenshots.actions.delete")}
				onClick={() => {
					onRequestDelete(screenshot)
				}}
				className="rounded-xl text-rose-400 hover:bg-rose-500/15 hover:text-rose-300"
			>
				<Trash2 className="size-4" />
			</Button>
		</>
	) : null

	return (
		<ImageLightbox
			url={screenshot ? convertFileSrc(screenshot.filePath) : null}
			alt={screenshot?.fileName ?? ""}
			index={currentIndex}
			count={totalCount}
			disabledKeyboard={disabledKeyboard}
			header={header}
			actions={actions}
			footer={
				screenshot
					? `${formatBytes(screenshot.fileSizeBytes)} · ${DATE_FORMATTER.format(new Date(screenshot.modifiedAt || screenshot.createdAt))}`
					: null
			}
			onClose={onClose}
			onPrevious={onPrevious}
			onNext={onNext}
		/>
	)
}

export default LightboxModal
