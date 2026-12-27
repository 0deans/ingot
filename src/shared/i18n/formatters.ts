import type { TFunction } from "i18next"
import { i18n } from "@/shared/i18n/i18n"
import { getActiveLocale } from "@/shared/i18n/locale"

const resolveLocale = (locale?: string): string => {
	if (locale && locale.trim().length > 0) {
		return locale
	}
	return getActiveLocale()
}

const numberFormatters = new Map<string, Intl.NumberFormat>()

const getNumberFormatter = (
	locale: string,
	options?: Intl.NumberFormatOptions,
): Intl.NumberFormat => {
	const cacheKey = options ? `${locale}:${JSON.stringify(options)}` : locale
	const existing = numberFormatters.get(cacheKey)
	if (existing) {
		return existing
	}
	let formatter: Intl.NumberFormat
	try {
		formatter = new Intl.NumberFormat(locale, options)
	} catch {
		formatter = new Intl.NumberFormat("en", options)
	}
	numberFormatters.set(cacheKey, formatter)
	return formatter
}

export const formatNumber = (
	value: number,
	locale?: string,
	options?: Intl.NumberFormatOptions,
): string => {
	const resolved = resolveLocale(locale)
	return getNumberFormatter(resolved, options).format(value)
}

export const formatCompactNumber = (
	value: number,
	locale?: string,
	maximumFractionDigits = 1,
): string => {
	return formatNumber(value, locale, {
		notation: "compact",
		maximumFractionDigits,
	})
}

export const formatPercent = (
	fraction: number,
	locale?: string,
	options?: Omit<Intl.NumberFormatOptions, "style">,
): string => {
	return formatNumber(fraction, locale, { style: "percent", ...options })
}

export const formatBytes = (bytes: number, locale?: string, t: TFunction = i18n.t): string => {
	const resolved = resolveLocale(locale)
	if (bytes < 1024) {
		const value = formatNumber(bytes, resolved, { maximumFractionDigits: 0 })
		return t("units.bytes.b", { value })
	}
	if (bytes < 1024 * 1024) {
		const value = formatNumber(bytes / 1024, resolved, {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		})
		return t("units.bytes.kb", { value })
	}
	if (bytes < 1024 ** 3) {
		const value = formatNumber(bytes / 1024 ** 2, resolved, {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		})
		return t("units.bytes.mb", { value })
	}
	if (bytes < 1024 ** 4) {
		const value = formatNumber(bytes / 1024 ** 3, resolved, {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		})
		return t("units.bytes.gb", { value })
	}
	const value = formatNumber(bytes / 1024 ** 4, resolved, {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	})
	return t("units.bytes.tb", { value })
}

export const formatMegabytes = (
	mb: number,
	locale?: string,
	options?: Intl.NumberFormatOptions,
	t: TFunction = i18n.t,
): string => {
	const value = formatNumber(mb, locale, options)
	return t("units.memory.mb", { value })
}

export const formatGigabytes = (
	gb: number,
	locale?: string,
	options?: Intl.NumberFormatOptions,
	t: TFunction = i18n.t,
): string => {
	const value = formatNumber(gb, locale, options)
	return t("units.memory.gb", { value })
}

export const formatGigabytesNumber = (mb: number, locale?: string): string => {
	const gb = mb / 1024
	const isWhole = Number.isInteger(gb)
	return formatNumber(gb, locale, {
		minimumFractionDigits: 0,
		maximumFractionDigits: isWhole ? 0 : 1,
	})
}

export const formatRamAllocation = (mb: number, locale?: string, t: TFunction = i18n.t): string => {
	const gbValue = formatGigabytesNumber(mb, locale)
	const mbValue = formatNumber(mb, locale, { maximumFractionDigits: 0 })
	return t("units.memory.gbWithMb", { gb: gbValue, mb: mbValue })
}

export const formatPixels = (px: number, locale?: string, t: TFunction = i18n.t): string => {
	const value = formatNumber(px, locale, { maximumFractionDigits: 0 })
	return t("units.pixels", { value })
}

