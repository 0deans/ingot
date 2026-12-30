import { Download, Layers, Loader2, RefreshCw, RotateCcw, User } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { IdleAnimation, RunningAnimation, SkinViewer, WalkingAnimation } from "skinview3d"
import { useSaveSkinToDownloads, useSkinDataUrl } from "@/features/skins/api/skinsApi"
import type { SkinArmModel } from "@/features/skins/skinsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"
import { Switch } from "@/shared/ui/switch"

type ViewerAnimationMode = "idle" | "walk" | "run" | "pause"

interface SkinViewer3DProps {
	skinUrl: string | null
	skinTitle: string
	armModel: SkinArmModel
	allowModelToggle: boolean
	downloadUsername: string
	onArmModelChange: (nextModel: SkinArmModel) => void
}

const supportsIntersectionObserver = typeof IntersectionObserver !== "undefined"

const SkinViewer3D = ({
	skinUrl,
	skinTitle,
	armModel,
	allowModelToggle,
	downloadUsername,
	onArmModelChange,
}: SkinViewer3DProps) => {
	const { t } = useTranslation()
	const isDirectDataUrl = skinUrl ? skinUrl.startsWith("data:") : false
	const { data: fetchedDataUrl, isLoading: isLoadingTexture } = useSkinDataUrl(
		skinUrl && !isDirectDataUrl ? skinUrl : "",
	)
	const saveMutation = useSaveSkinToDownloads()

	const containerRef = useRef<HTMLDivElement | null>(null)
	const canvasRef = useRef<HTMLCanvasElement | null>(null)
	const viewerRef = useRef<SkinViewer | null>(null)
	const loadedTextureRef = useRef<string>("")

	const [viewerReady, setViewerReady] = useState(false)
	const [isInViewport, setIsInViewport] = useState(!supportsIntersectionObserver)
	const [isDocumentHidden, setIsDocumentHidden] = useState(() => {
		return typeof document !== "undefined" && document.hidden
	})
	const [animationMode, setAnimationMode] = useState<ViewerAnimationMode>("idle")
	const [showOuterLayer, setShowOuterLayer] = useState(true)
	const [autoRotate, setAutoRotate] = useState(true)

	const resolvedTexture = isDirectDataUrl ? (skinUrl ?? "") : (fetchedDataUrl ?? "")

	const animationOptions = useMemo<SegmentedOption<ViewerAnimationMode>[]>(() => {
		return [
			{ value: "idle", label: t("skins.viewer.idle") },
			{ value: "walk", label: t("skins.viewer.walk") },
			{ value: "run", label: t("skins.viewer.run") },
			{ value: "pause", label: t("skins.viewer.pause") },
		]
	}, [t])

	const modelOptions = useMemo<SegmentedOption<SkinArmModel>[]>(() => {
		return [
			{ value: "classic", label: t("skins.classic4px") },
			{ value: "slim", label: t("skins.slim3px") },
		]
	}, [t])

	const handleResetCamera = useCallback(() => {
		const viewer = viewerRef.current
		if (!viewer) {
			return
		}
		viewer.resetCameraPose()
	}, [])

	const handleDownload = useCallback(() => {
		if (!skinUrl) {
			return
		}
		saveMutation.mutate(
			{ username: downloadUsername || t("skins.defaultFilename"), skinUrl },
			{
				onSuccess: (savedPath) => {
					if (savedPath.length > 0) {
						toast.success(t("skins.viewer.downloadSuccess"))
					}
				},
				onError: (err) => {
					toast.error(t("skins.viewer.downloadError"), {
						description: getApiErrorMessage(err, t("skins.viewer.downloadError")),
					})
				},
			},
		)
	}, [downloadUsername, saveMutation, skinUrl, t])

	useEffect(() => {
		const canvas = canvasRef.current
		const container = containerRef.current
		if (!canvas || !container) {
			return
		}

		let cancelled = false
		let viewer: SkinViewer | null = null
		let rafId: number | null = null
		let observer: ResizeObserver | null = null

		const initFrameId = requestAnimationFrame(() => {
			if (cancelled) {
				return
			}
			const initialWidth = Math.max(180, Math.round(container.clientWidth))
			const initialHeight = Math.max(180, Math.round(container.clientHeight))
			const pixelRatio = isAndroidApp() ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)
			const instance = new SkinViewer({
				canvas,
				width: initialWidth,
				height: initialHeight,
				pixelRatio,
			})
			instance.zoom = 0.85
			instance.autoRotate = true
			instance.autoRotateSpeed = 0.6
			instance.animation = new IdleAnimation()
			instance.renderPaused = true
			viewer = instance
			viewerRef.current = instance
			loadedTextureRef.current = ""
			setViewerReady(true)

			let lastWidth = initialWidth
			let lastHeight = initialHeight

			observer = new ResizeObserver((entries) => {
				const entry = entries[0]
				if (!entry) {
					return
				}
				const nextWidth = Math.max(180, Math.round(entry.contentRect.width))
				const nextHeight = Math.max(180, Math.round(entry.contentRect.height))
				if (nextWidth === lastWidth && nextHeight === lastHeight) {
					return
				}
				lastWidth = nextWidth
				lastHeight = nextHeight
				if (rafId !== null) {
					cancelAnimationFrame(rafId)
				}
				rafId = requestAnimationFrame(() => {
					rafId = null
					instance.setSize(lastWidth, lastHeight)
				})
			})
			observer.observe(container)
		})

		return () => {
			cancelled = true
			cancelAnimationFrame(initFrameId)
			if (rafId !== null) {
				cancelAnimationFrame(rafId)
			}
			observer?.disconnect()
			if (viewer) {
				viewer.dispose()
				viewerRef.current = null
				loadedTextureRef.current = ""
				setViewerReady(false)
			}
		}
	}, [])

	useEffect(() => {
		if (!supportsIntersectionObserver) {
			return
		}
		const container = containerRef.current
		if (!container) {
			return
		}
		const observer = new IntersectionObserver(
			(entries) => {
				const visible = entries.some((entry) => {
					return entry.isIntersecting
				})
				setIsInViewport(visible)
			},
			{ threshold: 0 },
		)
		observer.observe(container)
		return () => {
			observer.disconnect()
		}
	}, [])

	useEffect(() => {
		const handleVisibilityChange = () => {
			setIsDocumentHidden(document.hidden)
		}
		document.addEventListener("visibilitychange", handleVisibilityChange)
		return () => {
			document.removeEventListener("visibilitychange", handleVisibilityChange)
		}
	}, [])

	useEffect(() => {
		const viewer = viewerRef.current
		if (!viewerReady || !viewer) {
			return
		}
		viewer.renderPaused = resolvedTexture.length === 0 || !isInViewport || isDocumentHidden
	}, [isDocumentHidden, isInViewport, resolvedTexture, viewerReady])

	useEffect(() => {
		const viewer = viewerRef.current
		if (!viewerReady || !viewer || resolvedTexture.length === 0) {
			return
		}
		const model = armModel === "slim" ? "slim" : "default"
		if (loadedTextureRef.current === resolvedTexture) {
			viewer.playerObject.skin.modelType = model
			return
		}
		let cancelled = false
		loadedTextureRef.current = resolvedTexture
		Promise.resolve(viewer.loadSkin(resolvedTexture, { model })).catch(() => {
			if (!cancelled && loadedTextureRef.current === resolvedTexture) {
				loadedTextureRef.current = ""
			}
		})
		return () => {
			cancelled = true
		}
	}, [armModel, resolvedTexture, viewerReady])

	useEffect(() => {
		const viewer = viewerRef.current
		if (!viewerReady || !viewer) {
			return
		}
		if (animationMode === "idle") {
			viewer.animation = new IdleAnimation()
		} else if (animationMode === "walk") {
			viewer.animation = new WalkingAnimation()
		} else if (animationMode === "run") {
			viewer.animation = new RunningAnimation()
		} else {
			viewer.animation = null
		}
	}, [animationMode, viewerReady])

	useEffect(() => {
		const viewer = viewerRef.current
		if (!viewerReady || !viewer) {
			return
		}
		viewer.autoRotate = autoRotate
	}, [autoRotate, viewerReady])

	useEffect(() => {
		const viewer = viewerRef.current
		if (!viewerReady || !viewer) {
			return
		}
		const skinObject = viewer.playerObject.skin
		skinObject.head.outerLayer.visible = showOuterLayer
		skinObject.body.outerLayer.visible = showOuterLayer
		skinObject.leftArm.outerLayer.visible = showOuterLayer
		skinObject.rightArm.outerLayer.visible = showOuterLayer
		skinObject.leftLeg.outerLayer.visible = showOuterLayer
		skinObject.rightLeg.outerLayer.visible = showOuterLayer
	}, [showOuterLayer, viewerReady])

	const displayTitle = skinTitle || t("skins.viewer.emptyPreview")

	return (
		<div className="@container/viewer flex flex-col gap-2.5 rounded-2xl border border-border bg-card/65 p-3.5">
			<div className="flex items-center justify-between gap-2">
				<p
					title={displayTitle}
					className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground"
				>
					{displayTitle}
				</p>

				<div className="flex shrink-0 items-center gap-1.5">
					<Button
						type="button"
						variant="outline"
						size="icon-xs"
						aria-label={t("skins.viewer.resetCamera")}
						title={t("skins.viewer.resetCamera")}
						onClick={handleResetCamera}
						className="cursor-pointer rounded-xl"
					>
						<RotateCcw className="size-3" />
					</Button>

					{skinUrl ? (
						<Button
							type="button"
							variant="outline"
							size="icon-xs"
							disabled={saveMutation.isPending}
							onClick={handleDownload}
							aria-label={t("skins.viewer.downloadPng")}
							title={t("skins.viewer.downloadPng")}
							className="cursor-pointer rounded-xl"
						>
							<Download className="size-3" />
						</Button>
					) : null}
				</div>
			</div>

			<div
				ref={containerRef}
				className="relative flex h-48 w-full items-center justify-center overflow-hidden rounded-xl border border-border/80 bg-foreground/3 sm:h-52 lg:h-56"
			>
				<canvas
					ref={canvasRef}
					className={cn(
						"block cursor-grab active:cursor-grabbing",
						resolvedTexture.length === 0 && "opacity-0",
					)}
				/>

				{isLoadingTexture && skinUrl ? (
					<div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted-foreground">
						<Loader2 className="size-4 animate-spin text-primary" />
						<span>{t("skins.viewer.loading")}</span>
					</div>
				) : null}

				{!skinUrl ? (
					<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
						<User className="size-8 opacity-40" />
						<span>{t("skins.viewer.emptyPreview")}</span>
					</div>
				) : null}
			</div>

			<div className="flex flex-col gap-2">
				<SegmentedControl
					value={animationMode}
					onChange={setAnimationMode}
					options={animationOptions}
					tone="emerald"
					layoutId="skin-viewer-animation"
					fullWidth
				/>

				{allowModelToggle ? (
					<div className="flex flex-col gap-1">
						<span className="text-[11px] font-medium text-muted-foreground">
							{t("skins.armGeometry")}
						</span>
						<SegmentedControl
							value={armModel}
							onChange={onArmModelChange}
							options={modelOptions}
							tone="emerald"
							layoutId="skin-viewer-model"
							fullWidth
						/>
					</div>
				) : null}

				<div className="grid grid-cols-1 gap-1.5 @sm/viewer:grid-cols-2">
					<label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-border/80 bg-foreground/3 px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-foreground/5">
						<span className="inline-flex min-w-0 items-center gap-2">
							<Layers className="size-3.5 shrink-0 text-muted-foreground" />
							<span title={t("skins.viewer.outerLayer")} className="min-w-0 truncate font-medium">
								{t("skins.viewer.outerLayer")}
							</span>
						</span>
						<Switch checked={showOuterLayer} onCheckedChange={setShowOuterLayer} />
					</label>

					<label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-border/80 bg-foreground/3 px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-foreground/5">
						<span className="inline-flex min-w-0 items-center gap-2">
							<RefreshCw className="size-3.5 shrink-0 text-muted-foreground" />
							<span title={t("skins.viewer.autoRotate")} className="min-w-0 truncate font-medium">
								{t("skins.viewer.autoRotate")}
							</span>
						</span>
						<Switch checked={autoRotate} onCheckedChange={setAutoRotate} />
					</label>
				</div>
			</div>
		</div>
	)
}

export default SkinViewer3D
