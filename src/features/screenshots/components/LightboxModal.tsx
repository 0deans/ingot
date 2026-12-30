import { convertFileSrc } from "@tauri-apps/api/core"
import { Copy, FolderOpen, HardDrive, Trash2 } from "lucide-react"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import type { ScreenshotInfo } from "@/bindings"
import { useRevealScreenshotFile } from "@/features/screenshots/api/screenshotsApi"
import { useCopyScreenshotImage } from "@/features/screenshots/hooks/useCopyScreenshotImage"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ImageLightbox from "@/shared/components/ImageLightbox"
import { formatBytes, formatDateTime } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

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
	const locale = useAppLocale()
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
		<span className="flex min-w-0 flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
			<span className="inline-flex max-w-full shrink-0 items-center gap-1 rounded-md border bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
				<HardDrive className="size-3 shrink-0" />
				<span title={screenshot.instanceName} className="max-w-44 truncate">
					{screenshot.instanceName}
				</span>
			</span>
			<span title={screenshot.fileName} className="max-w-full truncate">
				{screenshot.fileName}
			</span>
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
					className="rounded-xl"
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
					className="rounded-xl"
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
				className="rounded-xl text-destructive hover:bg-destructive/10 hover:text-destructive"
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
					? t("common.metaPair", {
							first: formatBytes(screenshot.fileSizeBytes, locale, t),
							second: formatDateTime(screenshot.modifiedAt || screenshot.createdAt, locale, {
								year: "numeric",
								month: "short",
								day: "numeric",
								hour: "2-digit",
								minute: "2-digit",
							}),
						})
					: null
			}
			onClose={onClose}
			onPrevious={onPrevious}
			onNext={onNext}
		/>
	)
}

export default LightboxModal
