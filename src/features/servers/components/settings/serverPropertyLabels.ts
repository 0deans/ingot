import type { i18n as I18nInstance, TFunction } from "i18next"

type PropertyGroupKey =
	| "servers.settings.propertyGroups.presentation"
	| "servers.settings.propertyGroups.players"
	| "servers.settings.propertyGroups.gameplay"
	| "servers.settings.propertyGroups.world"
	| "servers.settings.propertyGroups.performance"
	| "servers.settings.propertyGroups.resourcePacks"
	| "servers.settings.propertyGroups.network"
	| "servers.settings.propertyGroups.remoteAccess"
	| "servers.settings.propertyGroups.scripting"
	| "servers.settings.propertyGroups.advanced"

const PROPERTY_GROUP_KEYS: Readonly<Record<string, PropertyGroupKey>> = {
	presentation: "servers.settings.propertyGroups.presentation",
	players: "servers.settings.propertyGroups.players",
	gameplay: "servers.settings.propertyGroups.gameplay",
	world: "servers.settings.propertyGroups.world",
	performance: "servers.settings.propertyGroups.performance",
	resourcePacks: "servers.settings.propertyGroups.resourcePacks",
	network: "servers.settings.propertyGroups.network",
	remoteAccess: "servers.settings.propertyGroups.remoteAccess",
	scripting: "servers.settings.propertyGroups.scripting",
	advanced: "servers.settings.propertyGroups.advanced",
}

type PropertyOptionKey =
	| "servers.settings.propertyOptions.true"
	| "servers.settings.propertyOptions.false"
	| "servers.settings.propertyOptions.none"
	| "servers.settings.propertyOptions.dropped"
	| "servers.settings.propertyOptions.disabled"
	| "servers.settings.propertyOptions.adventure"
	| "servers.settings.propertyOptions.creative"
	| "servers.settings.propertyOptions.spectator"
	| "servers.settings.propertyOptions.survival"
	| "servers.settings.propertyOptions.peaceful"
	| "servers.settings.propertyOptions.easy"
	| "servers.settings.propertyOptions.normal"
	| "servers.settings.propertyOptions.hard"
	| "servers.settings.propertyOptions.visitor"
	| "servers.settings.propertyOptions.member"
	| "servers.settings.propertyOptions.operator"
	| "servers.settings.propertyOptions.connect"
	| "servers.settings.propertyOptions.listen"
	| "servers.settings.propertyOptions.deflate"
	| "servers.settings.propertyOptions.lz4"
	| "servers.settings.propertyOptions.snappy"
	| "servers.settings.propertyOptions.zlib"
	| "servers.settings.propertyOptions.minecraft_normal"
	| "servers.settings.propertyOptions.minecraft_flat"
	| "servers.settings.propertyOptions.minecraft_large_biomes"
	| "servers.settings.propertyOptions.minecraft_amplified"

const PROPERTY_OPTION_KEYS: Readonly<Record<string, PropertyOptionKey>> = {
	true: "servers.settings.propertyOptions.true",
	false: "servers.settings.propertyOptions.false",
	none: "servers.settings.propertyOptions.none",
	dropped: "servers.settings.propertyOptions.dropped",
	disabled: "servers.settings.propertyOptions.disabled",
	adventure: "servers.settings.propertyOptions.adventure",
	creative: "servers.settings.propertyOptions.creative",
	spectator: "servers.settings.propertyOptions.spectator",
	survival: "servers.settings.propertyOptions.survival",
	peaceful: "servers.settings.propertyOptions.peaceful",
	easy: "servers.settings.propertyOptions.easy",
	normal: "servers.settings.propertyOptions.normal",
	hard: "servers.settings.propertyOptions.hard",
	visitor: "servers.settings.propertyOptions.visitor",
	member: "servers.settings.propertyOptions.member",
	operator: "servers.settings.propertyOptions.operator",
	connect: "servers.settings.propertyOptions.connect",
	listen: "servers.settings.propertyOptions.listen",
	deflate: "servers.settings.propertyOptions.deflate",
	lz4: "servers.settings.propertyOptions.lz4",
	snappy: "servers.settings.propertyOptions.snappy",
	zlib: "servers.settings.propertyOptions.zlib",
	minecraft_normal: "servers.settings.propertyOptions.minecraft_normal",
	minecraft_flat: "servers.settings.propertyOptions.minecraft_flat",
	minecraft_large_biomes: "servers.settings.propertyOptions.minecraft_large_biomes",
	minecraft_amplified: "servers.settings.propertyOptions.minecraft_amplified",
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

const readPropertyLabelFromBundle = (bundle: unknown, normalizedKey: string): string | null => {
	if (!isRecord(bundle)) {
		return null
	}
	const servers = bundle.servers
	if (!isRecord(servers)) {
		return null
	}
	const settings = servers.settings
	if (!isRecord(settings)) {
		return null
	}
	const propertyLabels = settings.propertyLabels
	if (!isRecord(propertyLabels) || !Object.hasOwn(propertyLabels, normalizedKey)) {
		return null
	}
	const entry = propertyLabels[normalizedKey]
	return typeof entry === "string" && entry.length > 0 ? entry : null
}

export const resolvePropertyGroupTitle = (id: string, t: TFunction): string => {
	const key = PROPERTY_GROUP_KEYS[id]
	if (key) {
		return t(key)
	}
	return id
}

export const resolvePropertyOptionLabel = (option: string, t: TFunction): string => {
	const normalized = option.trim().toLowerCase().replaceAll(":", "_")
	const key = PROPERTY_OPTION_KEYS[normalized]
	if (key) {
		return t(key)
	}
	return option
}

export const resolvePropertyLabel = (key: string, instance: I18nInstance): string => {
	const normalizedKey = key.replaceAll(".", "_")
	const activeLang = instance.resolvedLanguage ?? instance.language
	const activeBundle: unknown = instance.getResourceBundle(activeLang, "translation")
	const localized = readPropertyLabelFromBundle(activeBundle, normalizedKey)
	if (localized !== null) {
		return localized
	}
	if (activeLang !== "en") {
		const fallbackBundle: unknown = instance.getResourceBundle("en", "translation")
		const fallback = readPropertyLabelFromBundle(fallbackBundle, normalizedKey)
		if (fallback !== null) {
			return fallback
		}
	}
	return key.replaceAll("-", " ")
}
