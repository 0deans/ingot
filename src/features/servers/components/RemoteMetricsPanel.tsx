import { useTranslation } from "react-i18next"
import type { RemoteServerMetrics, RemoteStreamErrorCode } from "@/bindings"
import type { RemoteSubscriptionStatus } from "@/features/servers/api/remoteServersApi"
import ServerMetricChart from "@/features/servers/components/ServerMetricChart"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatMegabytes, formatNumber, formatPercent, formatTime } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"

interface RemoteMetricsPanelProps {
	status: RemoteSubscriptionStatus
	metrics: RemoteServerMetrics | null
	history: readonly RemoteServerMetrics[]
	streamError: RemoteStreamErrorCode | null
	setupError: unknown
}

const hasObservedValue = (values: readonly (number | null)[]): boolean => {
	return values.some((value) => {
		return value !== null
	})
}

const RemoteMetricsPanel = ({
	status,
	metrics,
	history,
	streamError,
	setupError,
}: RemoteMetricsPanelProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const cpuValues = history.map((sample) => {
		return sample.cpuPercent
	})
	const memoryValues = history.map((sample) => {
		return sample.memoryMb
	})
	const playerValues = history.map((sample) => {
		return sample.onlinePlayers
	})
	const tpsValues = history.map((sample) => {
		return sample.tps
	})

	const observedMemory = memoryValues.filter((value): value is number => {
		return value !== null
	})
	const observedPlayers = playerValues.filter((value): value is number => {
		return value !== null
	})

	const charts = [
		{
			label: t("servers.overview.cpu"),
			values: cpuValues,
			max: 100,
			format: (value: number) => {
				return formatPercent(value / 100, locale, { maximumFractionDigits: 1 })
			},
		},
		{
			label: t("servers.overview.memoryUsed"),
			values: memoryValues,
			max: Math.max(1, ...observedMemory),
			format: (value: number) => {
				return formatMegabytes(value, locale, { maximumFractionDigits: 1 }, t)
			},
		},
		{
			label: t("servers.overview.playerHistory"),
			values: playerValues,
			max: Math.max(1, ...observedPlayers),
			format: (value: number) => {
				return formatNumber(value, locale, { maximumFractionDigits: 0 })
			},
		},
		{
			label: t("servers.overview.tps"),
			values: tpsValues,
			max: 20,
			format: (value: number) => {
				return formatNumber(value, locale, { maximumFractionDigits: 1 })
			},
		},
	]
	const visibleCharts = charts.filter((chart) => {
		return hasObservedValue(chart.values)
	})
	const unavailable = charts.filter((chart) => {
		return metrics !== null && chart.values.at(-1) == null
	})

	return (
		<section className="@container flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-sm font-semibold">{t("servers.overview.performance")}</h2>
				{metrics !== null && (
					<span className="text-xs text-muted-foreground">
						{t("servers.remote.metrics.sampledAt", {
							time: formatTime(metrics.sampleTimeUnixMs, locale, { timeStyle: "medium" }),
						})}
					</span>
				)}
			</div>

			{(status === "subscribing" || status === "reconciling") && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.metrics.subscribing")}
				</p>
			)}

			{status === "error" && (
				<p role="alert" className="text-xs text-destructive">
					{streamError !== null
						? t(`servers.remote.streamErrors.${streamError}`)
						: getApiErrorMessage(setupError, t("servers.remote.metrics.failed"))}
				</p>
			)}

			{metrics === null && status === "active" && (
				<p className="text-xs text-muted-foreground">{t("servers.remote.metrics.noSamples")}</p>
			)}

			{visibleCharts.length > 0 && (
				<div
					className={cn(
						"grid min-w-0 grid-cols-1 gap-3",
						visibleCharts.length > 1 && "@md:grid-cols-2",
						visibleCharts.length === 3 && "@3xl:grid-cols-3",
						visibleCharts.length === 4 && "@4xl:grid-cols-4",
					)}
				>
					{visibleCharts.map((chart) => {
						return <ServerMetricChart key={chart.label} {...chart} />
					})}
				</div>
			)}
			{unavailable.length > 0 && (
				<dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
					{unavailable.map(({ label }) => {
						return (
							<div key={label} className="flex items-center gap-2">
								<dt>{label}</dt>
								<dd>{t("servers.remote.metrics.unavailable")}</dd>
							</div>
						)
					})}
				</dl>
			)}
		</section>
	)
}

export default RemoteMetricsPanel
