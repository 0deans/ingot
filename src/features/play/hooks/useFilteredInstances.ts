import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig } from "@/bindings"
import {
	getColorTagDefinition,
	getLoaderEngine,
	getLoaderLabel,
	type PresetColorTagId,
} from "@/features/play/instanceModel"
import {
	ENGINE_LABEL_KEYS,
	TAG_LABEL_KEYS,
	type EngineFilter,
	type GroupByOption,
	type InstanceSection,
	type SortByOption,
	type TagFilter,
} from "@/features/play/types"

export type { EngineFilter, GroupByOption, InstanceSection, SortByOption, TagFilter }

interface FilterOptions {
	instances: InstanceConfig[]
	query: string
	engine: EngineFilter
	tag: TagFilter
	sortBy?: SortByOption
	groupBy: GroupByOption
}

const sortInstances = (items: InstanceConfig[], sortBy: SortByOption): InstanceConfig[] => {
	const copy = [...items]
	copy.sort((a, b) => {
		if (sortBy === "name") {
			return a.name.localeCompare(b.name)
		}
		if (sortBy === "playtime") {
			return b.totalPlayTimeSeconds - a.totalPlayTimeSeconds
		}
		if (sortBy === "createdAt") {
			return b.createdAt - a.createdAt
		}
		const lastPlayedDiff = (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)
		if (lastPlayedDiff !== 0) {
			return lastPlayedDiff
		}
		return b.createdAt - a.createdAt
	})
	return copy
}

export const useFilteredInstances = ({
	instances,
	query,
	engine,
	tag,
	sortBy = "lastPlayed",
	groupBy,
}: FilterOptions): InstanceSection[] => {
	const { t } = useTranslation()

	const filteredAndSorted = useMemo(() => {
		const trimmed = query.trim().toLowerCase()
		const filtered = instances.filter((inst) => {
			if (engine === "Bedrock") {
				return false
			}
			if (engine !== "all" && getLoaderEngine(inst.loader) !== engine) {
				return false
			}
			if (tag === "custom") {
				if (!getColorTagDefinition(inst.colorTag).isCustom) {
					return false
				}
			} else if (tag !== "all" && getColorTagDefinition(inst.colorTag).id !== tag) {
				return false
			}
			if (trimmed === "") {
				return true
			}
			const matchesName = inst.name.toLowerCase().includes(trimmed)
			const matchesVersion = inst.gameVersion.toLowerCase().includes(trimmed)
			const matchesLoader =
				inst.loader.toLowerCase().includes(trimmed) ||
				getLoaderLabel(inst.loader).toLowerCase().includes(trimmed)
			const matchesGroup = (inst.group ?? "").toLowerCase().includes(trimmed)
			return matchesName || matchesVersion || matchesLoader || matchesGroup
		})

		return sortInstances(filtered, sortBy)
	}, [engine, instances, query, sortBy, tag])

	return useMemo((): InstanceSection[] => {
		if (groupBy === "none") {
			return [
				{
					key: "all",
					title: t("play.allInstancesHeading"),
					items: filteredAndSorted,
				},
			]
		}

		if (groupBy === "group") {
			const ungroupedKey = "__ungrouped__"
			const groupsMap = new Map<string, InstanceConfig[]>()

			for (const inst of filteredAndSorted) {
				const rawGroup = inst.group?.trim() ?? ""
				const key = rawGroup.length > 0 ? rawGroup : ungroupedKey
				const existing = groupsMap.get(key)
				if (existing) {
					existing.push(inst)
				} else {
					groupsMap.set(key, [inst])
				}
			}

			const keys = Array.from(groupsMap.keys()).sort((a, b) => {
				if (a === ungroupedKey) {
					return 1
				}
				if (b === ungroupedKey) {
					return -1
				}
				return a.localeCompare(b)
			})

			return keys.map((key) => {
				const items = groupsMap.get(key) ?? []
				return {
					key,
					title:
						key === ungroupedKey ? t("play.ungroupedHeading") : key,
					items,
				}
			})
		}

		if (groupBy === "engine") {
			const engineOrder: ("Java" | "Horizon")[] = ["Java", "Horizon"]
			const engineSections = engineOrder.map((eng) => {
				const items = filteredAndSorted.filter((inst) => {
					return getLoaderEngine(inst.loader) === eng
				})

				return {
					key: eng,
					title: t(ENGINE_LABEL_KEYS[eng]),
					items,
				}
			})

			return engineSections.filter((section) => {
				return section.items.length > 0
			})
		}

		const presetTagIds: readonly PresetColorTagId[] = ["emerald", "amber", "rose", "violet", "cyan"]
		const mappedTagSections: Array<{
			key: PresetColorTagId | "custom"
			title: string
			dotClass: string
			items: typeof filteredAndSorted
		}> = presetTagIds.map((presetId) => {
			const tagMeta = getColorTagDefinition(presetId)
			const items = filteredAndSorted.filter((inst) => {
				return getColorTagDefinition(inst.colorTag).id === presetId
			})

			return {
				key: presetId,
				title: t(TAG_LABEL_KEYS[presetId]),
				dotClass: tagMeta.dotClass,
				items,
			}
		})
		const tagSections = mappedTagSections.filter((section) => {
			return section.items.length > 0
		})

		const customItems = filteredAndSorted.filter((inst) => {
			return getColorTagDefinition(inst.colorTag).isCustom
		})

		if (customItems.length > 0) {
			tagSections.push({
				key: "custom",
				title: t("play.tags.custom"),
				dotClass: "bg-foreground/40",
				items: customItems,
			})
		}

		return tagSections
	}, [filteredAndSorted, groupBy, t])
}

export const shouldShowBedrockCard = (
	engine: EngineFilter,
	tag: TagFilter,
	query: string,
): boolean => {
	if (engine !== "all" && engine !== "Bedrock") {
		return false
	}
	if (tag !== "all" && tag !== "cyan") {
		return false
	}
	const normalizedQuery = query.trim().toLowerCase()
	if (normalizedQuery.length === 0) {
		return true
	}
	return (
		"minecraft".includes(normalizedQuery) ||
		"bedrock".includes(normalizedQuery) ||
		"retail".includes(normalizedQuery) ||
		"preview".includes(normalizedQuery)
	)
}

export const extractCustomTags = (instances: readonly InstanceConfig[]): string[] => {
	const seen = new Set<string>()
	for (const inst of instances) {
		const meta = getColorTagDefinition(inst.colorTag)
		if (meta.isCustom) {
			seen.add(meta.id)
		}
	}
	return Array.from(seen).sort()
}
