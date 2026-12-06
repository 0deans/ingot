import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Map, RefreshCw } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import {
	mapDimensionsQueryOptions,
	onlinePlayersQueryOptions,
	serverWorldDataKeys,
} from "@/features/servers/api/serverPlayersAndMapApi"
import PlayerProfileDialog from "@/features/servers/components/world/PlayerProfileDialog"
import {
	formatWorldId,
	type ServerMapFocus,
} from "@/features/servers/components/world/worldMapModel"
import WorldMapViewport from "@/features/servers/components/world/WorldMapViewport"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface ServerMapPanelProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	focus?: ServerMapFocus | null
}

const WorldMapPanel = ({ server, status, focus }: ServerMapPanelProps) => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const running = status === "running"

	const [dimensionId, setDimensionId] = useState(focus?.dimension ?? "minecraft:overworld")
	const [playerName, setPlayerName] = useState<string | null>(null)

	const dimensions = useQuery({
		...mapDimensionsQueryOptions(server.id),
		refetchInterval: running ? 10_000 : false,
	})
	const online = useQuery({
		...onlinePlayersQueryOptions(server.id),
		enabled: running && server.core !== "bedrock",
		refetchInterval: 5000,
	})

	const availableDimensions = dimensions.data ?? []
	const selectedDimension = availableDimensions.find((dimension) => {
		return dimension.id === dimensionId
	})
	const dimension = selectedDimension ?? availableDimensions[0]
	const markers =
		running && server.core !== "bedrock"
			? (online.data ?? []).filter((player) => {
					return (
						player.dimension === dimension?.id &&
						Number.isFinite(player.x) &&
						Number.isFinite(player.z)
					)
				})
			: []
	const mapFocus = focus && focus.dimension === dimension?.id ? focus : undefined

	const refresh = async () => {
		await dimensions.refetch()
		await queryClient.invalidateQueries({
			queryKey: [...serverWorldDataKeys.all, server.id, "mapTile"],
		})
	}

	return (
		<section
			className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-3 @sm:p-4"
			aria-label={t("servers.tabs.map", { defaultValue: "Map" })}
		>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-2">
					<Map aria-hidden="true" className="size-4 shrink-0 text-primary" />
					<h2 className="text-sm font-semibold">
						{t("servers.map.title", { defaultValue: "World map" })}
					</h2>
				</div>
				<div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
					{dimension && (
						<Select<string>
							value={dimension.id}
							onValueChange={(value) => {
								if (value !== null) {
									setDimensionId(value)
								}
							}}
						>
							<SelectTrigger
								aria-label={t("servers.map.dimension", { defaultValue: "Dimension" })}
								className="min-h-11 max-w-full min-w-0 pointer-fine:min-h-0"
							>
								<SelectValue>{formatWorldId(dimension.id)}</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{availableDimensions.map((option) => {
									return (
										<SelectItem key={option.id} value={option.id}>
											{formatWorldId(option.id)}
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
					)}
					<Button
						type="button"
						variant="outline"
						className="min-h-11 pointer-fine:min-h-0"
						disabled={dimensions.isFetching}
						onClick={() => {
							void refresh()
						}}
					>
						<RefreshCw aria-hidden="true" />
						{t("common.refresh")}
					</Button>
				</div>
			</div>

			{dimensions.isPending && (
				<p role="status" className="text-sm text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{dimensions.isError && (
				<p role="alert" className="text-sm wrap-anywhere text-destructive">
					{getApiErrorMessage(
						dimensions.error,
						t("servers.map.loadFailed", { defaultValue: "Could not read world terrain." }),
					)}
				</p>
			)}
			{dimensions.isSuccess && !dimension && (
				<p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
					{t("servers.map.noWorld", {
						defaultValue:
							"No world terrain is available yet. Once the server generates and saves terrain, refresh the map.",
					})}
				</p>
			)}
			{dimension && (
				<WorldMapViewport
					key={dimension.id}
					serverId={server.id}
					dimension={dimension}
					players={markers}
					focus={mapFocus}
					onSelectPlayer={setPlayerName}
				/>
			)}
			{playerName && (
				<PlayerProfileDialog
					key={playerName}
					server={server}
					status={status}
					name={playerName}
					onClose={() => {
						setPlayerName(null)
					}}
				/>
			)}
		</section>
	)
}

const ServerMapPanel = ({ server, status, focus }: ServerMapPanelProps) => {
	const focusKey = focus ? `${focus.dimension}:${focus.x}:${focus.z}` : ""
	return (
		<WorldMapPanel key={`${server.id}:${focusKey}`} server={server} status={status} focus={focus} />
	)
}

export default ServerMapPanel
