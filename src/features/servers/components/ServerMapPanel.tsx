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
	const dimensionLabel = dimension ? formatWorldId(dimension.id, t) : undefined
	const mapFocus = focus && focus.dimension === dimension?.id ? focus : undefined

	const refresh = async () => {
		await dimensions.refetch()
		await queryClient.invalidateQueries({
			queryKey: [...serverWorldDataKeys.all, server.id, "mapTile"],
		})
	}

	return (
		<section
			className="@container/map flex min-w-0 flex-col gap-2.5 rounded-2xl border border-border bg-card/65 p-3 @sm:p-4"
			aria-label={t("servers.tabs.map")}
		>
			<div className="flex min-w-0 items-center justify-between gap-3">
				<div className="sr-only @lg/map:not-sr-only @lg/map:flex @lg/map:items-center @lg/map:gap-2">
					<Map aria-hidden="true" className="size-4 shrink-0 text-primary" />
					<h2 className="text-sm font-semibold">{t("servers.map.title")}</h2>
				</div>
				<div className="flex min-w-0 flex-1 items-center justify-end gap-2 @lg/map:max-w-[65%]">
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
								aria-label={t("servers.map.dimension")}
								title={dimensionLabel}
								className="min-h-9 min-w-0 flex-1 rounded-xl text-xs @lg/map:max-w-64"
							>
								<SelectValue className="min-w-0">
									<Map aria-hidden="true" className="size-4 shrink-0 text-primary @lg/map:hidden" />
									<span className="truncate">{dimensionLabel}</span>
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{availableDimensions.map((option) => {
									return (
										<SelectItem key={option.id} value={option.id}>
											{formatWorldId(option.id, t)}
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
					)}
					<Button
						type="button"
						variant="outline"
						aria-label={t("common.refresh")}
						title={t("common.refresh")}
						className="h-9 shrink-0 rounded-xl text-xs @max-lg/map:size-9 @max-lg/map:p-0"
						disabled={dimensions.isFetching}
						onClick={() => {
							void refresh()
						}}
					>
						<RefreshCw aria-hidden="true" />
						<span className="hidden @lg/map:inline">{t("common.refresh")}</span>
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
					{getApiErrorMessage(dimensions.error, t("servers.map.loadFailed"))}
				</p>
			)}
			{dimensions.isSuccess && !dimension && (
				<p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
					{t("servers.map.noWorld")}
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
