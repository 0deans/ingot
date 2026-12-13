import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { RemoteServerMetrics, RemoteStreamErrorCode } from "@/bindings"
import type { RemoteSubscriptionStatus } from "@/features/servers/api/remoteServersApi"
import ServerMetricChart from "@/features/servers/components/ServerMetricChart"
import { getApiErrorMessage } from "@/shared/api/apiError"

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

	const formatMetricField = (
		value: number | null,
		formatter: (numericValue: number) => string,
	): string => {
		if (metrics === null) {
			return "—"
		}
		if (value === null) {
			return t("servers.remote.metrics.unavailable")
		}
		return formatter(value)
	}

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

	const hasAnyChart =
		hasObservedValue(cpuValues) ||
		hasObservedValue(memoryValues) ||
		hasObservedValue(playerValues) ||
		hasObservedValue(tpsValues)

	const summaryCards = [
		{
			id: "cpu",
			label: t("servers.overview.cpu", { defaultValue: "CPU" }),
			value: formatMetricField(metrics?.cpuPercent ?? null, (value) => {
				return `${decimalFormat.format(value)}%`
			}),
		},
		{
			id: "memory",
			label: t("servers.overview.memoryUsed", { defaultValue: "Memory used" }),
			value: formatMetricField(metrics?.memoryMb ?? null, (value) => {
				return `${decimalFormat.format(value)} MB`
			}),
		},
		{
			id: "players",
			label: t("servers.overview.playerHistory", { defaultValue: "Players online" }),
			value: formatMetricField(metrics?.onlinePlayers ?? null, (value) => {
				return integerFormat.format(value)
			}),
		},
		{
			id: "tps",
			label: t("servers.overview.tps", { defaultValue: "TPS" }),
			value: formatMetricField(metrics?.tps ?? null, (value) => {
				return decimalFormat.format(value)
			}),
		},
	]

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

			<dl className="grid grid-cols-2 gap-2.5 @xl:grid-cols-4">
				{summaryCards.map((card) => {
					return (
						<div
							key={card.id}
							className="rounded-xl border border-border bg-background/60 px-3 py-2.5"
						>
							<dt className="text-xs text-muted-foreground">{card.label}</dt>
							<dd className="mt-1 text-sm font-semibold tabular-nums">{card.value}</dd>
						</div>
					)
				})}
			</dl>

			{metrics === null && status === "active" && (
				<p className="text-xs text-muted-foreground">{t("servers.remote.metrics.noSamples")}</p>
			)}

			{hasAnyChart && (
				<div className="grid min-w-0 grid-cols-1 gap-3 @md:grid-cols-2 @4xl:grid-cols-4">
					{hasObservedValue(cpuValues) && (
						<ServerMetricChart
							label={t("servers.overview.cpu", { defaultValue: "CPU" })}
							values={cpuValues}
							max={100}
							format={(value) => {
								return `${decimalFormat.format(value)}%`
							}}
						/>
					)}
					{hasObservedValue(memoryValues) && (
						<ServerMetricChart
							label={t("servers.overview.memoryUsed", { defaultValue: "Memory used" })}
							values={memoryValues}
							max={Math.max(1, ...observedMemory)}
							format={(value) => {
								return `${decimalFormat.format(value)} MB`
							}}
						/>
					)}
					{hasObservedValue(playerValues) && (
						<ServerMetricChart
							label={t("servers.overview.playerHistory", { defaultValue: "Players online" })}
							values={playerValues}
							max={Math.max(1, ...observedPlayers)}
							format={(value) => {
								return integerFormat.format(value)
							}}
						/>
					)}
					{hasObservedValue(tpsValues) && (
						<ServerMetricChart
							label={t("servers.overview.tps", { defaultValue: "TPS" })}
							values={tpsValues}
							max={20}
							format={(value) => {
								return decimalFormat.format(value)
							}}
						/>
					)}
				</div>
			)}
		</section>
	)
}

export default RemoteMetricsPanel
