import type { InstanceConfig } from "@/bindings"
import type { PresetColorTagId } from "@/features/play/instanceModel"

export type InstanceEngine = "Java" | "Horizon" | "Bedrock"
export type EngineFilter = "all" | InstanceEngine
export type TagFilter = "all" | "custom" | PresetColorTagId | `#${string}`
export type SortByOption = "lastPlayed" | "playtime" | "name" | "createdAt"
export type GroupByOption = "group" | "tag" | "engine" | "none"

const CUSTOM_HEX_TAG_PATTERN = /^#[0-9a-fA-F]{6}$/

export const isTagFilter = (value: unknown): value is TagFilter => {
	if (typeof value !== "string") {
		return false
	}
	if (
		value === "all" ||
		value === "custom" ||
		value === "emerald" ||
		value === "amber" ||
		value === "rose" ||
		value === "violet" ||
		value === "cyan"
	) {
		return true
	}
	return CUSTOM_HEX_TAG_PATTERN.test(value)
}

export type EngineLabelKey = "play.engines.java" | "play.engines.horizon" | "play.engines.bedrock"

export type TagLabelKey =
	| "play.tags.emerald"
	| "play.tags.amber"
	| "play.tags.rose"
	| "play.tags.violet"
	| "play.tags.cyan"

export const ENGINE_LABEL_KEYS: Record<InstanceEngine, EngineLabelKey> = {
	Java: "play.engines.java",
	Horizon: "play.engines.horizon",
	Bedrock: "play.engines.bedrock",
}

export const TAG_LABEL_KEYS: Record<PresetColorTagId, TagLabelKey> = {
	emerald: "play.tags.emerald",
	amber: "play.tags.amber",
	rose: "play.tags.rose",
	violet: "play.tags.violet",
	cyan: "play.tags.cyan",
}

export interface InstanceSection {
	key: string
	title: string
	dotClass?: string
	items: InstanceConfig[]
}
