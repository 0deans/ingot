import { useTranslation } from "react-i18next"
import ServerMetricChart from "@/features/servers/components/ServerMetricChart"

interface ServerPlayerHistoryProps {
	capacity?: number
	values?: readonly number[]
}

const ServerPlayerHistory = ({ capacity = 1, values = [] }: ServerPlayerHistoryProps) => {
	const { t, i18n } = useTranslation()

	const number = new Intl.NumberFormat(i18n.resolvedLanguage)

	return (
		<ServerMetricChart
			label={t("servers.overview.playerHistory", { defaultValue: "Players online" })}
			values={values}
			max={Math.max(1, capacity, ...values)}
			format={(value) => {
				return number.format(value)
			}}
		/>
	)
}

export default ServerPlayerHistory
