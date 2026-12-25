import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { RemoteServerMetrics, RemoteStreamErrorCode } from "@/bindings"
import type { RemoteSubscriptionStatus } from "@/features/servers/api/remoteServersApi"
import ServerMetricChart from "@/features/servers/components/ServerMetricChart"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"

interface RemoteMetricsPanelProps {
	status: RemoteSubscriptionStatus
	metrics: RemoteServerMetrics | null
	history: readonly RemoteServerMetrics[]
	streamError: RemoteStreamErrorCode | null
	setupError: unknown
}

const formatMetricTimestamp = (unixMs: number, language: string | undefined): string => {
	try {
		return new Intl.DateTimeFormat(language, {
			timeStyle: "medium",
		}).format(new Date(unixMs))
	} catch {
		return new Date(unixMs).toISOString()
	}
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
	const { t, i18n } = useTranslation()

	const decimalFormat = useMemo(() => {
		return new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 1 })
	}, [i18n.resolvedLanguage])

	const integerFormat = useMemo(() => {
		return new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 0 })
	}, [i18n.resolvedLanguage])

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
			label: t("servers.overview.cpu", { defaultValue: "CPU" }),
			values: cpuValues,
			max: 100,
			format: (value: number) => {
				return `${decimalFormat.format(value)}%`
			},
		},
		{
			label: t("servers.overview.memoryUsed", { defaultValue: "Memory used" }),
			values: memoryValues,
			max: Math.max(1, ...observedMemory),
			format: (value: number) => {
				return `${decimalFormat.format(value)} MB`
			},
		},
		{
			label: t("servers.overview.playerHistory", { defaultValue: "Players online" }),
			values: playerValues,
			max: Math.max(1, ...observedPlayers),
			format: integerFormat.format,
		},
		{
			label: t("servers.overview.tps", { defaultValue: "TPS" }),
			values: tpsValues,
			max: 20,
			format: decimalFormat.format,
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
				<h2 className="text-sm font-semibold">
					{t("servers.overview.performance", { defaultValue: "Performance" })}
				</h2>
				{metrics !== null && (
					<span className="text-xs text-muted-foreground">
						{t("servers.remote.metrics.sampledAt", {
							time: formatMetricTimestamp(metrics.sampleTimeUnixMs, i18n.resolvedLanguage),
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
