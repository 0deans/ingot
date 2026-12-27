import type { TFunction } from "i18next"
import { create } from "zustand"
import { formatGigabytes } from "@/shared/i18n/formatters"
import { i18n } from "@/shared/i18n/i18n"

export type InstanceEngine = "Java" | "Horizon" | "Bedrock"
export type TagColor = "emerald" | "amber" | "rose" | "violet" | "cyan"

export interface ColorTagMeta {
	id: TagColor
	dot: string
	badge: string
	cardBorder: string
	activeRing: string
}

export interface GameInstance {
	id: string
	name: string
	engine: InstanceEngine
	loader: string
	version: string
	colorTag: TagColor
	playtime: string
	lastPlayed: string
	jvmArgs: string
}

export const ENGINE_ORDER: readonly InstanceEngine[] = ["Java", "Horizon", "Bedrock"]
export const TAG_ORDER: readonly TagColor[] = ["emerald", "amber", "rose", "violet", "cyan"]

export const COLOR_TAGS: Record<TagColor, ColorTagMeta> = {
	emerald: {
		id: "emerald",
		dot: "bg-emerald-400",
		badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
		cardBorder: "hover:border-emerald-500/40",
		activeRing: "border-emerald-500/60 bg-emerald-500/7",
	},
	amber: {
		id: "amber",
		dot: "bg-amber-400",
		badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
		cardBorder: "hover:border-amber-500/40",
		activeRing: "border-amber-500/60 bg-amber-500/7",
	},
	rose: {
		id: "rose",
		dot: "bg-rose-400",
		badge: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
		cardBorder: "hover:border-rose-500/40",
		activeRing: "border-rose-500/60 bg-rose-500/7",
	},
	violet: {
		id: "violet",
		dot: "bg-violet-400",
		badge: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
		cardBorder: "hover:border-violet-500/40",
		activeRing: "border-violet-500/60 bg-violet-500/7",
	},
	cyan: {
		id: "cyan",
		dot: "bg-cyan-400",
		badge: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30",
		cardBorder: "hover:border-cyan-500/40",
		activeRing: "border-cyan-500/60 bg-cyan-500/7",
	},
}

export interface CreateInstanceInput {
	name: string
	engine: InstanceEngine
	loader: string
	version: string
	colorTag: TagColor
}

export interface InstancesState {
	instances: GameInstance[]
	selectedId: string
	selectInstance: (id: string) => void
	selectOrCreateByName: (input: CreateInstanceInput) => void
	cycleTag: (id: string) => void
	addInstance: (input: CreateInstanceInput) => void
}

export const findInstanceById = (
	instances: GameInstance[],
	instanceId: string,
): GameInstance | undefined => {
	return instances.find((item) => {
		return item.id === instanceId
	})
}

export const selectInstanceById = (instanceId: string) => {
	return (state: InstancesState): GameInstance | undefined => {
		return findInstanceById(state.instances, instanceId)
	}
}

export const selectSelectedInstance = (state: InstancesState): GameInstance | undefined => {
	const foundInstance = findInstanceById(state.instances, state.selectedId)
	return foundInstance ?? state.instances[0]
}

const HOURS_SHORT_REGEX = /^(\d+)h ago$/
const DAYS_SHORT_REGEX = /^(\d+)d ago$/
const WEEKS_SHORT_REGEX = /^(\d+)w ago$/
const HOURS_LONG_REGEX = /^(\d+) hours? ago$/
const DAYS_LONG_REGEX = /^(\d+) days? ago$/
const WEEKS_LONG_REGEX = /^(\d+) weeks? ago$/

