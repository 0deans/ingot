import { Crosshair, MapPinOff, Minus, Plus } from "lucide-react"
import { useEffect, useRef, useState, type PointerEvent } from "react"
import { useTranslation } from "react-i18next"
import type { MapDimension, PlayerDetails } from "@/bindings"
import MapRegionTile from "@/features/servers/components/world/MapRegionTile"
import {
	getInitialMapView,
	getVisibleRegions,
	MAX_MAP_SCALE,
	MIN_MAP_SCALE,
	moveAndZoomMap,
	type MapPoint,
	type MapView,
	type MapViewport,
} from "@/features/servers/components/world/worldMapModel"
import { formatNumber, formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

interface WorldMapViewportProps {
	serverId: string
	dimension: MapDimension
	players: readonly PlayerDetails[]
	focus?: MapPoint
	onSelectPlayer: (name: string) => void
}

interface MapGesture {
	view: MapView
	center: MapPoint
	distance: number
}

const KEYBOARD_PAN_PIXELS = 96

const getPointerGeometry = (pointers: ReadonlyMap<number, MapPoint>) => {
	const [first, second] = pointers.values()
	if (!first) {
		return null
	}
	if (!second) {
		return { center: first, distance: 0 }
	}
	return {
		center: { x: (first.x + second.x) / 2, z: (first.z + second.z) / 2 },
		distance: Math.hypot(first.x - second.x, first.z - second.z),
	}
}

const WorldMapViewport = ({
	serverId,
	dimension,
	players,
	focus,
	onSelectPlayer,
}: WorldMapViewportProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const containerRef = useRef<HTMLDivElement>(null)
	const pointersRef = useRef(new Map<number, MapPoint>())
	const gestureRef = useRef<MapGesture | null>(null)

	const [viewport, setViewport] = useState<MapViewport>({ width: 320, height: 320 })
	const [view, setView] = useState(() => {
		return getInitialMapView(dimension.regions, focus)
	})
	const [dragging, setDragging] = useState(false)

	const center = { x: viewport.width / 2, z: viewport.height / 2 }
	const viewOrigin = { x: center.x - view.x * view.scale, z: center.z - view.z * view.scale }
	const visible = getVisibleRegions(dimension.regions, view, viewport)
	const zoom = (factor: number) => {
		setView((current) => {
			return moveAndZoomMap(current, center, center, factor, viewport)
		})
	}

	useEffect(() => {
		const container = containerRef.current
		if (!container || typeof ResizeObserver === "undefined") {
			return
		}
		const observer = new ResizeObserver(([entry]) => {
			if (entry) {
				const { width, height } = entry.contentRect
				setViewport({ width, height })
			}
		})
		observer.observe(container)
		return () => {
			observer.disconnect()
		}
	}, [])

	useEffect(() => {
		const container = containerRef.current
		if (!container) {
			return
		}
		const handleWheel = (event: WheelEvent) => {
			if (!event.ctrlKey && document.activeElement !== container) {
				return
			}
			event.preventDefault()
			const bounds = container.getBoundingClientRect()
			const anchor = { x: event.clientX - bounds.left, z: event.clientY - bounds.top }
			const factor = event.deltaY < 0 ? 1.25 : 0.8
			setView((current) => {
				return moveAndZoomMap(current, anchor, anchor, factor, viewport)
			})
		}
		container.addEventListener("wheel", handleWheel, { passive: false })
		return () => {
			container.removeEventListener("wheel", handleWheel)
		}
	}, [viewport])

	const pointerPosition = (event: PointerEvent<HTMLDivElement>): MapPoint => {
		const bounds = event.currentTarget.getBoundingClientRect()
		return { x: event.clientX - bounds.left, z: event.clientY - bounds.top }
	}

	const resetGesture = () => {
		const geometry = getPointerGeometry(pointersRef.current)
		gestureRef.current = geometry ? { ...geometry, view } : null
		setDragging(geometry !== null)
	}

	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || pointersRef.current.size >= 2) {
			return
		}
		event.currentTarget.setPointerCapture?.(event.pointerId)
		pointersRef.current.set(event.pointerId, pointerPosition(event))
		resetGesture()
	}

	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const gesture = gestureRef.current
		if (!gesture || !pointersRef.current.has(event.pointerId)) {
			return
		}
		pointersRef.current.set(event.pointerId, pointerPosition(event))
		const geometry = getPointerGeometry(pointersRef.current)
		if (geometry) {
			const factor = gesture.distance > 0 ? geometry.distance / gesture.distance : 1
			setView(moveAndZoomMap(gesture.view, gesture.center, geometry.center, factor, viewport))
		}
	}

	const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
		if (pointersRef.current.delete(event.pointerId)) {
			resetGesture()
		}
	}

	return (
		<div className="flex h-[clamp(11rem,calc(100dvh-27rem),34rem)] min-w-0 flex-col gap-2.5 @xl/map:h-[clamp(18rem,calc(100dvh-22rem),38rem)]">
			<div
				ref={containerRef}
				role="region"
				aria-label={t("servers.map.terrain")}
				tabIndex={0}
				className={cn(
					"relative min-h-0 flex-1 touch-none overflow-hidden rounded-xl border border-border bg-background select-none focus-visible:outline-2 focus-visible:outline-ring",
					dragging ? "cursor-grabbing" : "cursor-grab",
				)}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerEnd}
				onPointerCancel={onPointerEnd}
				onLostPointerCapture={onPointerEnd}
				onKeyDown={(event) => {
					if (event.target !== event.currentTarget) {
						return
					}
					let x = 0
					let z = 0
					switch (event.key) {
						case "ArrowUp":
							z = -KEYBOARD_PAN_PIXELS
							break
						case "ArrowDown":
							z = KEYBOARD_PAN_PIXELS
							break
						case "ArrowLeft":
							x = -KEYBOARD_PAN_PIXELS
							break
						case "ArrowRight":
							x = KEYBOARD_PAN_PIXELS
							break
						default:
							return
					}
					event.preventDefault()
					setView((current) => {
						return {
							...current,
							x: current.x + x / current.scale,
							z: current.z + z / current.scale,
						}
					})
				}}
			>
				<div
					className="absolute top-0 left-0"
					style={{ transform: `translate(${viewOrigin.x}px, ${viewOrigin.z}px)` }}
				>
					{visible.map((region) => {
						return (
							<MapRegionTile
								key={`${region.x}:${region.z}`}
								serverId={serverId}
								dimension={dimension.id}
								region={region}
								scale={view.scale}
							/>
						)
					})}
				</div>
				{visible.length === 0 && (
					<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-4">
						<div
							aria-hidden="true"
							className="absolute inset-0 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px] opacity-50"
						/>
						<span className="relative grid size-10 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
							<MapPinOff aria-hidden="true" className="size-5" />
						</span>
						<p className="relative max-w-64 text-center text-xs leading-relaxed text-balance text-muted-foreground">
							{t("servers.map.unexplored")}
						</p>
					</div>
				)}
				{players.map((player) => {
					const left = viewOrigin.x + player.x * view.scale
					const top = viewOrigin.z + player.z * view.scale
					if (left < 0 || left > viewport.width || top < 0 || top > viewport.height) {
						return null
					}
					return (
						<Button
							key={player.uuid || player.name}
							type="button"
							size="xs"
							className="absolute -translate-1/2 shadow-sm"
							style={{ left, top }}
							onPointerDown={(event) => {
								event.stopPropagation()
							}}
							onClick={() => {
								onSelectPlayer(player.name)
							}}
						>
							{player.name}
						</Button>
					)
				})}
			</div>
			<div className="flex min-w-0 items-center justify-between gap-2">
				<span className="min-w-0 font-mono text-[11px] leading-relaxed text-balance wrap-anywhere text-muted-foreground @sm/map:text-xs">
					{t("servers.map.coordinates", {
						x: formatNumber(Math.floor(view.x), locale, { useGrouping: false }),
						z: formatNumber(Math.floor(view.z), locale, { useGrouping: false }),
						zoom: formatPercent(view.scale, locale, { maximumFractionDigits: 0 }),
					})}
				</span>
				<div className="flex shrink-0 items-center gap-1.5">
					<Button
						type="button"
						size="icon"
						variant="outline"
						className="size-9 rounded-xl"
						aria-label={t("servers.map.zoomOut")}
						title={t("servers.map.zoomOut")}
						disabled={view.scale <= MIN_MAP_SCALE}
						onClick={() => {
							zoom(0.8)
						}}
					>
						<Minus aria-hidden="true" />
					</Button>
					<Button
						type="button"
						size="icon"
						variant="outline"
						className="size-9 rounded-xl"
						aria-label={t("servers.map.zoomIn")}
						title={t("servers.map.zoomIn")}
						disabled={view.scale >= MAX_MAP_SCALE}
						onClick={() => {
							zoom(1.25)
						}}
					>
						<Plus aria-hidden="true" />
					</Button>
					<Button
						type="button"
						size="icon"
						variant="outline"
						className="size-9 rounded-xl"
						aria-label={t("servers.map.recenter")}
						title={t("servers.map.recenter")}
						onClick={() => {
							setView(getInitialMapView(dimension.regions, focus))
						}}
					>
						<Crosshair aria-hidden="true" />
					</Button>
				</div>
			</div>
		</div>
	)
}

export default WorldMapViewport
