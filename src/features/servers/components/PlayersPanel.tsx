import { useQuery } from "@tanstack/react-query"
import { ChevronRight, RefreshCw, UserRound, UsersRound } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { KnownPlayer, PlayerDetails, ServerConfig } from "@/bindings"
import {
	knownPlayersQueryOptions,
	onlinePlayersQueryOptions,
} from "@/features/servers/api/serverPlayersAndMapApi"
import PlayerProfileDialog from "@/features/servers/components/world/PlayerProfileDialog"
import ServerAccessPanel from "@/features/servers/components/world/ServerAccessPanel"
import {
	formatWorldId,
	type ServerMapFocus,
} from "@/features/servers/components/world/worldMapModel"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"

interface PlayersPanelProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	onShowOnMap?: (focus: ServerMapFocus) => void
}

type PlayerView = "online" | "all" | "access"

interface PlayerListEntry {
	name: string
	uuid: string | null
	online: boolean
	details?: PlayerDetails
	lastSeen?: number | null
}

const getPlayerKey = ({ uuid, name }: Pick<PlayerListEntry, "uuid" | "name">): string => {
	return uuid || name.toLowerCase()
}

const mergePlayers = (
	live: readonly PlayerDetails[],
	known: readonly KnownPlayer[],
	running: boolean,
) => {
	const players = new Map<string, PlayerListEntry>()
	for (const player of known) {
		players.set(player.name.toLowerCase(), { ...player, online: running && player.online })
	}

	for (const player of live) {
		const key = player.name.toLowerCase()
		const saved = players.get(key)
		players.set(key, {
			name: player.name,
			uuid: player.uuid || saved?.uuid || null,
			online: true,
			details: player,
			lastSeen: saved?.lastSeen,
		})
	}
	return [...players.values()]
}

interface PlayerListProps {
	players: readonly PlayerListEntry[]
	bedrock: boolean
	onSelect: (name: string) => void
}

const PlayerList = ({ players, bedrock, onSelect }: PlayerListProps) => {
	const { t, i18n } = useTranslation()
	const dateFormat = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
		dateStyle: "medium",
		timeStyle: "short",
	})

	return (
		<ul className="min-w-0 divide-y divide-border rounded-xl border border-border bg-background/45">
			{players.map((player) => {
				const lastSeen =
					player.lastSeen === undefined || player.lastSeen === null
						? null
						: new Date(player.lastSeen)
				const validDate = lastSeen !== null && Number.isFinite(lastSeen.getTime())
				return (
					<li key={getPlayerKey(player)} className="min-w-0 first:rounded-t-xl last:rounded-b-xl">
						<button
							type="button"
							className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-[inherit] px-3 py-2.5 text-left transition-colors hover:bg-foreground/6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
							onClick={() => {
								onSelect(player.name)
							}}
						>
							<div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
								<UserRound aria-hidden="true" className="size-4" />
							</div>
							<div className="min-w-0 flex-1">
								<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
									<span className="min-w-0 text-sm font-medium wrap-anywhere">{player.name}</span>
									<span
										className={cn(
											"rounded-full border border-border px-2 text-xs",
											player.online ? "bg-primary/10 text-primary" : "text-muted-foreground",
										)}
									>
										{player.online
											? t("servers.players.online", { defaultValue: "Online" })
											: t("servers.players.offline", { defaultValue: "Offline" })}
									</span>
								</div>
								{player.details && !bedrock && (
									<p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
										{formatWorldId(player.details.dimension)} · {Math.floor(player.details.x)},{" "}
										{Math.floor(player.details.y)}, {Math.floor(player.details.z)}
									</p>
								)}
								{!player.online && validDate && (
									<p className="mt-1 text-xs text-muted-foreground">
										{t("servers.players.lastSeen", {
											defaultValue: "Last seen {{date}}",
											date: dateFormat.format(lastSeen),
										})}
									</p>
								)}
							</div>
							<ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
						</button>
					</li>
				)
			})}
		</ul>
	)
}

