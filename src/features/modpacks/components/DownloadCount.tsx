import { Download } from "lucide-react"
import { useTranslation } from "react-i18next"

interface DownloadCountProps {
	count: number
}

interface CountFormatters {
	compact: Intl.NumberFormat
	exact: Intl.NumberFormat
}

const formattersByLocale = new Map<string, CountFormatters>()

const getCountFormatters = (locale: string): CountFormatters => {
	const existing = formattersByLocale.get(locale)
	if (existing) {
		return existing
	}
	const created: CountFormatters = {
		compact: new Intl.NumberFormat(locale, {
			notation: "compact",
			maximumFractionDigits: 1,
		}),
		exact: new Intl.NumberFormat(locale),
	}
	formattersByLocale.set(locale, created)
	return created
}

const DownloadCount = ({ count }: DownloadCountProps) => {
	const { t, i18n } = useTranslation()

	const locale = i18n.resolvedLanguage ?? i18n.language
	const formatters = getCountFormatters(locale)
	const compact = formatters.compact.format(count)
	const exact = formatters.exact.format(count)
	const accessibleLabel = t("modpacks.downloadsCount", { downloads: exact })

	return (
		<span
			className="inline-flex min-w-0 items-center gap-1"
			aria-label={accessibleLabel}
			title={accessibleLabel}
		>
			<Download aria-hidden="true" className="size-3 shrink-0" />
			<span>{t("modpacks.downloadsCount", { downloads: compact })}</span>
		</span>
	)
}

export default DownloadCount
