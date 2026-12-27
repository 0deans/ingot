import type { WorldSummary } from "@/bindings"
import { compareLocaleStrings } from "@/shared/i18n/formatters"

export type WorldSortOption =
	| "lastPlayed-desc"
	| "lastPlayed-asc"
	| "name-asc"
	| "name-desc"
	| "size-desc"
	| "size-asc"

export const isWorldSortOption = (value: string): value is WorldSortOption => {
	return (
		value === "lastPlayed-desc" ||
		value === "lastPlayed-asc" ||
		value === "name-asc" ||
		value === "name-desc" ||
		value === "size-desc" ||
		value === "size-asc"
	)
}

export type WorldGameModeFilter = "all" | "Survival" | "Creative" | "Hardcore"

export interface WorldFilterCriteria {
	instanceId: string | null
	mode: WorldGameModeFilter
	query: string
}

export const filterWorlds = (
	worlds: readonly WorldSummary[],
	criteria: WorldFilterCriteria,
): WorldSummary[] => {
	const normalizedQuery = criteria.query.trim().toLowerCase()

	return worlds.filter((world) => {
		if (criteria.instanceId && world.instanceId !== criteria.instanceId) {
			return false
		}
		if (criteria.mode !== "all") {
			if (criteria.mode === "Hardcore") {
				if (!world.isHardcore) {
					return false
				}
			} else if (world.gameMode.toLowerCase() !== criteria.mode.toLowerCase()) {
				return false
			}
		}
		if (normalizedQuery.length === 0) {
			return true
		}

		const displayMatch = world.displayName.toLowerCase().includes(normalizedQuery)
		const folderMatch = world.folderName.toLowerCase().includes(normalizedQuery)
		const instanceMatch = world.instanceName.toLowerCase().includes(normalizedQuery)
		const seedMatch = world.seed ? world.seed.toLowerCase().includes(normalizedQuery) : false
		return displayMatch || folderMatch || instanceMatch || seedMatch
	})
}

export const sortWorlds = (
	worlds: readonly WorldSummary[],
	sort: WorldSortOption,
): WorldSummary[] => {
	const copy = [...worlds]
	copy.sort((a, b) => {
		switch (sort) {
			case "lastPlayed-desc":
				return (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)
			case "lastPlayed-asc":
				return (a.lastPlayed ?? 0) - (b.lastPlayed ?? 0)
			case "name-asc":
				return compareLocaleStrings(a.displayName, b.displayName)
			case "name-desc":
				return compareLocaleStrings(b.displayName, a.displayName)
			case "size-desc":
				return b.sizeBytes - a.sizeBytes
			case "size-asc":
				return a.sizeBytes - b.sizeBytes
		}
	})
	return copy
}

export const countWorldsByInstance = (worlds: readonly WorldSummary[]): Map<string, number> => {
	const counts = new Map<string, number>()
	for (const world of worlds) {
		counts.set(world.instanceId, (counts.get(world.instanceId) ?? 0) + 1)
	}
	return counts
}
