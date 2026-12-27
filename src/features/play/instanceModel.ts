import type { TFunction } from "i18next"
import type { ModLoaderType } from "@/bindings"
import { formatDurationSeconds, formatRelativeTimestampLocalized } from "@/shared/i18n/formatters"
import { i18n } from "@/shared/i18n/i18n"

export type TagLabelKey =
	| "play.tags.emerald"
	| "play.tags.amber"
	| "play.tags.rose"
	| "play.tags.violet"
	| "play.tags.cyan"
	| "play.tags.custom"

export interface ModLoaderMetadata {
	id: ModLoaderType
	label: string
	engine: "Java" | "Horizon"
	supportsMods: boolean
	badgeKey?: "play.loaders.rustBadge"
}

export const MOD_LOADERS: readonly ModLoaderMetadata[] = [
	{
		id: "vanilla",
		label: "Vanilla",
		engine: "Java",
		supportsMods: false,
	},
	{
		id: "fabric",
		label: "Fabric",
		engine: "Java",
		supportsMods: true,
	},
	{
		id: "quilt",
		label: "Quilt",
		engine: "Java",
		supportsMods: true,
	},
	{
		id: "neoforge",
		label: "NeoForge",
		engine: "Java",
		supportsMods: true,
	},
	{
		id: "forge",
		label: "Forge",
		engine: "Java",
		supportsMods: true,
	},
	{
		id: "horizon",
		label: "Horizon",
		engine: "Horizon",
		supportsMods: false,
		badgeKey: "play.loaders.rustBadge",
	},
]

export const getLoaderLabel = (loader: ModLoaderType | string): string => {
	const found = MOD_LOADERS.find((item) => {
		return item.id === loader
	})
	return found?.label ?? loader
}

export const getLoaderEngine = (loader: ModLoaderType): "Java" | "Horizon" => {
	const found = MOD_LOADERS.find((item) => {
		return item.id === loader
	})
	return found?.engine ?? "Java"
}

export const supportsMods = (loader: ModLoaderType): boolean => {
	const found = MOD_LOADERS.find((item) => {
		return item.id === loader
	})
	return found?.supportsMods ?? false
}

export type PresetColorTagId = "emerald" | "amber" | "rose" | "violet" | "cyan"

export interface ColorTagDefinition {
	id: string
	label: string
	labelKey: TagLabelKey
	hex: string
	dotClass: string
	badgeClass: string
	borderHoverClass: string
	activeRingClass: string
	isCustom: boolean
}

export const PRESET_COLOR_TAGS: readonly ColorTagDefinition[] = [
	{
		id: "emerald",
		label: "Emerald",
		labelKey: "play.tags.emerald",
		hex: "#10b981",
		dotClass: "bg-emerald-500",
		badgeClass: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
		borderHoverClass: "hover:border-emerald-500/40",
		activeRingClass: "ring-2 ring-emerald-500/40 border-emerald-500/50",
		isCustom: false,
	},
	{
		id: "amber",
		label: "Amber",
		labelKey: "play.tags.amber",
		hex: "#f59e0b",
		dotClass: "bg-amber-500",
		badgeClass: "bg-amber-500/15 text-amber-400 border-amber-500/30",
		borderHoverClass: "hover:border-amber-500/40",
		activeRingClass: "ring-2 ring-amber-500/40 border-amber-500/50",
		isCustom: false,
	},
	{
		id: "rose",
		label: "Rose",
		labelKey: "play.tags.rose",
		hex: "#f43f5e",
		dotClass: "bg-rose-500",
		badgeClass: "bg-rose-500/15 text-rose-400 border-rose-500/30",
		borderHoverClass: "hover:border-rose-500/40",
		activeRingClass: "ring-2 ring-rose-500/40 border-rose-500/50",
		isCustom: false,
	},
	{
		id: "violet",
		label: "Violet",
		labelKey: "play.tags.violet",
		hex: "#8b5cf6",
		dotClass: "bg-violet-500",
		badgeClass: "bg-violet-500/15 text-violet-400 border-violet-500/30",
		borderHoverClass: "hover:border-violet-500/40",
		activeRingClass: "ring-2 ring-violet-500/40 border-violet-500/50",
		isCustom: false,
	},
	{
		id: "cyan",
		label: "Cyan",
		labelKey: "play.tags.cyan",
		hex: "#06b6d4",
		dotClass: "bg-cyan-500",
		badgeClass: "bg-cyan-500/15 text-cyan-400 border-cyan-500/30",
		borderHoverClass: "hover:border-cyan-500/40",
		activeRingClass: "ring-2 ring-cyan-500/40 border-cyan-500/50",
		isCustom: false,
	},
]

