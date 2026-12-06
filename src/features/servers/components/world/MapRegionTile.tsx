import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import type { MapRegion } from "@/bindings"
import { mapTileQueryOptions } from "@/features/servers/api/serverPlayersAndMapApi"
import { REGION_BLOCKS } from "@/features/servers/components/world/worldMapModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"

interface MapRegionTileProps {
	serverId: string
	dimension: string
	region: MapRegion
	scale: number
}

const MapRegionTile = ({ serverId, dimension, region, scale }: MapRegionTileProps) => {
	const { t } = useTranslation()
	const options = mapTileQueryOptions(serverId, dimension, region.x, region.z, region.modified)
	const tile = useQuery({
		...options,
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 45_000,
	})

	const size = REGION_BLOCKS * scale
	const tileError = tile.isError
		? getApiErrorMessage(
				tile.error,
				t("servers.map.tileError", { defaultValue: "Could not load terrain." }),
			)
		: null
	const image = tile.data?.startsWith("data:image/png;base64,") ? tile.data : null

	return (
		<div
			className="absolute origin-top-left overflow-hidden"
			style={{ left: region.x * size, top: region.z * size, width: size, height: size }}
		>
			{image && (
				<img
					className="size-full [image-rendering:pixelated]"
					src={image}
					alt=""
					draggable={false}
				/>
			)}
			{tile.isPending && (
				<span
					aria-hidden="true"
					className="block size-full animate-pulse bg-foreground/5 motion-reduce:animate-none"
				/>
			)}
			{tileError && (
				<div className="flex size-full items-center justify-center bg-destructive/10 p-1">
					<Button
						type="button"
						size="xs"
						variant="outline"
						title={tileError}
						disabled={tile.isFetching}
						onPointerDown={(event) => {
							event.stopPropagation()
						}}
						onClick={() => {
							void tile.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
		</div>
	)
}

export default MapRegionTile
