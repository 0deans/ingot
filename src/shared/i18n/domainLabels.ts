import type { TFunction } from "i18next"
import { i18n } from "@/shared/i18n/i18n"

const PROCESS_PHASE_KEYS: Record<
	string,
	| "shell.processes.phaseLabels.preparing"
	| "shell.processes.phaseLabels.installing"
	| "shell.processes.phaseLabels.starting"
	| "shell.processes.phaseLabels.downloading"
	| "shell.processes.phaseLabels.verifying"
	| "shell.processes.phaseLabels.stopping"
> = {
	preparing: "shell.processes.phaseLabels.preparing",
	installing: "shell.processes.phaseLabels.installing",
	starting: "shell.processes.phaseLabels.starting",
	downloading: "shell.processes.phaseLabels.downloading",
	verifying: "shell.processes.phaseLabels.verifying",
	stopping: "shell.processes.phaseLabels.stopping",
}

export const formatProcessPhase = (phase: string, t: TFunction = i18n.t): string => {
	const normalized = phase.trim().toLowerCase()
	const key = PROCESS_PHASE_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return phase
}

const CONTENT_SOURCE_KEYS: Record<
	string,
	| "modpacks.sources.all"
	| "modpacks.sources.modrinth"
	| "modpacks.sources.curseforge"
	| "modpacks.sources.ftb"
	| "modpacks.sources.technic"
	| "modpacks.sources.atlauncher"
	| "servers.addons.sources.hangar"
> = {
	all: "modpacks.sources.all",
	modrinth: "modpacks.sources.modrinth",
	curseforge: "modpacks.sources.curseforge",
	ftb: "modpacks.sources.ftb",
	technic: "modpacks.sources.technic",
	atlauncher: "modpacks.sources.atlauncher",
	hangar: "servers.addons.sources.hangar",
}

export const formatContentSource = (source: string, t: TFunction = i18n.t): string => {
	const normalized = source.trim().toLowerCase()
	const key = CONTENT_SOURCE_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return source
}

const ORIGIN_KIND_KEYS: Record<
	string,
	| "instanceDetail.content.originKinds.modrinth"
	| "instanceDetail.content.originKinds.curseforge"
	| "instanceDetail.content.originKinds.ftb"
	| "instanceDetail.content.originKinds.technic"
	| "instanceDetail.content.originKinds.atlauncher"
	| "instanceDetail.content.originKinds.tracked"
	| "instanceDetail.content.originKinds.identified"
	| "instanceDetail.content.originKinds.local"
	| "instanceDetail.content.originKinds.manual"
	| "instanceDetail.content.originKinds.unknown"
> = {
	modrinth: "instanceDetail.content.originKinds.modrinth",
	curseforge: "instanceDetail.content.originKinds.curseforge",
	ftb: "instanceDetail.content.originKinds.ftb",
	technic: "instanceDetail.content.originKinds.technic",
	atlauncher: "instanceDetail.content.originKinds.atlauncher",
	tracked: "instanceDetail.content.originKinds.tracked",
	identified: "instanceDetail.content.originKinds.identified",
	local: "instanceDetail.content.originKinds.local",
	manual: "instanceDetail.content.originKinds.manual",
	unknown: "instanceDetail.content.originKinds.unknown",
}

export const formatOriginKind = (kind: string, t: TFunction = i18n.t): string => {
	const normalized = kind.trim().toLowerCase()
	const key = ORIGIN_KIND_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return kind
}

const LOADER_LABEL_KEYS: Record<
	string,
	| "modpacks.loaders.vanilla"
	| "modpacks.loaders.fabric"
	| "modpacks.loaders.quilt"
	| "modpacks.loaders.neoforge"
	| "modpacks.loaders.forge"
	| "modpacks.loaders.horizon"
> = {
	vanilla: "modpacks.loaders.vanilla",
	fabric: "modpacks.loaders.fabric",
	quilt: "modpacks.loaders.quilt",
	neoforge: "modpacks.loaders.neoforge",
	forge: "modpacks.loaders.forge",
	horizon: "modpacks.loaders.horizon",
}

