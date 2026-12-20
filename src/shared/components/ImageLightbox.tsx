import { ChevronLeft, ChevronRight, X } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/shared/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog"

interface ImageLightboxProps {
	url: string | null
	alt: string
	index: number
	count: number
	disabledKeyboard?: boolean
	header?: ReactNode
	actions?: ReactNode
	footer?: ReactNode
	onClose: () => void
	onPrevious: () => void
	onNext: () => void
}

const ImageLightbox = ({
	url,
	alt,
	index,
	count,
	disabledKeyboard = false,
	header,
	actions,
	footer,
	onClose,
	onPrevious,
	onNext,
}: ImageLightboxProps) => {
	const { t } = useTranslation()

	const [attempt, setAttempt] = useState(0)
	const [failedUrl, setFailedUrl] = useState<string | null>(null)
	const [loadedImage, setLoadedImage] = useState("")

	useEffect(() => {
		if (!url || disabledKeyboard) {
			return
		}
		const handleKey = (event: KeyboardEvent) => {
			if (event.key === "ArrowLeft" && count > 1) {
				event.preventDefault()
				onPrevious()
			}
			if (event.key === "ArrowRight" && count > 1) {
				event.preventDefault()
				onNext()
			}
		}
		window.addEventListener("keydown", handleKey)
		return () => {
			window.removeEventListener("keydown", handleKey)
		}
	}, [url, disabledKeyboard, count, onPrevious, onNext])

	const failed = failedUrl === url && url !== null
	const imageKey = `${url}:${attempt}`
	const loading = url !== null && !failed && loadedImage !== imageKey

	return (
		<Dialog
			open={url !== null}
			onOpenChange={(open) => {
				if (!open && !disabledKeyboard) {
					onClose()
				}
			}}
		>
			<DialogContent
				fullScreenBelowTitlebar
				showCloseButton={false}
				className="bg-black/90 text-white"
			>
				<div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
					<div className="flex min-w-0 items-center gap-2">
						<DialogTitle className="min-w-0 truncate text-xs font-semibold text-white">
							{header ?? alt}
						</DialogTitle>
						{index >= 0 && count > 0 ? (
							<span className="shrink-0 font-mono text-[11px] text-white/60 tabular-nums">
								{index + 1} / {count}
							</span>
						) : null}
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						{actions}
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							disabled={disabledKeyboard}
							aria-label={t("screenshots.closeLightboxAria")}
							onClick={onClose}
							className="cursor-pointer rounded-xl text-white/80 hover:bg-white/12 hover:text-white"
						>
							<X className="size-4" />
						</Button>
					</div>
				</div>
				<div className="relative flex min-h-0 flex-1 items-center justify-center px-12 py-4 sm:px-16 sm:py-8">
					<button
						type="button"
						aria-label={t("screenshots.dismissPreviewAria")}
						disabled={disabledKeyboard}
						onClick={onClose}
						className="absolute inset-0 cursor-default"
					/>
					{count > 1 ? (
						<Button
							type="button"
							variant="secondary"
							size="icon"
							disabled={disabledKeyboard}
							aria-label={t("screenshots.previousAria")}
							onClick={onPrevious}
							className="absolute top-1/2 left-3 z-20 -translate-y-1/2 rounded-full border border-white/15 bg-black/60 text-white hover:bg-black/80 sm:left-5"
						>
							<ChevronLeft className="size-5" />
						</Button>
					) : null}
					{loading ? (
						<span role="status" className="absolute text-white/70">
							{t("common.loading", { defaultValue: "Loading…" })}
						</span>
					) : null}
					{url && !failed ? (
						<img
							key={imageKey}
							src={url}
							alt={alt}
							decoding="async"
							onError={() => {
								setFailedUrl(url)
							}}
							onLoad={() => {
								setLoadedImage(imageKey)
							}}
							className="relative z-10 max-h-full max-w-full object-contain shadow-2xl"
						/>
					) : null}
					{failed ? (
						<Button
							className="relative z-10"
							variant="secondary"
							onClick={() => {
								setFailedUrl(null)
								setAttempt((previous) => {
									return previous + 1
								})
							}}
						>
							{t("common.retry", { defaultValue: "Retry" })}
						</Button>
					) : null}
					{count > 1 ? (
						<Button
							type="button"
							variant="secondary"
							size="icon"
							disabled={disabledKeyboard}
							aria-label={t("screenshots.nextAria")}
							onClick={onNext}
							className="absolute top-1/2 right-3 z-20 -translate-y-1/2 rounded-full border border-white/15 bg-black/60 text-white hover:bg-black/80 sm:right-5"
						>
							<ChevronRight className="size-5" />
						</Button>
					) : null}
				</div>
				<div className="flex items-center justify-center border-t border-white/10 px-4 py-2.5 text-[11px] text-white/70 tabular-nums">
					{footer}
				</div>
			</DialogContent>
		</Dialog>
	)
}

export default ImageLightbox
