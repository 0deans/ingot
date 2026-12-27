import { Download } from "lucide-react"
import { useTranslation } from "react-i18next"
import { formatCompactNumber, formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"

interface DownloadCountProps {
	count: number
}

const DownloadCount = ({ count }: DownloadCountProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const compact = formatCompactNumber(count, locale)
	const exact = formatNumber(count, locale)
	const accessibleLabel = t("modpacks.downloadsCount", { count, downloads: exact })

	return (
		<span
			className="inline-flex min-w-0 items-center gap-1"
			aria-label={accessibleLabel}
			title={accessibleLabel}
		>
			<Download aria-hidden="true" className="size-3 shrink-0" />
			<span>{t("modpacks.downloadsCount", { count, downloads: compact })}</span>
		</span>
	)
}

export default DownloadCount
