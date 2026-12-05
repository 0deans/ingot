import { Download } from "lucide-react"
import { useTranslation } from "react-i18next"

interface DownloadCountProps {
	count: number
}

const DownloadCount = ({ count }: DownloadCountProps) => {
	const { t, i18n } = useTranslation()

	const locale = i18n.resolvedLanguage ?? i18n.language
	const compact = new Intl.NumberFormat(locale, {
		notation: "compact",
		maximumFractionDigits: 1,
	}).format(count)
	const exact = new Intl.NumberFormat(locale).format(count)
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
