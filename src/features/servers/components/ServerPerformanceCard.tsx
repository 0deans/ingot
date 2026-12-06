import { useIsMutating, useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { serverKeys, serverStatsQueryOptions } from "@/features/servers/api/serversApi"
import ServerMetricChart from "@/features/servers/components/ServerMetricChart"
import ServerPlayerHistory from "@/features/servers/components/ServerPlayerHistory"
import { isNativeServerCore, type ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"

interface ServerPerformanceCardProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	playerHistory?: { values: readonly number[]; capacity: number }
}

const ServerPerformanceCard = ({ server, status, playerHistory }: ServerPerformanceCardProps) => {
	const { t, i18n } = useTranslation()
	const starting =
		useIsMutating({
			mutationKey: [...serverKeys.lifecycle(), "start"],
			predicate: (mutation) => {
				return mutation.state.variables === server.id
			},
		}) > 0
	const collecting = starting || status === "starting" || status === "running"
	const stats = useQuery({
		...serverStatsQueryOptions(server.id),
		refetchInterval: collecting ? 2_000 : false,
	})

	const history = stats.data ?? []
	const memory = history.map(({ memoryMb }) => {
		return memoryMb
	})
	const tps = history.map((sample) => {
		return sample.tps
	})
	const native = isNativeServerCore(server.core)
	const memoryLimit = native ? (history.at(-1)?.systemMemoryTotalMb ?? 1) : server.memoryMaxMb
	const number = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 1 })
	const hasHistory = history.length > 0 || playerHistory !== undefined
	const showCharts = collecting || hasHistory
	const supportsTps = server.core === "paper" || server.core === "purpur" || server.core === "folia"
	const showTps =
		supportsTps ||
		tps.some((value) => {
			return value !== null
		})

	return (
		<section className="@container flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4">
			<h2 className="text-sm font-semibold">
				{t("servers.overview.performance", { defaultValue: "Performance" })}
			</h2>
			{!collecting && hasHistory && (
				<p className="text-xs text-muted-foreground">
					{t("servers.overview.previousRun", { defaultValue: "Previous run" })}
				</p>
			)}
			{stats.isError && (
				<p role="alert" className="text-xs text-destructive">
					{getApiErrorMessage(
						stats.error,
						t("servers.overview.statsFailed", { defaultValue: "Could not load server metrics." }),
					)}
				</p>
			)}
			{showCharts ? (
				<div
					className={cn(
						"grid min-w-0 grid-cols-1 gap-3 @md:grid-cols-2",
						showTps ? "@4xl:grid-cols-4" : "@3xl:grid-cols-3",
					)}
				>
					<ServerMetricChart
						label={t("servers.overview.cpu", { defaultValue: "CPU" })}
						values={history.map(({ cpuPercent }) => {
							return cpuPercent
						})}
						max={100}
						format={(value) => {
							return `${number.format(value)}%`
						}}
					/>
					<ServerMetricChart
						label={t("servers.overview.memoryUsed", { defaultValue: "Memory used" })}
						values={memory}
						max={Math.max(1, memoryLimit, ...memory)}
						format={(value) => {
							return `${number.format(value)} MB`
						}}
					/>
					<div className={cn("min-w-0", !showTps && "@md:col-span-2 @3xl:col-span-1")}>
						<ServerPlayerHistory
							capacity={playerHistory?.capacity}
							values={playerHistory?.values}
						/>
					</div>
					{showTps && (
						<ServerMetricChart
							label={t("servers.overview.tps", { defaultValue: "TPS" })}
							values={tps}
							max={20}
							format={(value) => {
								return number.format(value)
							}}
						/>
					)}
				</div>
			) : (
				!stats.isPending &&
				!stats.isError && (
					<p className="text-xs text-muted-foreground">
						{t("servers.overview.statsOffline", {
							defaultValue: "No performance history yet.",
						})}
					</p>
				)
			)}
		</section>
	)
}

export default ServerPerformanceCard