export const formatLoaderLabel = (loader: string, t: TFunction = i18n.t): string => {
	const normalized = loader.trim().toLowerCase()
	const key = LOADER_LABEL_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return loader
}

const ENGINE_LABEL_KEYS: Record<
	string,
	"play.engines.java" | "play.engines.horizon" | "play.engines.bedrock"
> = {
	java: "play.engines.java",
	horizon: "play.engines.horizon",
	bedrock: "play.engines.bedrock",
}

export const formatEngineLabel = (engine: string, t: TFunction = i18n.t): string => {
	const normalized = engine.trim().toLowerCase()
	const key = ENGINE_LABEL_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return engine
}

const CHANNEL_LABEL_KEYS: Record<
	string,
	| "modpacks.channels.release"
	| "modpacks.channels.beta"
	| "modpacks.channels.alpha"
	| "modpacks.channels.snapshot"
	| "modpacks.channels.lts"
> = {
	release: "modpacks.channels.release",
	beta: "modpacks.channels.beta",
	alpha: "modpacks.channels.alpha",
	snapshot: "modpacks.channels.snapshot",
	lts: "modpacks.channels.lts",
}

export const formatReleaseChannel = (channel: string, t: TFunction = i18n.t): string => {
	const normalized = channel.trim().toLowerCase()
	const key = CHANNEL_LABEL_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return channel
}

const WORLD_GAME_MODE_KEYS: Record<
	string,
	| "worlds.modes.survival"
	| "worlds.modes.creative"
	| "worlds.modes.hardcore"
	| "worlds.modes.adventure"
	| "worlds.modes.spectator"
> = {
	survival: "worlds.modes.survival",
	creative: "worlds.modes.creative",
	hardcore: "worlds.modes.hardcore",
	adventure: "worlds.modes.adventure",
	spectator: "worlds.modes.spectator",
}

export const formatWorldGameMode = (mode: string, t: TFunction = i18n.t): string => {
	const normalized = mode.trim().toLowerCase()
	const key = WORLD_GAME_MODE_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return mode
}

const DIMENSION_KEYS: Record<
	string,
	| "servers.map.dimensions.overworld"
	| "servers.map.dimensions.the_nether"
	| "servers.map.dimensions.the_end"
	| "servers.map.dimensions.nether"
	| "servers.map.dimensions.end"
> = {
	overworld: "servers.map.dimensions.overworld",
	the_nether: "servers.map.dimensions.the_nether",
	the_end: "servers.map.dimensions.the_end",
	nether: "servers.map.dimensions.nether",
	end: "servers.map.dimensions.end",
}

export const formatDimensionName = (id: string, t: TFunction = i18n.t): string => {
	const stripped = id.startsWith("minecraft:") ? id.substring("minecraft:".length) : id
	const key = DIMENSION_KEYS[stripped.trim().toLowerCase()]
	if (key) {
		return t(key)
	}
	return stripped.replaceAll("_", " ")
}

const VERSION_TYPE_KEYS: Record<
	string,
	| "instanceVersion.types.snapshot"
	| "instanceVersion.types.old_beta"
	| "instanceVersion.types.old_alpha"
	| "instanceVersion.types.pre_release"
	| "instanceVersion.types.release"
> = {
	snapshot: "instanceVersion.types.snapshot",
	old_beta: "instanceVersion.types.old_beta",
	old_alpha: "instanceVersion.types.old_alpha",
	pre_release: "instanceVersion.types.pre_release",
	"pre-release": "instanceVersion.types.pre_release",
	prerelease: "instanceVersion.types.pre_release",
	release: "instanceVersion.types.release",
}

export const formatMinecraftVersionType = (type: string, t: TFunction = i18n.t): string => {
	const normalized = type.trim().toLowerCase()
	const key = VERSION_TYPE_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return type
}