export const formatRelativeLastPlayed = (raw: string, t: TFunction): string => {
	if (raw === "Just added") {
		return t("play.lastPlayed.justAdded")
	}
	if (raw === "Today") {
		return t("play.lastPlayed.today")
	}
	if (raw === "Yesterday") {
		return t("play.lastPlayed.yesterday")
	}
	if (raw === "Last week") {
		return t("play.lastPlayed.lastWeek")
	}

	const hoursShort = HOURS_SHORT_REGEX.exec(raw)
	if (hoursShort?.[1]) {
		return t("play.lastPlayed.hoursAgoShort", { count: Number(hoursShort[1]) })
	}

	const daysShort = DAYS_SHORT_REGEX.exec(raw)
	if (daysShort?.[1]) {
		return t("play.lastPlayed.daysAgoShort", { count: Number(daysShort[1]) })
	}

	const weeksShort = WEEKS_SHORT_REGEX.exec(raw)
	if (weeksShort?.[1]) {
		return t("play.lastPlayed.weeksAgoShort", { count: Number(weeksShort[1]) })
	}

	const hoursLong = HOURS_LONG_REGEX.exec(raw)
	if (hoursLong?.[1]) {
		return t("play.lastPlayed.hoursAgoLong", { count: Number(hoursLong[1]) })
	}

	const daysLong = DAYS_LONG_REGEX.exec(raw)
	if (daysLong?.[1]) {
		return t("play.lastPlayed.daysAgoLong", { count: Number(daysLong[1]) })
	}

	if (raw === "1 week ago") {
		return t("play.lastPlayed.weeksAgoLong", { count: 1 })
	}

	const weeksLong = WEEKS_LONG_REGEX.exec(raw)
	if (weeksLong?.[1]) {
		return t("play.lastPlayed.weeksAgoLong", { count: Number(weeksLong[1]) })
	}

	return raw
}

const getDefaultJvmArgs = (engine: InstanceEngine): string => {
	if (engine === "Horizon") {
		return "Native Rust"
	}
	if (engine === "Bedrock") {
		return "DX12 Native"
	}
	const memoryLabel = formatGigabytes(6, undefined, { maximumFractionDigits: 0 }, i18n.t)
	return i18n.t("common.metaPair", { first: "G1GC", second: memoryLabel })
}

export const useInstancesStore = create<InstancesState>((set) => {
	return {
		instances: [],
		selectedId: "",
		selectInstance: (id) => {
			set({ selectedId: id })
		},
		selectOrCreateByName: (input) => {
			set((state) => {
				const existing = state.instances.find((inst) => {
					return inst.name === input.name
				})
				if (existing) {
					return { selectedId: existing.id }
				}
				const id = `inst-${crypto.randomUUID()}`
				const nextInstance: GameInstance = {
					id,
					name: input.name,
					engine: input.engine,
					loader: input.loader,
					version: input.version,
					colorTag: input.colorTag,
					playtime: "0h",
					lastPlayed: "Just added",
					jvmArgs: getDefaultJvmArgs(input.engine),
				}
				return {
					instances: [nextInstance, ...state.instances],
					selectedId: id,
				}
			})
		},
		cycleTag: (id) => {
			set((state) => {
				const nextInstances = state.instances.map((inst) => {
					if (inst.id !== id) {
						return inst
					}
					const nextIdx = (TAG_ORDER.indexOf(inst.colorTag) + 1) % TAG_ORDER.length
					const nextTag = TAG_ORDER[nextIdx] ?? "emerald"
					return { ...inst, colorTag: nextTag }
				})

				return { instances: nextInstances }
			})
		},
		addInstance: (input) => {
			set((state) => {
				const id = `inst-${crypto.randomUUID()}`
				const trimmedName = input.name.trim()
				const resolvedName =
					trimmedName ||
					i18n.t("play.customInstanceDefaultName", {
						engine: input.engine,
						version: input.version,
					})
				const nextInstance: GameInstance = {
					id,
					name: resolvedName,
					engine: input.engine,
					loader: input.loader,
					version: input.version,
					colorTag: input.colorTag,
					playtime: "0h",
					lastPlayed: "Just added",
					jvmArgs: getDefaultJvmArgs(input.engine),
				}
				return {
					instances: [nextInstance, ...state.instances],
					selectedId: id,
				}
			})
		},
	}
})
