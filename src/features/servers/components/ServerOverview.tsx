import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight, LogIn } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { useServerProperties } from "@/features/servers/api/serverConfigApi"
import { serverOnlinePlayerNamesQueryOptions } from "@/features/servers/api/serverPlayersAndMapApi"
import {
	serverLogsQueryOptions,
	serverPingQueryOptions,
	useRunningServers,
	useServerIcon,
} from "@/features/servers/api/serversApi"
import ServerConnectionAddresses from "@/features/servers/components/ServerConnectionAddresses"
import ServerJoinDialog from "@/features/servers/components/ServerJoinDialog"
import ServerListPreview from "@/features/servers/components/ServerListPreview"
import ServerPerformanceCard from "@/features/servers/components/ServerPerformanceCard"
import ServerStorageCard from "@/features/servers/components/ServerStorageCard"
import ServerTunnelSharing from "@/features/servers/components/ServerTunnelSharing"
import { useServerPlayerHistory } from "@/features/servers/hooks/useServerPlayerHistory"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { Button } from "@/shared/ui/button"

interface ServerOverviewProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	onOpenConsole: () => void
}

const ServerOverview = ({ server, status, onOpenConsole }: ServerOverviewProps) => {
	const { t } = useTranslation()
	const running = status === "running"
	const supportsJavaPing = server.core !== "bedrock"
	const properties = useServerProperties(server.id)
	const icon = useServerIcon(server.id)
	const processes = useRunningServers()
	const ping = useQuery({
		...serverPingQueryOptions(server.port),
		enabled: running && supportsJavaPing,
		refetchInterval: 5_000,
	})
	const bedrockPlayers = useQuery({
		...serverOnlinePlayerNamesQueryOptions(server.id),
		enabled: running && !supportsJavaPing,
		refetchInterval: 5_000,
	})
	const logs = useQuery({
		...serverLogsQueryOptions(server.id),
		refetchInterval: running ? 5_000 : false,
	})

	const [joinOpen, setJoinOpen] = useState(false)

	const process = processes.data?.find((summary) => {
		return summary.serverId === server.id
	})
	const ready = running && supportsJavaPing && ping.isSuccess
	const bedrockCapacity = properties.data?.maxPlayers
	let playerCount: { online: number; max: number; names?: readonly string[] } | undefined
	if (ready) {
		const { online, max, sample } = ping.data.players
		const names = sample?.map((player) => {
			return player.name
		})
		playerCount = { online, max, names }
	} else if (
		running &&
		!supportsJavaPing &&
		bedrockPlayers.isSuccess &&
		bedrockCapacity !== undefined
	) {
		playerCount = {
			online: bedrockPlayers.data.length,
			max: bedrockCapacity,
			names: bedrockPlayers.data,
		}
	}
	const playersSampledAt = supportsJavaPing ? ping.dataUpdatedAt : bedrockPlayers.dataUpdatedAt
	const playerHistory = useServerPlayerHistory(
		server.id,
		playerCount && process
			? {
					online: playerCount.online,
					capacity: playerCount.max,
					sampledAt: playersSampledAt,
					pid: process.pid,
				}
			: undefined,
	)
	const liveMotd = ready ? ping.data.motd : undefined
	const motd = properties.data?.motd || liveMotd || server.name
	const advertisedIcon = ready ? ping.data.favicon : undefined
	const previewIcon = advertisedIcon?.startsWith("data:image/png;base64,")
		? advertisedIcon
		: icon.data
	const consoleExcerpt = logs.data?.slice(-8).join("\n")
	const cardClass = "flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4"
	const joinAction = supportsJavaPing && (
		<Button
			type="button"
			size="sm"
			variant={ready ? "default" : "outline"}
			className="pointer-coarse:min-h-11"
			disabled={!ready}
			onClick={() => {
				setJoinOpen(true)
			}}
		>
			<LogIn aria-hidden="true" />
			{t("common.join")}
		</Button>
	)

	return (
		<div className="flex min-w-0 flex-col gap-3">
			<section className={cardClass}>
				<h2 className="text-sm font-semibold">
					{t("servers.overview.preview", { defaultValue: "Server preview" })}
				</h2>
				<ServerListPreview
					name={server.name}
					core={server.core}
					icon={previewIcon}
					motd={motd}
					status={status}
					reachable={ready || status === "sleeping" || (running && !supportsJavaPing)}
					players={playerCount}
					pingMs={ready ? ping.data.pingMs : undefined}
				/>
				{status === "sleeping" && (
					<p className="text-xs text-muted-foreground">
						{t("servers.overview.sleepingPreview", {
							defaultValue: "The server wakes when a player connects.",
						})}
					</p>
				)}
				{status === "leftover" && (
					<p className="text-xs text-muted-foreground">{t("servers.leftoverDescription")}</p>
				)}
			</section>

			<div className="grid min-w-0 gap-3 @2xl:grid-cols-2">
				<section className={cardClass}>
					<ServerConnectionAddresses
						server={server}
						heading={
							<h2 className="text-sm font-semibold">
								{t("servers.overview.connect", { defaultValue: "Connect" })}
							</h2>
						}
						action={joinAction}
					/>
					<ServerTunnelSharing server={server} />
					{!supportsJavaPing && (
						<p className="text-xs text-muted-foreground">
							{t("servers.join.bedrockManual", {
								defaultValue: "Open Minecraft Bedrock and add this address manually.",
							})}
						</p>
					)}
				</section>

				<section className={cardClass}>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-sm font-semibold">{t("servers.tabs.console")}</h2>
						<Button
							type="button"
							size="sm"
							variant="outline"
							className="pointer-coarse:min-h-11"
							onClick={onOpenConsole}
						>
							{t("servers.console.openConsole", { defaultValue: "Open console" })}
							<ArrowUpRight aria-hidden="true" />
						</Button>
					</div>
					{consoleExcerpt ? (
						<pre className="flex-1 rounded-xl border border-border bg-background p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
							{consoleExcerpt}
						</pre>
					) : (
						<p className="text-xs text-muted-foreground">{t("servers.console.noOutput")}</p>
					)}
				</section>
			</div>

			<ServerPerformanceCard server={server} status={status} playerHistory={playerHistory} />
			<ServerStorageCard serverId={server.id} />
			{joinOpen && (
				<ServerJoinDialog
					server={server}
					ready={ready}
					onClose={() => {
						setJoinOpen(false)
					}}
				/>
			)}
		</div>
	)
}

export default ServerOverview