export const formatRem = (
	rem: number,
	locale?: string,
	digits?: number,
	t: TFunction = i18n.t,
): string => {
	const options: Intl.NumberFormatOptions =
		digits === undefined
			? { maximumFractionDigits: 4 }
			: { minimumFractionDigits: digits, maximumFractionDigits: digits }
	const value = formatNumber(rem, locale, options)
	return t("units.rem", { value })
}

export const formatList = (
	items: readonly string[],
	locale?: string,
	type: Intl.ListFormatType = "conjunction",
	style: Intl.ListFormatStyle = "long",
): string => {
	if (items.length === 0) {
		return ""
	}
	const resolved = resolveLocale(locale)
	try {
		return new Intl.ListFormat(resolved, { style, type }).format(items)
	} catch {
		return items.join(", ")
	}
}

export const formatDate = (
	value: Date | number | string,
	locale?: string,
	options?: Intl.DateTimeFormatOptions,
): string => {
	const date = value instanceof Date ? value : new Date(value)
	if (Number.isNaN(date.getTime())) {
		return typeof value === "string" ? value : ""
	}
	const resolved = resolveLocale(locale)
	try {
		return new Intl.DateTimeFormat(resolved, options).format(date)
	} catch {
		return new Intl.DateTimeFormat("en", options).format(date)
	}
}

export const formatDateTime = (
	value: Date | number | string,
	locale?: string,
	options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string => {
	return formatDate(value, locale, options)
}

export const formatTime = (
	value: Date | number | string,
	locale?: string,
	options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" },
): string => {
	return formatDate(value, locale, options)
}

export const compareLocaleStrings = (a: string, b: string, locale?: string): number => {
	const resolved = resolveLocale(locale)
	try {
		return a.localeCompare(b, resolved)
	} catch {
		return a.localeCompare(b, "en")
	}
}

export const formatDurationSeconds = (
	totalSeconds: number,
	t: TFunction = i18n.t,
	locale?: string,
): string => {
	const resolved = resolveLocale(locale)
	if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
		const value = formatNumber(0, resolved, { maximumFractionDigits: 0 })
		return t("units.duration.minutes", { value })
	}
	const totalMinutes = Math.floor(totalSeconds / 60)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	if (hours <= 0) {
		const value = formatNumber(totalMinutes, resolved, { maximumFractionDigits: 0 })
		return t("units.duration.minutes", { value })
	}
	const formattedHours = formatNumber(hours, resolved, { maximumFractionDigits: 0 })
	if (minutes === 0) {
		return t("units.duration.hours", { value: formattedHours })
	}
	const formattedMinutes = formatNumber(minutes, resolved, { maximumFractionDigits: 0 })
	return t("units.duration.hoursMinutes", { hours: formattedHours, minutes: formattedMinutes })
}

export const formatRelativeTimestampLocalized = (
	timestampSeconds: number | null | undefined,
	neverLabel?: string,
	t: TFunction = i18n.t,
	locale?: string,
): string => {
	if (timestampSeconds === null || timestampSeconds === undefined || timestampSeconds <= 0) {
		return neverLabel ?? t("common.never")
	}
	const resolved = resolveLocale(locale)
	const nowSeconds = Math.floor(Date.now() / 1000)
	const diffSeconds = Math.max(0, nowSeconds - timestampSeconds)

	if (diffSeconds < 60) {
		return t("common.justNow")
	}
	const diffMinutes = Math.floor(diffSeconds / 60)
	if (diffMinutes < 60) {
		return t("play.lastPlayed.minutesAgoShort", {
			count: diffMinutes,
			formattedCount: formatNumber(diffMinutes, resolved),
		})
	}
	const diffHours = Math.floor(diffMinutes / 60)
	if (diffHours < 24) {
		return t("play.lastPlayed.hoursAgoShort", {
			count: diffHours,
			formattedCount: formatNumber(diffHours, resolved),
		})
	}
	const diffDays = Math.floor(diffHours / 24)
	if (diffDays < 30) {
		return t("play.lastPlayed.daysAgoShort", {
			count: diffDays,
			formattedCount: formatNumber(diffDays, resolved),
		})
	}
	return formatDate(timestampSeconds * 1000, resolved)
}
