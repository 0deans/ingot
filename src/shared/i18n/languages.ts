import { z } from "zod"
import { formatDate, formatNumber, formatTime } from "@/shared/i18n/formatters"
import { i18n } from "@/shared/i18n/i18n"

export const APP_LOCALES = [
	"en",
	"be",
	"zh",
	"cs",
	"nl",
	"fr",
	"de",
	"hu",
	"id",
	"it",
	"ja",
	"kk",
	"ko",
	"pl",
	"pt",
	"ro",
	"ru",
	"es",
	"sv",
	"tr",
	"uk",
	"vi",
] as const

export type AppLocaleCode = (typeof APP_LOCALES)[number]
export type LauncherLanguagePreference = "system" | AppLocaleCode

export const appLocaleSchema = z.enum(APP_LOCALES)
export const languagePreferenceSchema = z.union([z.literal("system"), appLocaleSchema])

export interface AppLanguageMeta {
	code: AppLocaleCode
	nativeName: string
	englishName: string
}

export type LanguageNameKey = `settings.language.names.${AppLocaleCode}`

export const LANGUAGE_NAME_KEYS: Record<AppLocaleCode, LanguageNameKey> = {
	en: "settings.language.names.en",
	be: "settings.language.names.be",
	zh: "settings.language.names.zh",
	cs: "settings.language.names.cs",
	nl: "settings.language.names.nl",
	fr: "settings.language.names.fr",
	de: "settings.language.names.de",
	hu: "settings.language.names.hu",
	id: "settings.language.names.id",
	it: "settings.language.names.it",
	ja: "settings.language.names.ja",
	kk: "settings.language.names.kk",
	ko: "settings.language.names.ko",
	pl: "settings.language.names.pl",
	pt: "settings.language.names.pt",
	ro: "settings.language.names.ro",
	ru: "settings.language.names.ru",
	es: "settings.language.names.es",
	sv: "settings.language.names.sv",
	tr: "settings.language.names.tr",
	uk: "settings.language.names.uk",
	vi: "settings.language.names.vi",
}

export const APP_LANGUAGES: readonly AppLanguageMeta[] = [
	{ code: "en", nativeName: "English", englishName: "English" },
	{ code: "be", nativeName: "Беларуская", englishName: "Belarusian" },
	{ code: "zh", nativeName: "简体中文", englishName: "Chinese (Simplified)" },
	{ code: "cs", nativeName: "Čeština", englishName: "Czech" },
	{ code: "nl", nativeName: "Nederlands", englishName: "Dutch" },
	{ code: "fr", nativeName: "Français", englishName: "French" },
	{ code: "de", nativeName: "Deutsch", englishName: "German" },
	{ code: "hu", nativeName: "Magyar", englishName: "Hungarian" },
	{ code: "id", nativeName: "Bahasa Indonesia", englishName: "Indonesian" },
	{ code: "it", nativeName: "Italiano", englishName: "Italian" },
	{ code: "ja", nativeName: "日本語", englishName: "Japanese" },
	{ code: "kk", nativeName: "Қазақша", englishName: "Kazakh" },
	{ code: "ko", nativeName: "한국어", englishName: "Korean" },
	{ code: "pl", nativeName: "Polski", englishName: "Polish" },
	{ code: "pt", nativeName: "Português", englishName: "Portuguese" },
	{ code: "ro", nativeName: "Română", englishName: "Romanian" },
	{ code: "ru", nativeName: "Русский", englishName: "Russian" },
	{ code: "es", nativeName: "Español", englishName: "Spanish" },
	{ code: "sv", nativeName: "Svenska", englishName: "Swedish" },
	{ code: "tr", nativeName: "Türkçe", englishName: "Turkish" },
	{ code: "uk", nativeName: "Українська", englishName: "Ukrainian" },
	{ code: "vi", nativeName: "Tiếng Việt", englishName: "Vietnamese" },
]

const SAMPLE_PREVIEW_DATE = new Date("2026-11-17T14:30:00Z")
const SAMPLE_SIZE_GB = 2.45
const SAMPLE_MOD_COUNT = 12480

const matchSupportedLocale = (rawLocale: string): AppLocaleCode | undefined => {
	const normalized = rawLocale.trim().toLowerCase()
	if (!normalized) {
		return undefined
	}

	const directMatch = appLocaleSchema.safeParse(normalized)
	if (directMatch.success) {
		return directMatch.data
	}

	const primarySubtag = normalized.split(/[-_]/)[0]
	const primaryMatch = appLocaleSchema.safeParse(primarySubtag)
	if (primaryMatch.success) {
		return primaryMatch.data
	}

	return undefined
}

export const detectSystemLocale = (
	navigatorLanguages?: readonly string[],
	navigatorLanguage?: string,
): AppLocaleCode => {
	const candidates: string[] = []
	if (navigatorLanguages) {
		for (const item of navigatorLanguages) {
			candidates.push(item)
		}
	} else if (typeof navigator !== "undefined" && Array.isArray(navigator.languages)) {
		for (const item of navigator.languages) {
			candidates.push(item)
		}
	}

	if (navigatorLanguage) {
		candidates.push(navigatorLanguage)
	} else if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
		candidates.push(navigator.language)
	}

	for (const candidate of candidates) {
		const matched = matchSupportedLocale(candidate)
		if (matched) {
			return matched
		}
	}

	return "en"
}

export const resolveEffectiveLocale = (
	preference: LauncherLanguagePreference,
	systemLocale: AppLocaleCode = detectSystemLocale(),
): AppLocaleCode => {
	if (preference === "system") {
		return systemLocale
	}
	return preference
}

export const findLanguageMeta = (code: AppLocaleCode): AppLanguageMeta => {
	const found = APP_LANGUAGES.find((lang) => {
		return lang.code === code
	})
	return found ?? APP_LANGUAGES[0]
}

export const filterLanguages = (
	query: string,
	getLocalizedName?: (code: AppLocaleCode) => string,
): readonly AppLanguageMeta[] => {
	const normalized = query.trim().toLowerCase()
	if (!normalized) {
		return APP_LANGUAGES
	}

	return APP_LANGUAGES.filter((lang) => {
		const localized = getLocalizedName ? getLocalizedName(lang.code).toLowerCase() : ""
		return (
			lang.nativeName.toLowerCase().includes(normalized) ||
			lang.englishName.toLowerCase().includes(normalized) ||
			lang.code.toLowerCase().includes(normalized) ||
			localized.includes(normalized)
		)
	})
}

export interface LocaleFormatPreview {
	dateSample: string
	timeSample: string
	sizeSample: string
	numberSample: string
}

export const formatLocalePreview = (localeCode: AppLocaleCode): LocaleFormatPreview => {
	const dateSample = formatDate(SAMPLE_PREVIEW_DATE, localeCode, {
		year: "numeric",
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	})
	const timeSample = formatTime(SAMPLE_PREVIEW_DATE, localeCode, {
		hour: "2-digit",
		minute: "2-digit",
		timeZone: "UTC",
	})
	const sizeNumber = formatNumber(SAMPLE_SIZE_GB, localeCode, {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})
	const numberSample = formatNumber(SAMPLE_MOD_COUNT, localeCode)
	const sizeSample = i18n.t("units.memory.gb", { value: sizeNumber })

	return {
		dateSample,
		timeSample,
		sizeSample,
		numberSample,
	}
}
