import { Tooltip } from "@base-ui/react/tooltip"
import { X } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import ServerIcon from "@/features/servers/components/ServerIcon"
import ServerMotd from "@/features/servers/components/ServerMotd"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { cn } from "@/shared/lib/utils"

interface ServerListPreviewProps {
	name: string
	core: ServerConfig["core"]
	icon?: string | null
	motd: string
	reachable: boolean
	status: ServerRuntimeStatus
	players?: { online: number; max: number; names?: readonly string[] }
	pingMs?: number
}

interface PreviewHintProps {
	label: string
	details: ReactNode
	children: ReactNode
}

const PreviewHint = ({ label, details, children }: PreviewHintProps) => {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				type="button"
				delay={200}
				aria-label={label}
				className="inline-flex items-center rounded-sm px-0.5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
			>
				{children}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner sideOffset={6} collisionPadding={12} className="z-60">
					<Tooltip.Popup className="max-w-64 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-xs wrap-anywhere text-popover-foreground shadow-md">
						{details}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	)
}

const signalHeights = ["h-1", "h-1.5", "h-2", "h-2.5", "h-3"]

const ServerListPreview = ({
	name,
	core,
	icon,
	motd,
	reachable,
	status,
	players,
	pingMs,
}: ServerListPreviewProps) => {
	const { t, i18n } = useTranslation()
	const number = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 0 })
	const litBars =
		signalHeights.length -
		[150, 300, 600, 1000].filter((threshold) => {
			return pingMs !== undefined && pingMs >= threshold
		}).length
	const names = Array.from(new Set(players?.names)).filter(Boolean).slice(0, 8)
	let connectionMessage: string = t("servers.overview.cannotConnect", {
		defaultValue: "Can't connect to server",
	})
	if (status === "starting" || status === "running") {
		connectionMessage = t("servers.overview.waitingForReply", {
			defaultValue: "Waiting for server response…",
		})
	} else if (status === "stopping") {
		connectionMessage = t("servers.status.stopping")
	} else if (status === "unknown") {
		connectionMessage = t("servers.status.unknown")
	}
	let connectionDetails = connectionMessage
	if (pingMs !== undefined) {
		connectionDetails = t("servers.overview.previewLatency", {
			defaultValue: "{{latency}} ms latency",
			latency: number.format(pingMs),
		})
	} else if (status === "sleeping") {
		connectionDetails = t("servers.status.sleeping")
	} else if (reachable) {
		connectionDetails = t("servers.overview.latencyUnavailable", {
			defaultValue: "Latency unavailable",
		})
	}

	let playerDetails: ReactNode = t("servers.overview.noPlayerSample", {
		defaultValue: "The server did not share player names.",
	})
	if (names.length > 0) {
		playerDetails = names.map((player) => {
			return (
				<span key={player} className="block">
					{player}
				</span>
			)
		})
	} else if (players?.online === 0) {
		playerDetails = t("servers.overview.noPlayersOnline", { defaultValue: "No players online" })
	}

	return (
		<div className="flex min-w-0 items-start gap-2.5 rounded-lg border border-border bg-background p-2.5">
			<div className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-sm bg-card">
				<ServerIcon core={core} src={icon} fallbackSize={26} />
			</div>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-baseline justify-between gap-x-2">
					<p className="min-w-0 text-sm font-semibold wrap-anywhere">{name}</p>
					<span className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-xs text-muted-foreground tabular-nums">
						{players && (
							<PreviewHint
								label={t("servers.overview.previewPlayers", {
									defaultValue: "{{online}} of {{max}} players online",
									online: players.online,
									max: players.max,
								})}
								details={playerDetails}
							>
								{players.online}/{players.max}
							</PreviewHint>
						)}
						<PreviewHint
							label={t("servers.overview.previewConnection", { defaultValue: "Server connection" })}
							details={connectionDetails}
						>
							<span className="relative flex h-3 items-end gap-px" aria-hidden="true">
								{signalHeights.map((height, index) => {
									return (
										<span
											key={height}
											className={cn(
												"w-0.5",
												height,
												reachable && pingMs !== undefined && index < litBars
													? "bg-primary"
													: "bg-muted-foreground/35",
											)}
										/>
									)
								})}
								{!reachable && <X className="absolute -inset-0.5 size-4 text-destructive" />}
							</span>
						</PreviewHint>
					</span>
				</div>
				{reachable ? (
					<ServerMotd motd={motd} />
				) : (
					<p
						className={cn(
							"font-mono text-xs",
							status === "stopped" ? "text-destructive" : "text-muted-foreground",
						)}
					>
						{connectionMessage}
					</p>
				)}
			</div>
		</div>
	)
}

export default ServerListPreview
