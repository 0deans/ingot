import { User } from "lucide-react"
import { memo, useEffect, useState } from "react"
import { useSkinDataUrl } from "@/features/skins/api/skinsApi"
import { cn } from "@/shared/lib/utils"

const MAX_PREVIEW_CACHE_ENTRIES = 200
const previewCache = new Map<string, string>()

const setCachedPreview = (key: string, value: string) => {
	if (previewCache.size >= MAX_PREVIEW_CACHE_ENTRIES) {
		const oldestKey = previewCache.keys().next().value
		if (oldestKey !== undefined) {
			previewCache.delete(oldestKey)
		}
	}
	previewCache.set(key, value)
}

const renderFrontSkinDataUrl = (image: HTMLImageElement, isSlim: boolean): string | null => {
	const scale = Math.max(1, Math.floor(image.width / 64))
	const isLegacy = image.height < image.width
	const armWidth = isSlim ? 3 : 4
	const armOffset = isSlim ? 1 : 0

	const canvas = document.createElement("canvas")
	canvas.width = 16 * 4
	canvas.height = 32 * 4
	const ctx = canvas.getContext("2d")
	if (!ctx) {
		return null
	}
	ctx.imageSmoothingEnabled = false

	const drawPart = (
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
	) => {
		ctx.drawImage(
			image,
			sx * scale,
			sy * scale,
			sw * scale,
			sh * scale,
			dx * 4,
			dy * 4,
			dw * 4,
			dh * 4,
		)
	}

	// Base layer: head, torso, right arm, right leg
	drawPart(8, 8, 8, 8, 4, 0, 8, 8)
	drawPart(20, 20, 8, 12, 4, 8, 8, 12)
	drawPart(44, 20, armWidth, 12, armOffset, 8, armWidth, 12)
	drawPart(4, 20, 4, 12, 4, 20, 4, 12)

	if (isLegacy) {
		// Mirror right arm & right leg for 64x32 skins
		drawPart(44, 20, armWidth, 12, 12, 8, armWidth, 12)
		drawPart(4, 20, 4, 12, 8, 20, 4, 12)
	} else {
		// Left arm & left leg
		drawPart(36, 52, armWidth, 12, 12, 8, armWidth, 12)
		drawPart(20, 52, 4, 12, 8, 20, 4, 12)
	}

	// Head hat overlay
	drawPart(40, 8, 8, 8, 4, 0, 8, 8)

	if (!isLegacy) {
		// Body, arms, and legs outer layers
		drawPart(20, 36, 8, 12, 4, 8, 8, 12)
		drawPart(44, 36, armWidth, 12, armOffset, 8, armWidth, 12)
		drawPart(52, 52, armWidth, 12, 12, 8, armWidth, 12)
		drawPart(4, 36, 4, 12, 4, 20, 4, 12)
		drawPart(4, 52, 4, 12, 8, 20, 4, 12)
	}

	return canvas.toDataURL("image/png")
}

interface SkinPreviewCanvasProps {
	skinUrl: string
	isSlim: boolean
	alt: string
	className?: string
}

const SkinPreviewCanvas = ({ skinUrl, isSlim, alt, className }: SkinPreviewCanvasProps) => {
	const isDirectDataUrl = skinUrl.startsWith("data:")
	const { data: fetchedDataUrl } = useSkinDataUrl(isDirectDataUrl ? "" : skinUrl)
	const resolvedDataUrl = isDirectDataUrl ? skinUrl : (fetchedDataUrl ?? "")
	const cacheKey = `${resolvedDataUrl}:${isSlim ? "slim" : "classic"}`

	const [rendered, setRendered] = useState<{ key: string; url: string | null }>(() => {
		const cached = resolvedDataUrl.length > 0 ? (previewCache.get(cacheKey) ?? null) : null
		return { key: cacheKey, url: cached }
	})

	useEffect(() => {
		if (resolvedDataUrl.length === 0) {
			return
		}
		const cached = previewCache.get(cacheKey)
		if (cached) {
			return
		}

		let cancelled = false
		const image = new Image()
		image.onload = () => {
			if (cancelled) {
				return
			}
			const preview = renderFrontSkinDataUrl(image, isSlim)
			if (preview) {
				setCachedPreview(cacheKey, preview)
			}
			setRendered({ key: cacheKey, url: preview })
		}
		image.onerror = () => {
			if (!cancelled) {
				setRendered({ key: cacheKey, url: null })
			}
		}
		image.src = resolvedDataUrl

		return () => {
			cancelled = true
		}
	}, [cacheKey, isSlim, resolvedDataUrl])

	const cachedUrl = resolvedDataUrl.length > 0 ? (previewCache.get(cacheKey) ?? null) : null
	const previewUrl = cachedUrl ?? (rendered.key === cacheKey ? rendered.url : null)

	if (!previewUrl) {
		return (
			<div className={cn("flex items-center justify-center text-muted-foreground/35", className)}>
				<User className="size-8" />
			</div>
		)
	}

	return (
		<img
			src={previewUrl}
			alt={alt}
			className={cn("h-full w-auto object-contain [image-rendering:pixelated]", className)}
		/>
	)
}

SkinPreviewCanvas.displayName = "SkinPreviewCanvas"

export default memo(SkinPreviewCanvas)
