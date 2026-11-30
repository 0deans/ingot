import { convertFileSrc } from "@tauri-apps/api/core"
import { Copy, FolderOpen, HardDrive, ImageOff, MoreHorizontal, Trash2 } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { memo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ScreenshotInfo } from "@/bindings"
import { formatRelativeTimestamp } from "@/features/play/instanceModel"
import {
	useRevealScreenshotFile,
	useScreenshotThumbnail,
} from "@/features/screenshots/api/screenshotsApi"
import { useCopyScreenshotImage } from "@/features/screenshots/hooks/useCopyScreenshotImage"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatBytes } from "@/shared/lib/formatBytes"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import { toast } from "@/shared/ui/sonner"

const CARD_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

interface ScreenshotCardProps {
	screenshot: ScreenshotInfo
	onOpenLightbox: (screenshot: ScreenshotInfo) => void
	onRequestDelete: (screenshot: ScreenshotInfo) => void
}

const ScreenshotCard = ({ screenshot, onOpenLightbox, onRequestDelete }: ScreenshotCardProps) => {
	const { t } = useTranslation()
	const revealMutation = useRevealScreenshotFile()
	const copyMutation = useCopyScreenshotImage()
	const thumbnailRequest = {
		instanceId: screenshot.instanceId,
		fileName: screenshot.fileName,
		filePath: screenshot.thumbnailPath ? "" : screenshot.filePath,
		modifiedAt: screenshot.modifiedAt,
	}
	const { data: generatedThumbnail } = useScreenshotThumbnail(thumbnailRequest)

	const [failedUrl, setFailedUrl] = useState<string | null>(null)

	const resolvedPath = screenshot.thumbnailPath ?? generatedThumbnail ?? screenshot.filePath
	const imageUrl = convertFileSrc(resolvedPath)
	const hasError = failedUrl === imageUrl
	const timestampSecs = Math.floor((screenshot.modifiedAt || screenshot.createdAt) / 1000)
	const capturedLabel = formatRelativeTimestamp(timestampSecs)

	const handleReveal = () => {
		revealMutation.mutate(screenshot.filePath, {
			onError: (err) => {
				toast.error(t("screenshots.actions.revealError"), {
					description: getApiErrorMessage(err, t("screenshots.actions.revealError")),
				})
			},
		})
	}

	return (
		<motion.article
			initial={{ opacity: 0, y: 6 }}
			animate={{ opacity: 1, y: 0 }}
			transition={CARD_TRANSITION}
			className="group flex flex-col overflow-hidden rounded-2xl border border-border bg-card/65 transition-colors hover:border-foreground/20 hover:bg-card"
		>
			<button
				type="button"
				aria-label={t("screenshots.openLightboxAria", { title: screenshot.fileName })}
				onClick={() => {
					onOpenLightbox(screenshot)
				}}
				className="relative aspect-video w-full cursor-pointer overflow-hidden border-b border-border bg-foreground/4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				{hasError ? (
					<div className="flex size-full items-center justify-center text-muted-foreground/40">
						<ImageOff className="size-8" />
					</div>
				) : (
					<img
						src={imageUrl}
						alt={screenshot.fileName}
						loading="lazy"
						onError={() => {
							setFailedUrl(imageUrl)
						}}
						className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
					/>
				)}
			</button>

			<div className="flex flex-col gap-1.5 p-3">
				<div className="flex items-center justify-between gap-2">
					<p
						title={screenshot.fileName}
						className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground"
					>
						{screenshot.fileName}
					</p>

					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label={t("screenshots.actions.moreAria")}
									className="shrink-0 cursor-pointer rounded-lg text-muted-foreground hover:text-foreground"
								/>
							}
						>
							<MoreHorizontal className="size-3.5" />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-44">
							<DropdownMenuItem
								disabled={copyMutation.isPending}
								onClick={() => {
									copyMutation.mutate(screenshot.filePath)
								}}
							>
								<Copy className="size-3.5" />
								<span>{t("screenshots.actions.copyImage")}</span>
							</DropdownMenuItem>
							<DropdownMenuItem onClick={handleReveal}>
								<FolderOpen className="size-3.5" />
								<span>{t("screenshots.actions.revealInFolder")}</span>
							</DropdownMenuItem>
							<DropdownMenuItem
								variant="destructive"
								onClick={() => {
									onRequestDelete(screenshot)
								}}
							>
								<Trash2 className="size-3.5" />
								<span>{t("screenshots.actions.delete")}</span>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>

				<div className="flex min-w-0 items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
					<span
						title={screenshot.instanceName}
						className="inline-flex min-w-0 items-center gap-1 rounded-md border border-border/80 bg-foreground/4 px-1.5 py-0.5"
					>
						<HardDrive className="size-2.5 shrink-0" />
						<span className="truncate">{screenshot.instanceName}</span>
					</span>
					<span className="shrink-0 tabular-nums">
						{formatBytes(screenshot.fileSizeBytes)} · {capturedLabel}
					</span>
				</div>
			</div>
		</motion.article>
	)
}

ScreenshotCard.displayName = "ScreenshotCard"

export default memo(ScreenshotCard)
