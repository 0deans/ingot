import { useTranslation } from "react-i18next"
import ServerMetricChart from "@/features/servers/components/ServerMetricChart"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"

interface ServerPlayerHistoryProps {
	capacity?: number
	values?: readonly number[]
}

const ServerPlayerHistory = ({ capacity = 1, values = [] }: ServerPlayerHistoryProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	return (
		<ServerMetricChart
			label={t("servers.overview.playerHistory")}
			values={values}
			max={Math.max(1, capacity, ...values)}
			format={(value) => {
				return formatNumber(value, locale)
			}}
		/>
	)
}

export default ServerPlayerHistory