const LEGACY_COLOR_TAG_MAP: Record<string, PresetColorTagId> = {
	green: "emerald",
	red: "rose",
	orange: "amber",
	blue: "cyan",
	purple: "violet",
	pink: "rose",
}

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

export const getColorTagDefinition = (colorTag: string | null | undefined): ColorTagDefinition => {
	const normalized = colorTag?.trim().toLowerCase() ?? ""

	const directPreset = PRESET_COLOR_TAGS.find((tag) => {
		return tag.id === normalized
	})
	if (directPreset) {
		return directPreset
	}

	const mappedId = LEGACY_COLOR_TAG_MAP[normalized]
	if (mappedId) {
		const mappedPreset = PRESET_COLOR_TAGS.find((tag) => {
			return tag.id === mappedId
		})
		if (mappedPreset) {
			return mappedPreset
		}
	}

	if (HEX_COLOR_PATTERN.test(normalized)) {
		return {
			id: normalized,
			label: normalized.toUpperCase(),
			labelKey: "play.tags.custom",
			hex: normalized,
			dotClass: "bg-primary",
			badgeClass: "bg-primary/15 text-primary border-primary/30",
			borderHoverClass: "hover:border-primary/40",
			activeRingClass: "ring-2 ring-primary/40 border-primary/50",
			isCustom: true,
		}
	}

	return PRESET_COLOR_TAGS[0]
}

export const cyclePresetColorTag = (current: string | null | undefined): PresetColorTagId => {
	const resolved = getColorTagDefinition(current)
	const currentIndex = PRESET_COLOR_TAGS.findIndex((tag) => {
		return tag.id === resolved.id
	})
	if (currentIndex === -1) {
		return "emerald"
	}
	const nextIndex = (currentIndex + 1) % PRESET_COLOR_TAGS.length
	const nextId = PRESET_COLOR_TAGS[nextIndex].id
	if (
		nextId === "emerald" ||
		nextId === "amber" ||
		nextId === "rose" ||
		nextId === "violet" ||
		nextId === "cyan"
	) {
		return nextId
	}
	return "emerald"
}

export interface PresetIconDefinition {
	id: string
	spec: string
	label: string
}

export const PRESET_ICONS: readonly PresetIconDefinition[] = [
	{ id: "vanilla", spec: "preset:vanilla", label: "Vanilla" },
	{ id: "fabric", spec: "preset:fabric", label: "Fabric" },
	{ id: "quilt", spec: "preset:quilt", label: "Quilt" },
	{ id: "neoforge", spec: "preset:neoforge", label: "NeoForge" },
	{ id: "forge", spec: "preset:forge", label: "Forge" },
	{ id: "horizon", spec: "preset:horizon", label: "Horizon" },
]

const MAX_ICON_FILE_BYTES = 4 * 1024 * 1024

const readFileAsDataUrl = (file: Blob): Promise<string> => {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => {
			if (typeof reader.result === "string") {
				resolve(reader.result)
			} else {
				reject(new Error(i18n.t("errors.icon.readDataUrlFailed")))
			}
		}
		reader.onerror = () => {
			reject(reader.error ?? new Error(i18n.t("errors.icon.readFailed")))
		}
		reader.readAsDataURL(file)
	})
}

const renderImageToSquarePng = (dataUrl: string, targetSize = 256): Promise<string> => {
	return new Promise((resolve, reject) => {
		const img = new Image()
		img.onload = () => {
			const canvas = document.createElement("canvas")
			canvas.width = targetSize
			canvas.height = targetSize
			const ctx = canvas.getContext("2d")
			if (!ctx) {
				reject(new Error(i18n.t("errors.icon.canvasUnavailable")))
				return
			}
			const width = img.naturalWidth || targetSize
			const height = img.naturalHeight || targetSize
			const minSide = Math.min(width, height)
			const sx = Math.max(0, Math.floor((width - minSide) / 2))
			const sy = Math.max(0, Math.floor((height - minSide) / 2))
			ctx.clearRect(0, 0, targetSize, targetSize)
			ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, targetSize, targetSize)
			resolve(canvas.toDataURL("image/png"))
		}
		img.onerror = () => {
			reject(new Error(i18n.t("errors.icon.invalidImage")))
		}
		img.src = dataUrl
	})
}

