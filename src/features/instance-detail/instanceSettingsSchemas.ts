import { z } from "zod"
import type { AndroidRenderer, InstanceConfig, SyncSettings } from "@/bindings"
import { compareLocaleStrings } from "@/shared/i18n/formatters"
import { i18nMessage } from "@/shared/i18n/formI18n"

export const instanceNameFieldSchema = z
	.string()
	.trim()
	.min(1, i18nMessage("instances.validation.nameRequired"))

export const instanceSettingsSchema = z
	.object({
		name: instanceNameFieldSchema,
		group: z.string(),
		colorTag: z.string(),
		icon: z.string(),
		playtimeHours: z.number().min(0),
		playtimeMinutes: z.number().min(0).max(59),
		overrideMemory: z.boolean(),
		memoryMinMb: z.number().min(256, i18nMessage("instances.validation.minRamTooLow")),
		memoryMaxMb: z.number().min(256, i18nMessage("instances.validation.maxRamTooLow")),
		javaPath: z.string(),
		jvmArgsText: z.string(),
		androidRenderer: z.enum(["opengles3_ltw", "opengles2"]),
		overrideWindow: z.boolean(),
		fullscreen: z.boolean(),
		windowWidth: z.number().min(320, i18nMessage("instances.validation.windowWidthTooSmall")),
		windowHeight: z.number().min(240, i18nMessage("instances.validation.windowHeightTooSmall")),
		overrideSync: z.boolean(),
		syncOptions: z.boolean(),
		syncServers: z.boolean(),
		syncResourcePacks: z.boolean(),
		syncCommandHistory: z.boolean(),
		syncCreativeHotbars: z.boolean(),
	})
	.refine(
		(values) => {
			return !values.overrideMemory || values.memoryMinMb <= values.memoryMaxMb
		},
		{
			message: i18nMessage("instances.validation.minRamExceedsMax"),
			path: ["memoryMinMb"],
		},
	)

export type InstanceSettingsFormValues = z.infer<typeof instanceSettingsSchema>

export interface GlobalInstanceSettingsDefaults {
	minRamMb: number
	maxRamMb: number
	fullscreen: boolean
	width: number
	height: number
	sync: SyncSettings | undefined
}

export const buildInstanceSettingsDefaults = (
	instance: InstanceConfig | undefined,
	globals: GlobalInstanceSettingsDefaults,
): InstanceSettingsFormValues => {
	const totalMinutes = instance ? Math.floor(instance.totalPlayTimeSeconds / 60) : 0
	const initialHours = Math.floor(totalMinutes / 60)
	const initialMinutes = totalMinutes % 60
	const overrideMemory =
		instance?.memoryMinMb !== null &&
		instance?.memoryMinMb !== undefined &&
		instance?.memoryMaxMb !== null &&
		instance?.memoryMaxMb !== undefined
	const overrideWindow = instance?.fullscreen !== null && instance?.fullscreen !== undefined
	const overrideSync = instance?.syncOptions !== null && instance?.syncOptions !== undefined

	return {
		name: instance?.name ?? "",
		group: instance?.group ?? "",
		colorTag: instance?.colorTag ?? "emerald",
		icon: instance?.icon ?? "",
		playtimeHours: initialHours,
		playtimeMinutes: initialMinutes,
		overrideMemory,
		memoryMinMb: instance?.memoryMinMb ?? globals.minRamMb,
		memoryMaxMb: instance?.memoryMaxMb ?? globals.maxRamMb,
		javaPath: instance?.javaPath ?? "",
		jvmArgsText: instance?.jvmArgs?.join(" ") ?? "",
		androidRenderer: instance?.androidRenderer ?? "opengles3_ltw",
		overrideWindow,
		fullscreen: instance?.fullscreen ?? globals.fullscreen,
		windowWidth: instance?.windowWidth ?? globals.width,
		windowHeight: instance?.windowHeight ?? globals.height,
		overrideSync,
		syncOptions: instance?.syncOptions ?? globals.sync?.syncOptions ?? false,
		syncServers: instance?.syncServers ?? globals.sync?.syncServers ?? false,
		syncResourcePacks: instance?.syncResourcePacks ?? globals.sync?.syncResourcePacks ?? false,
		syncCommandHistory: instance?.syncCommandHistory ?? globals.sync?.syncCommandHistory ?? false,
		syncCreativeHotbars:
			instance?.syncCreativeHotbars ?? globals.sync?.syncCreativeHotbars ?? false,
	}
}

export const buildUpdatedInstanceConfig = (
	instance: InstanceConfig,
	value: InstanceSettingsFormValues,
): InstanceConfig => {
	const trimmedName = value.name.trim()
	const trimmedGroup = value.group.trim()
	const trimmedColorTag = value.colorTag.trim()
	const trimmedIcon = value.icon.trim()
	const trimmedJavaPath = value.javaPath.trim()
	const splitArgs = value.jvmArgsText.trim().split(/\s+/)
	const parsedJvmArgs = splitArgs.filter((arg) => {
		return arg.length > 0
	})

	return {
		...instance,
		name: trimmedName,
		group: trimmedGroup.length > 0 ? trimmedGroup : null,
		colorTag: trimmedColorTag.length > 0 ? trimmedColorTag : null,
		icon: trimmedIcon.length > 0 ? trimmedIcon : null,
		totalPlayTimeSeconds: (value.playtimeHours * 60 + value.playtimeMinutes) * 60,
		memoryMinMb: value.overrideMemory ? value.memoryMinMb : null,
		memoryMaxMb: value.overrideMemory ? value.memoryMaxMb : null,
		javaPath: trimmedJavaPath.length > 0 ? trimmedJavaPath : null,
		jvmArgs: parsedJvmArgs.length > 0 ? parsedJvmArgs : null,
		androidRenderer: value.androidRenderer satisfies AndroidRenderer,
		fullscreen: value.overrideWindow ? value.fullscreen : null,
		windowWidth: value.overrideWindow ? value.windowWidth : null,
		windowHeight: value.overrideWindow ? value.windowHeight : null,
		syncOptions: value.overrideSync ? value.syncOptions : null,
		syncServers: value.overrideSync ? value.syncServers : null,
		syncResourcePacks: value.overrideSync ? value.syncResourcePacks : null,
		syncCommandHistory: value.overrideSync ? value.syncCommandHistory : null,
		syncCreativeHotbars: value.overrideSync ? value.syncCreativeHotbars : null,
	}
}

export const collectExistingGroups = (instances: readonly InstanceConfig[]): string[] => {
	const rawGroups = instances.map((item) => {
		return item.group?.trim() ?? ""
	})
	const nonEmptyGroups = rawGroups.filter((group) => {
		return group.length > 0
	})
	const uniqueGroups = Array.from(new Set(nonEmptyGroups))
	return uniqueGroups.sort((a, b) => {
		return compareLocaleStrings(a, b)
	})
}

export const countEnabledSyncCategories = (sync: SyncSettings | undefined): number => {
	const flags = [
		sync?.syncOptions,
		sync?.syncServers,
		sync?.syncResourcePacks,
		sync?.syncCommandHistory,
		sync?.syncCreativeHotbars,
	]
	return flags.filter(Boolean).length
}
