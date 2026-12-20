import { User } from "lucide-react"
import { memo, useEffect, useRef, useState } from "react"
import { useSkinDataUrl } from "@/features/skins/api/skinsApi"
import { cn } from "@/shared/lib/utils"

const drawFrontSkin = (
	canvas: HTMLCanvasElement,
	image: HTMLImageElement,
	isSlim: boolean,
): void => {
	const scale = Math.max(1, Math.floor(image.width / 64))
	const isLegacy = image.height < image.width
	const armWidth = isSlim ? 3 : 4
	const armOffset = isSlim ? 1 : 0

	const ctx = canvas.getContext("2d")
	if (!ctx) {
		return
	}
	ctx.clearRect(0, 0, canvas.width, canvas.height)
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
}

interface SkinPreviewCanvasProps {
	skinUrl: string
	isSlim: boolean
	alt: string
	className?: string
}

const supportsIntersectionObserver = typeof IntersectionObserver !== "undefined"

const SkinPreviewCanvas = ({ skinUrl, isSlim, alt, className }: SkinPreviewCanvasProps) => {
	const isDirectDataUrl = skinUrl.startsWith("data:")

	const containerRef = useRef<HTMLDivElement | null>(null)
	const canvasRef = useRef<HTMLCanvasElement | null>(null)

	const [isNearViewport, setIsNearViewport] = useState(!supportsIntersectionObserver)
	const [readyKey, setReadyKey] = useState<string | null>(null)

	const { data: fetchedDataUrl } = useSkinDataUrl(
		isDirectDataUrl ? "" : skinUrl,
		!isDirectDataUrl && isNearViewport,
	)
	const resolvedDataUrl = isDirectDataUrl ? skinUrl : (fetchedDataUrl ?? "")
	const renderKey = `${resolvedDataUrl}:${isSlim ? "slim" : "classic"}`

	useEffect(() => {
		if (isDirectDataUrl || isNearViewport || !supportsIntersectionObserver) {
			return
		}
		const element = containerRef.current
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
			{ rootMargin: "200px" },
		)
		observer.observe(element)
		return () => {
			observer.disconnect()
		}
	}, [isDirectDataUrl, isNearViewport])

	useEffect(() => {
		const canvas = canvasRef.current
		if (!canvas || resolvedDataUrl.length === 0) {
			return
		}

		let cancelled = false
		const image = new Image()
		image.onload = () => {
			if (cancelled || canvasRef.current !== canvas) {
				return
			}
			drawFrontSkin(canvas, image, isSlim)
			setReadyKey(renderKey)
		}
		image.onerror = () => {
			if (!cancelled) {
				setReadyKey(null)
			}
		}
		image.src = resolvedDataUrl

		return () => {
			cancelled = true
			image.onload = null
			image.onerror = null
		}
	}, [isSlim, renderKey, resolvedDataUrl])

	const isReady = readyKey === renderKey

	return (
		<div ref={containerRef} className={cn("relative flex items-center justify-center", className)}>
			{!isReady ? <User className="size-8 text-muted-foreground/35" aria-hidden="true" /> : null}
			<canvas
				ref={canvasRef}
				width={64}
				height={128}
				role="img"
				aria-label={alt}
				className={cn(
					"h-full w-auto object-contain [image-rendering:pixelated]",
					!isReady && "hidden",
				)}
			/>
		</div>
	)
}

SkinPreviewCanvas.displayName = "SkinPreviewCanvas"

export default memo(SkinPreviewCanvas)