export const processUploadedIconFile = async (file: File): Promise<string> => {
	if (!file.type.startsWith("image/")) {
		throw new Error(i18n.t("errors.icon.mustBeImage"))
	}
	if (file.size > MAX_ICON_FILE_BYTES) {
		throw new Error(i18n.t("errors.icon.tooLarge"))
	}

	const rawDataUrl = await readFileAsDataUrl(file)
	const squarePngDataUrl = await renderImageToSquarePng(rawDataUrl, 256)

	const isGif =
		file.type.toLowerCase() === "image/gif" ||
		rawDataUrl.toLowerCase().startsWith("data:image/gif;")

	if (isGif && file.size <= 2 * 1024 * 1024) {
		const gifCommaIdx = rawDataUrl.indexOf(",")
		const pngCommaIdx = squarePngDataUrl.indexOf(",")
		if (gifCommaIdx !== -1 && pngCommaIdx !== -1) {
			const gifBase64 = rawDataUrl.slice(gifCommaIdx + 1)
			const pngBase64 = squarePngDataUrl.slice(pngCommaIdx + 1)
			return `data:image/gif;frame=${pngBase64};base64,${gifBase64}`
		}
	}

	return squarePngDataUrl
}

const parseVersionNumbers = (versionStr: string): [number, number] | null => {
	const match = /^(\d+)\.(\d+)/.exec(versionStr.trim())
	if (!match) {
		return null
	}
	const major = Number.parseInt(match[1], 10)
	const minor = Number.parseInt(match[2], 10)
	if (Number.isNaN(major) || Number.isNaN(minor)) {
		return null
	}
	return [major, minor]
}

export const isVersionAtLeast = (
	versionStr: string,
	targetMajor: number,
	targetMinor: number,
): boolean => {
	const parsed = parseVersionNumbers(versionStr)
	if (!parsed) {
		return false
	}
	const [major, minor] = parsed
	if (major > targetMajor) {
		return true
	}
	if (major < targetMajor) {
		return false
	}
	return minor >= targetMinor
}

export const getRequiredJavaVersion = (gameVersion: string): number => {
	const parsed = parseVersionNumbers(gameVersion)
	if (!parsed) {
		return 21
	}
	const [major, minor] = parsed
	if (major > 1) {
		return 21
	}
	if (minor >= 21) {
		return 21
	}
	if (minor >= 18) {
		return 17
	}
	if (minor === 17) {
		return 16
	}
	return 8
}

export const formatPlaytimeSeconds = (
	totalSeconds: number,
	t: TFunction = i18n.t,
	locale?: string,
): string => {
	return formatDurationSeconds(totalSeconds, t, locale)
}

export const formatRelativeTimestamp = (
	timestampSeconds: number | null | undefined,
	neverLabel?: string,
	t: TFunction = i18n.t,
	locale?: string,
): string => {
	return formatRelativeTimestampLocalized(
		timestampSeconds,
		neverLabel ?? t("common.never"),
		t,
		locale,
	)
}

const HORIZON_HASH_SUFFIX_PATTERN = /\s*\([0-9a-f]{7,}(?:,\s*integration\s+[0-9a-f]{7,})?\)\s*$/i

export const formatHorizonReleaseLabel = (release: { name: string; tag: string }): string => {
	const raw = (release.name || release.tag).trim()
	const cleaned = raw.replace(HORIZON_HASH_SUFFIX_PATTERN, "").trim()
	return cleaned.length > 0 ? cleaned : raw
}

export const formatDefaultInstanceName = (
	loader: ModLoaderType,
	displayVersion: string,
): string => {
	const loaderLabel = getLoaderLabel(loader)
	const trimmedVersion = displayVersion.trim()
	if (trimmedVersion.toLowerCase().startsWith(`${loaderLabel.toLowerCase()} `)) {
		return trimmedVersion
	}
	return `${loaderLabel} ${trimmedVersion}`
}
