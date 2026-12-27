import { useTranslation } from "react-i18next"
import { i18n } from "@/shared/i18n/i18n"
import { appLocaleSchema, type AppLocaleCode } from "@/shared/i18n/languages"

const parseAppLocale = (raw: string | undefined): AppLocaleCode | undefined => {
	if (!raw) {
		return undefined
	}
	const normalized = raw.trim().toLowerCase()
	if (!normalized) {
		return undefined
	}
	const direct = appLocaleSchema.safeParse(normalized)
	if (direct.success) {
		return direct.data
	}
	const primary = normalized.split(/[-_]/)[0]
	const matched = appLocaleSchema.safeParse(primary)
	if (matched.success) {
		return matched.data
	}
	return undefined
}

export const getActiveLocale = (): AppLocaleCode => {
	return parseAppLocale(i18n.resolvedLanguage) ?? parseAppLocale(i18n.language) ?? "en"
}

export const useAppLocale = (): AppLocaleCode => {
	const { i18n: activeI18n } = useTranslation()
	return parseAppLocale(activeI18n.resolvedLanguage) ?? parseAppLocale(activeI18n.language) ?? "en"
}
