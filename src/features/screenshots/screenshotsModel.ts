import type { InstanceConfig, ScreenshotInfo } from "@/bindings"
import { compareLocaleStrings } from "@/shared/i18n/formatters"

export type ScreenshotSortOption =
	| "date-desc"
	| "date-asc"
	| "name-asc"
	| "name-desc"
	| "size-desc"
	| "size-asc"

export const isScreenshotSortOption = (value: string): value is ScreenshotSortOption => {
	return (
		value === "date-desc" ||
		value === "date-asc" ||
		value === "name-asc" ||
		value === "name-desc" ||
		value === "size-desc" ||
		value === "size-asc"
	)
}

export interface ScreenshotFilterCriteria {
	instanceId: string | null
	query: string
}

export interface ScreenshotSourceOption {
	id: string
	name: string
	count: number
}

export const filterScreenshots = (
	screenshots: readonly ScreenshotInfo[],
	criteria: ScreenshotFilterCriteria,
): ScreenshotInfo[] => {
	const normalizedQuery = criteria.query.trim().toLowerCase()

	return screenshots.filter((shot) => {
		if (criteria.instanceId && shot.instanceId !== criteria.instanceId) {
			return false
		}
		if (normalizedQuery.length === 0) {
			return true
		}

		const fileMatch = shot.fileName.toLowerCase().includes(normalizedQuery)
		const instanceMatch = shot.instanceName.toLowerCase().includes(normalizedQuery)
		return fileMatch || instanceMatch
	})
}

export const sortScreenshots = (
	screenshots: readonly ScreenshotInfo[],
	sort: ScreenshotSortOption,
): ScreenshotInfo[] => {
	const copy = [...screenshots]
	copy.sort((a, b) => {
		const timeA = a.modifiedAt || a.createdAt
		const timeB = b.modifiedAt || b.createdAt
		switch (sort) {
			case "date-desc":
				return timeB - timeA
			case "date-asc":
				return timeA - timeB
			case "name-asc":
				return compareLocaleStrings(a.fileName, b.fileName)
			case "name-desc":
				return compareLocaleStrings(b.fileName, a.fileName)
			case "size-desc":
				return b.fileSizeBytes - a.fileSizeBytes
			case "size-asc":
				return a.fileSizeBytes - b.fileSizeBytes
		}
	})
	return copy
}

export const countScreenshotsByInstance = (
	screenshots: readonly ScreenshotInfo[],
): Map<string, number> => {
	const counts = new Map<string, number>()
	for (const shot of screenshots) {
		counts.set(shot.instanceId, (counts.get(shot.instanceId) ?? 0) + 1)
	}
	return counts
}

export const buildScreenshotSourceOptions = (
	screenshots: readonly ScreenshotInfo[],
	instances: readonly InstanceConfig[],
): ScreenshotSourceOption[] => {
	const counts = countScreenshotsByInstance(screenshots)
	const seenIds = new Set<string>()
	const options: ScreenshotSourceOption[] = []

	for (const instance of instances) {
		seenIds.add(instance.id)
		options.push({
			id: instance.id,
			name: instance.name,
			count: counts.get(instance.id) ?? 0,
		})
	}

	for (const shot of screenshots) {
		if (seenIds.has(shot.instanceId)) {
			continue
		}
		seenIds.add(shot.instanceId)
		options.push({
			id: shot.instanceId,
			name: shot.instanceName,
			count: counts.get(shot.instanceId) ?? 0,
		})
	}

	return options
}
