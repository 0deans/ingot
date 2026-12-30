import { Download } from "lucide-react"
import { useTranslation } from "react-i18next"
import { formatCompactNumber, formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"

interface DownloadCountProps {
	count: number
	className?: string
}

const DownloadCount = ({ count, className }: DownloadCountProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const compact = formatCompactNumber(count, locale)
	const exact = formatNumber(count, locale)
	const accessibleLabel = t("modpacks.downloadsCount", { count, downloads: exact })

	return (
		<span
			className={cn("inline-flex max-w-full min-w-0 items-center gap-1", className)}
			aria-label={accessibleLabel}
			title={accessibleLabel}
		>
			<Download aria-hidden="true" className="size-3 shrink-0" />
			<span className="truncate">
				{t("modpacks.downloadsCount", { count, downloads: compact })}
			</span>
		</span>
	)
}

export default DownloadCount