const PlayersPanel = ({ server, status, onShowOnMap }: PlayersPanelProps) => {
	const { t } = useTranslation()
	const running = status === "running"
	const bedrock = server.core === "bedrock"

	const [tab, setTab] = useState<PlayerView>("all")
	const [search, setSearch] = useState("")
	const [playerName, setPlayerName] = useState<string | null>(null)

	const known = useQuery({ ...knownPlayersQueryOptions(server.id), enabled: tab === "all" })
	const online = useQuery({
		...onlinePlayersQueryOptions(server.id),
		enabled: running && tab !== "access",
		refetchInterval: running && tab !== "access" ? 5000 : false,
	})
	const players = mergePlayers(
		running ? (online.data ?? []) : [],
		tab === "all" ? (known.data ?? []) : [],
		running,
	)
	const normalizedSearch = search.trim().toLowerCase()
	const visible = players.filter((player) => {
		return player.name.toLowerCase().includes(normalizedSearch)
	})
	const knownError = tab === "all" ? known.error : null
	const error = running ? (online.error ?? knownError) : knownError
	const loading = (tab === "all" && known.isPending) || (running && online.isPending)
	const showOnlineUnavailable = tab === "online" && !running
	const tabs: SegmentedOption<PlayerView>[] = [
		{ value: "all", label: t("servers.players.all", { defaultValue: "All players" }) },
		{ value: "online", label: t("servers.players.online", { defaultValue: "Online" }) },
		{ value: "access", label: t("servers.players.access", { defaultValue: "Access" }) },
	]

	const refresh = () => {
		if (tab === "all") {
			void known.refetch()
		}
		if (running) {
			void online.refetch()
		}
	}

	return (
		<section
			className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-3 @sm:p-4"
			aria-label={t("servers.tabs.players", { defaultValue: "Players" })}
		>
			<div className="flex min-w-0 flex-wrap items-center gap-2">
				<SegmentedControl
					options={tabs}
					value={tab}
					onChange={setTab}
					className="[&_[role=tab]]:min-h-11 pointer-fine:[&_[role=tab]]:min-h-0"
				/>
				<div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
					<SearchInput
						value={search}
						onChange={setSearch}
						placeholder={t("servers.players.search", { defaultValue: "Search players" })}
					/>
					{tab !== "access" && !showOnlineUnavailable && (
						<Button
							type="button"
							variant="outline"
							disabled={(tab === "all" && known.isFetching) || online.isFetching}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
							{t("common.refresh")}
						</Button>
					)}
				</div>
			</div>
			{tab === "access" ? (
				<ServerAccessPanel server={server} status={status} search={normalizedSearch} />
			) : (
				<>
					{error && (
						<p role="alert" className="text-sm wrap-anywhere text-destructive">
							{getApiErrorMessage(
								error,
								t("servers.players.listFailed", {
									defaultValue: "Could not load the player list.",
								}),
							)}
						</p>
					)}
					{loading && players.length === 0 && (
						<p role="status" className="p-3 text-sm text-muted-foreground">
							{t("common.loading")}
						</p>
					)}
					{showOnlineUnavailable && (
						<p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-3 text-sm text-muted-foreground">
							<UsersRound aria-hidden="true" className="size-4 shrink-0" />
							{t("servers.players.onlineUnavailable", {
								defaultValue: "Live players are shown when the server is running.",
							})}
						</p>
					)}
					{!loading && !error && !showOnlineUnavailable && visible.length === 0 && (
						<p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-3 text-sm text-muted-foreground">
							<UsersRound aria-hidden="true" className="size-4 shrink-0" />
							{players.length > 0
								? t("common.noResults")
								: tab === "online"
									? t("servers.players.noneOnline", { defaultValue: "No players are online." })
									: t("servers.players.empty", { defaultValue: "No players have joined yet." })}
						</p>
					)}
					{visible.length > 0 && (
						<PlayerList players={visible} bedrock={bedrock} onSelect={setPlayerName} />
					)}
				</>
			)}
			{playerName && (
				<PlayerProfileDialog
					key={playerName}
					name={playerName}
					server={server}
					status={status}
					onShowOnMap={onShowOnMap}
					onClose={() => {
						setPlayerName(null)
					}}
				/>
			)}
		</section>
	)
}

export default PlayersPanel
