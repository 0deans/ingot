import type { TFunction } from "i18next"
import type { EnvSupport, ExportPreviewEntry, FileSide } from "@/bindings"
import { formatBytes } from "@/shared/lib/formatBytes"

export const EXPORT_SECTION_IDS = [
	"mods",
	"resourcepacks",
	"shaderpacks",
	"worlds",
	"config",
	"options",
] as const

export type ExportSectionId = (typeof EXPORT_SECTION_IDS)[number]

export interface ExportMetadataValues {
	name: string
	version: string
	author: string
	summary: string
	destinationPath: string
}

export interface FileSideOverride {
	client: EnvSupport
	server: EnvSupport
}

export interface PreparedExportEntry {
	entry: ExportPreviewEntry
	lowerPath: string
	supportsSides: boolean
}

export interface SectionSelectionStats {
	selected: number
	total: number
}

export type SectionStatsMap = Record<ExportSectionId, SectionSelectionStats>

export const DEFAULT_FILE_SIDES: FileSideOverride = {
	client: "required",
	server: "required",
}

export const formatExportBytes = formatBytes

export const matchesNormalizedSection = (normalized: string, section: ExportSectionId): boolean => {
	switch (section) {
		case "mods": {
			return normalized.startsWith("mods/")
		}
		case "resourcepacks": {
			return normalized.startsWith("resourcepacks/")
		}
		case "shaderpacks": {
			return normalized.startsWith("shaderpacks/")
		}
		case "worlds": {
			return normalized.startsWith("saves/")
		}
		case "config": {
			return normalized.startsWith("config/")
		}
		case "options": {
			return normalized === "options.txt" || normalized.startsWith("options")
		}
	}
}

export const supportsSideSelectorNormalized = (normalized: string): boolean => {
	return (
		normalized.startsWith("mods/") ||
		normalized.startsWith("resourcepacks/") ||
		normalized.startsWith("shaderpacks/")
	)
}

export const prepareExportEntries = (entries: ExportPreviewEntry[]): PreparedExportEntry[] => {
	return entries.map((entry) => {
		const lowerPath = entry.path.toLowerCase()
		return {
			entry,
			lowerPath,
			supportsSides: supportsSideSelectorNormalized(lowerPath),
		}
	})
}

export const getDefaultSelectedPaths = (entries: ExportPreviewEntry[]): Set<string> => {
	const includedEntries = entries.filter((entry) => {
		return entry.defaultIncluded
	})
	const initialPaths = includedEntries.map((entry) => {
		return entry.path
	})
	return new Set(initialPaths)
}

export const computeSelectedBytes = (
	entries: PreparedExportEntry[],
	selectedPaths: ReadonlySet<string>,
): number => {
	let total = 0
	for (const item of entries) {
		if (selectedPaths.has(item.entry.path)) {
			total += item.entry.sizeBytes
		}
	}
	return total
}

export const computeSectionStats = (
	entries: PreparedExportEntry[],
	selectedPaths: ReadonlySet<string>,
): SectionStatsMap => {
	const stats: SectionStatsMap = {
		mods: { selected: 0, total: 0 },
		resourcepacks: { selected: 0, total: 0 },
		shaderpacks: { selected: 0, total: 0 },
		worlds: { selected: 0, total: 0 },
		config: { selected: 0, total: 0 },
		options: { selected: 0, total: 0 },
	}

	for (const item of entries) {
		const isSelected = selectedPaths.has(item.entry.path)
		for (const section of EXPORT_SECTION_IDS) {
			if (!matchesNormalizedSection(item.lowerPath, section)) {
				continue
			}
			stats[section].total += 1
			if (isSelected) {
				stats[section].selected += 1
			}
		}
	}

	return stats
}

export const cycleEnvSupport = (current: EnvSupport): EnvSupport => {
	switch (current) {
		case "required": {
			return "optional"
		}
		case "optional": {
			return "unsupported"
		}
		case "unsupported": {
			return "required"
		}
	}
}

export const toggleSectionPaths = (
	prev: ReadonlySet<string>,
	entries: PreparedExportEntry[],
	section: ExportSectionId,
	enabled: boolean,
): Set<string> => {
	const next = new Set(prev)
	for (const item of entries) {
		if (!matchesNormalizedSection(item.lowerPath, section)) {
			continue
		}
		if (enabled) {
			next.add(item.entry.path)
		} else {
			next.delete(item.entry.path)
		}
	}
	return next
}

export const toggleSinglePath = (prev: ReadonlySet<string>, path: string): Set<string> => {
	const next = new Set(prev)
	if (next.has(path)) {
		next.delete(path)
	} else {
		next.add(path)
	}
	return next
}

export const toFileSideEntries = (
	fileSides: Readonly<Record<string, FileSideOverride>>,
): FileSide[] => {
	return Object.entries(fileSides).map(([path, sides]) => {
		return {
			path,
			client: sides.client,
			server: sides.server,
		}
	})
}

export const getSectionLabel = (t: TFunction, section: ExportSectionId): string => {
	switch (section) {
		case "mods": {
			return t("instanceExport.sections.mods")
		}
		case "resourcepacks": {
			return t("instanceExport.sections.resourcepacks")
		}
		case "shaderpacks": {
			return t("instanceExport.sections.shaderpacks")
		}
		case "worlds": {
			return t("instanceExport.sections.worlds")
		}
		case "config": {
			return t("instanceExport.sections.config")
		}
		case "options": {
			return t("instanceExport.sections.options")
		}
	}
}

export const getEnvSupportLabel = (t: TFunction, support: EnvSupport): string => {
	switch (support) {
		case "required": {
			return t("instanceExport.envSupport.required")
		}
		case "optional": {
			return t("instanceExport.envSupport.optional")
		}
		case "unsupported": {
			return t("instanceExport.envSupport.unsupported")
		}
	}
}
