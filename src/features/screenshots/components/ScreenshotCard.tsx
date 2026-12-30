import { convertFileSrc } from "@tauri-apps/api/core"
import { Copy, FolderOpen, HardDrive, ImageOff, MoreHorizontal, Trash2 } from "lucide-react"
import { memo, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ScreenshotInfo } from "@/bindings"
import { formatRelativeTimestamp } from "@/features/play/instanceModel"
import { useScreenshotThumbnail } from "@/features/screenshots/api/screenshotsApi"
import { formatBytes } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import FileName from "@/shared/ui/file-name"

interface ScreenshotCardProps {
	screenshot: ScreenshotInfo
	isCopying: boolean
	onOpenLightbox: (screenshot: ScreenshotInfo) => void
	onCopyImage: (filePath: string) => void
	onRevealFile: (filePath: string) => void
	onRequestDelete: (screenshot: ScreenshotInfo) => void
}

const supportsIntersectionObserver = typeof IntersectionObserver !== "undefined"

const ScreenshotCard = ({
	screenshot,
	isCopying,
	onOpenLightbox,
	onCopyImage,
	onRevealFile,
	onRequestDelete,
}: ScreenshotCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const isAndroid = isAndroidApp()
	const needsThumbnail = !screenshot.thumbnailPath

	const cardRef = useRef<HTMLElement | null>(null)

	const [isNearViewport, setIsNearViewport] = useState(!supportsIntersectionObserver)
	const [failedUrl, setFailedUrl] = useState<string | null>(null)

	const { data: generatedThumbnail } = useScreenshotThumbnail(
		screenshot.instanceId,
		screenshot.fileName,
		needsThumbnail ? screenshot.filePath : "",
		screenshot.modifiedAt,
		needsThumbnail && isNearViewport,
	)

	useEffect(() => {
		if (!needsThumbnail || isNearViewport || !supportsIntersectionObserver) {
			return
		}
		const element = cardRef.current
		if (!element) {
			return
		}
		const observer = new IntersectionObserver(
			(entries) => {
				const isVisible = entries.some((entry) => {
					return entry.isIntersecting
				})
				if (isVisible) {
					setIsNearViewport(true)
					observer.disconnect()
				}
			},
			{ rootMargin: "300px" },
		)
		observer.observe(element)
		return () => {
			observer.disconnect()
		}
	}, [isNearViewport, needsThumbnail])

	const resolvedPath = screenshot.thumbnailPath ?? generatedThumbnail ?? null
	const imageUrl = resolvedPath ? convertFileSrc(resolvedPath) : ""
	const hasError = imageUrl.length > 0 && failedUrl === imageUrl
	const timestampSecs = Math.floor((screenshot.modifiedAt || screenshot.createdAt) / 1000)
	const capturedLabel = formatRelativeTimestamp(timestampSecs, t("common.never"), t, locale)

	let previewContent = (
		<img
			src={imageUrl}
			alt={screenshot.fileName}
			loading="lazy"
			decoding="async"
			onError={() => {
				setFailedUrl(imageUrl)
			}}
			className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
		/>
	)
	if (hasError) {
		previewContent = (
			<div className="flex size-full items-center justify-center text-muted-foreground/40">
				<ImageOff className="size-8" />
			</div>
		)
	} else if (imageUrl.length === 0) {
		previewContent = <div className="size-full bg-foreground/6" />
	}

	return (
		<article
			ref={cardRef}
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
				{previewContent}
			</button>

			<div className="flex flex-col gap-1.5 p-3">
				<div className="flex items-center justify-between gap-2">
					<p
						title={screenshot.fileName}
						className="flex min-w-0 flex-1 text-xs font-semibold text-foreground"
					>
						<FileName name={screenshot.fileName} />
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
						<DropdownMenuContent
							align="end"
							className="w-max max-w-[min(20rem,var(--available-width))] min-w-44"
						>
							{!isAndroid ? (
								<DropdownMenuItem
									disabled={isCopying}
									onClick={() => {
										onCopyImage(screenshot.filePath)
									}}
								>
									<Copy className="size-3.5" />
									<span>{t("screenshots.actions.copyImage")}</span>
								</DropdownMenuItem>
							) : null}
							{!isAndroid ? (
								<DropdownMenuItem
									onClick={() => {
										onRevealFile(screenshot.filePath)
									}}
								>
									<FolderOpen className="size-3.5" />
									<span>{t("screenshots.actions.revealInFolder")}</span>
								</DropdownMenuItem>
							) : null}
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

				<div className="flex min-w-0 flex-col gap-1.5 text-[10.5px] text-muted-foreground">
					<span
						title={screenshot.instanceName}
						className="inline-flex w-fit max-w-full min-w-0 items-center gap-1 rounded-md border border-border/80 bg-foreground/4 px-1.5 py-0.5"
					>
						<HardDrive className="size-2.5 shrink-0" />
						<span className="truncate">{screenshot.instanceName}</span>
					</span>
					<span className="truncate whitespace-nowrap tabular-nums">
						{t("common.metaPair", {
							first: formatBytes(screenshot.fileSizeBytes, locale, t),
							second: capturedLabel,
						})}
					</span>
				</div>
			</div>
		</article>
	)
}

ScreenshotCard.displayName = "ScreenshotCard"

export default memo(ScreenshotCard)
