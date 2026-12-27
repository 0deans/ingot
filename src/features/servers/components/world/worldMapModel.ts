import type { TFunction } from "i18next"
import type { MapRegion } from "@/bindings"
import { formatDimensionName } from "@/shared/i18n/domainLabels"
import { i18n } from "@/shared/i18n/i18n"

export interface ServerMapFocus {
	dimension: string
	x: number
	z: number
}

export interface MapPoint {
	x: number
	z: number
}

export interface MapViewport {
	width: number
	height: number
}

export interface MapView extends MapPoint {
	scale: number
}

export const REGION_BLOCKS = 512
export const MIN_MAP_SCALE = 0.2
export const MAX_MAP_SCALE = 4

const regionCenter = (region: MapRegion): MapPoint => {
	return {
		x: (region.x + 0.5) * REGION_BLOCKS,
		z: (region.z + 0.5) * REGION_BLOCKS,
	}
}

export const getInitialMapView = (regions: readonly MapRegion[], focus?: MapPoint): MapView => {
	if (focus) {
		return { ...focus, scale: 1 }
	}

	let center: MapPoint = { x: 0, z: 0 }
	let nearestDistance = Number.POSITIVE_INFINITY
	for (const region of regions) {
		const candidate = regionCenter(region)
		const distance = Math.hypot(candidate.x, candidate.z)
		if (distance < nearestDistance) {
			center = candidate
			nearestDistance = distance
		}
	}
	return { ...center, scale: 0.5 }
}

export const getVisibleRegions = (
	regions: readonly MapRegion[],
	view: MapView,
	viewport: MapViewport,
) => {
	const halfWidth = viewport.width / (2 * view.scale) + REGION_BLOCKS / 2
	const halfHeight = viewport.height / (2 * view.scale) + REGION_BLOCKS / 2

	return regions.filter((region) => {
		const center = regionCenter(region)
		return Math.abs(center.x - view.x) <= halfWidth && Math.abs(center.z - view.z) <= halfHeight
	})
}

export const moveAndZoomMap = (
	view: MapView,
	from: MapPoint,
	to: MapPoint,
	factor: number,
	viewport: MapViewport,
): MapView => {
	const scale = Math.min(MAX_MAP_SCALE, Math.max(MIN_MAP_SCALE, view.scale * factor))
	const halfWidth = viewport.width / 2
	const halfHeight = viewport.height / 2
	const anchorX = view.x + (from.x - halfWidth) / view.scale
	const anchorZ = view.z + (from.z - halfHeight) / view.scale

	return {
		x: anchorX - (to.x - halfWidth) / scale,
		z: anchorZ - (to.z - halfHeight) / scale,
		scale,
	}
}

export const formatWorldId = (id: string, t: TFunction = i18n.t): string => {
	return formatDimensionName(id, t)
}
