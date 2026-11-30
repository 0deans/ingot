import { convertFileSrc } from "@tauri-apps/api/core"
import { ChevronLeft, ChevronRight, Copy, FolderOpen, HardDrive, Trash2, X } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"
import { useEffect } from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"
import type { ScreenshotInfo } from "@/bindings"
import { useRevealScreenshotFile } from "@/features/screenshots/api/screenshotsApi"
import { useCopyScreenshotImage } from "@/features/screenshots/hooks/useCopyScreenshotImage"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatBytes } from "@/shared/lib/formatBytes"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

const LIGHTBOX_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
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
	const revealMutation = useRevealScreenshotFile()
	const copyMutation = useCopyScreenshotImage()

	useEffect(() => {
		if (!screenshot || disabledKeyboard) {
			return
		}

		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				onClose()
			} else if (event.key === "ArrowLeft" && totalCount > 1) {
				onPrevious()
			} else if (event.key === "ArrowRight" && totalCount > 1) {
				onNext()
			} else if (event.key === "Delete") {
				onRequestDelete(screenshot)
			}
		}

		window.addEventListener("keydown", handleKeyDown)
		return () => {
			window.removeEventListener("keydown", handleKeyDown)
		}
	}, [disabledKeyboard, onClose, onNext, onPrevious, onRequestDelete, screenshot, totalCount])

	const handleReveal = () => {
		if (!screenshot) {
			return
		}
		revealMutation.mutate(screenshot.filePath, {
			onError: (err) => {
				toast.error(t("screenshots.actions.revealError"), {
					description: getApiErrorMessage(err, t("screenshots.actions.revealError")),
				})
			},
		})
	}

	const handleCopy = () => {
		if (!screenshot) {
			return
		}
		copyMutation.mutate(screenshot.filePath)
	}

	return createPortal(
		<AnimatePresence>
			{screenshot ? (
				<motion.div
					initial={{ opacity: 0 }}
					animate={{ opacity: 1 }}
					exit={{ opacity: 0 }}
					className="dialog-below-titlebar fixed inset-x-0 bottom-0 z-39 flex flex-col bg-black/88 backdrop-blur-md"
				>
					<div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
						<div className="flex min-w-0 items-center gap-2">
							<span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/15 bg-white/8 px-2 py-0.5 text-[11px] font-medium text-white/90">
								<HardDrive className="size-3 shrink-0" />
								<span className="max-w-44 truncate">{screenshot.instanceName}</span>
							</span>
							<span className="min-w-0 truncate text-xs font-semibold text-white">
								{screenshot.fileName}
							</span>
							{currentIndex >= 0 && totalCount > 0 ? (
								<span className="shrink-0 font-mono text-[11px] text-white/60 tabular-nums">
									{currentIndex + 1} / {totalCount}
								</span>
							) : null}
						</div>

						<div className="flex shrink-0 items-center gap-1.5">
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								disabled={copyMutation.isPending}
								aria-label={t("screenshots.actions.copyImage")}
								onClick={handleCopy}
								className="cursor-pointer rounded-xl text-white/80 hover:bg-white/12 hover:text-white"
							>
								<Copy className="size-4" />
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label={t("screenshots.actions.revealInFolder")}
								onClick={handleReveal}
								className="cursor-pointer rounded-xl text-white/80 hover:bg-white/12 hover:text-white"
							>
								<FolderOpen className="size-4" />
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label={t("screenshots.actions.delete")}
								onClick={() => {
									onRequestDelete(screenshot)
								}}
								className="cursor-pointer rounded-xl text-rose-400 hover:bg-rose-500/15 hover:text-rose-300"
							>
								<Trash2 className="size-4" />
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label={t("screenshots.closeLightboxAria")}
								onClick={onClose}
								className="cursor-pointer rounded-xl text-white/80 hover:bg-white/12 hover:text-white"
							>
								<X className="size-4" />
							</Button>
						</div>
					</div>

					<div className="relative flex min-h-0 flex-1 items-center justify-center px-16 py-4 sm:px-20 sm:py-8">
						<button
							type="button"
							aria-label={t("screenshots.dismissPreviewAria")}
							onClick={onClose}
							className="absolute inset-0 cursor-default"
						/>

						{totalCount > 1 ? (
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label={t("screenshots.previousAria")}
								onClick={onPrevious}
								className="absolute top-1/2 left-3 z-20 -translate-y-1/2 cursor-pointer rounded-full border border-white/15 bg-black/60 text-white hover:bg-black/80 sm:left-5"
							>
								<ChevronLeft className="size-5" />
							</Button>
						) : null}

						<img
							src={convertFileSrc(screenshot.filePath)}
							alt={screenshot.fileName}
							className="relative z-10 max-h-full max-w-full rounded-none object-contain shadow-2xl"
						/>

						{totalCount > 1 ? (
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label={t("screenshots.nextAria")}
								onClick={onNext}
								className="absolute top-1/2 right-3 z-20 -translate-y-1/2 cursor-pointer rounded-full border border-white/15 bg-black/60 text-white hover:bg-black/80 sm:right-5"
							>
								<ChevronRight className="size-5" />
							</Button>
						) : null}
					</div>

					<div className="flex items-center justify-center border-t border-white/10 px-4 py-2.5 text-[11px] text-white/70 tabular-nums">
						<span>
							{formatBytes(screenshot.fileSizeBytes)} ·{" "}
							{LIGHTBOX_DATE_FORMATTER.format(
								new Date(screenshot.modifiedAt || screenshot.createdAt),
							)}
						</span>
					</div>
				</motion.div>
			) : null}
		</AnimatePresence>,
		document.body,
	)
}

export default LightboxModal
