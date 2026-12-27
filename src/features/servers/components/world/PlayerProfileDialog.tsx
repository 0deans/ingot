import { MapPin } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ItemStack, PlayerDetails, ServerConfig } from "@/bindings"
import { usePlayerDetails } from "@/features/servers/api/serverPlayersAndMapApi"
import PlayerModeration, {
	isJavaPlayerName,
} from "@/features/servers/components/world/PlayerModeration"
import {
	formatWorldId,
	type ServerMapFocus,
} from "@/features/servers/components/world/worldMapModel"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatDimensionName, formatWorldGameMode } from "@/shared/i18n/domainLabels"
import { formatList, formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"

interface PlayerProfileDialogProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	name: string
	onClose: () => void
	onShowOnMap?: (focus: ServerMapFocus) => void
}

interface ItemListProps {
	title: string
	items: readonly ItemStack[]
}

const ItemList = ({ title, items }: ItemListProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	return (
		<details className="min-w-0 rounded-xl border border-border p-3">
			<summary className="cursor-pointer text-sm font-medium">
				{t("common.valueWithCount", {
					label: title,
					count: formatNumber(items.length, locale),
				})}
			</summary>
			{items.length === 0 && (
				<p className="mt-2 text-xs text-muted-foreground">{t("servers.players.emptyItems")}</p>
			)}
			<ul className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
				{items.map((item, index) => {
					const label = item.customName || formatWorldId(item.id, t)
					const enchantments = item.enchantments.map((enchantment) => {
						return t("servers.players.enchantmentLevel", {
							name: formatWorldId(enchantment.id, t),
							level: formatNumber(enchantment.level, locale),
						})
					})
					return (
						<li
							key={`${index}:${item.id}`}
							className="rounded-lg bg-foreground/5 p-2 text-xs wrap-anywhere"
						>
							<p>
								{label}{" "}
								<span className="text-muted-foreground">
									{t("servers.players.itemCount", { count: formatNumber(item.count, locale) })}
								</span>
							</p>
							{item.maxDamage !== null && (
								<p className="text-muted-foreground">
									{t("servers.players.durability", {
										remaining: formatNumber(Math.max(0, item.maxDamage - item.damage), locale),
										max: formatNumber(item.maxDamage, locale),
									})}
								</p>
							)}
							{enchantments.length > 0 && (
								<p className="text-primary">{formatList(enchantments, locale)}</p>
							)}
						</li>
					)
				})}
			</ul>
		</details>
	)
}

interface PlayerDetailsViewProps {
	player: PlayerDetails
	onShowOnMap?: (focus: ServerMapFocus) => void
}

const PlayerDetailsView = ({ player, onShowOnMap }: PlayerDetailsViewProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const coordinates = [player.x, player.y, player.z]
	const hasLocation = Boolean(player.dimension) && coordinates.every(Number.isFinite)
	const equipment = [player.head, player.chest, player.legs, player.feet, player.offhand].filter(
		(item) => {
			return item !== null
		},
	)
	const facts = [
		{
			key: "gamemode",
			title: t("servers.players.gameMode"),
			value: formatWorldGameMode(player.gamemode, t),
		},
		{
			key: "health",
			title: t("servers.players.health"),
			value: t("units.ratio", {
				current: formatNumber(player.health, locale),
				total: formatNumber(player.maxHealth, locale),
			}),
		},
		{
			key: "hunger",
			title: t("servers.players.hunger"),
			value: t("units.ratio", {
				current: formatNumber(player.food, locale),
				total: formatNumber(20, locale),
			}),
		},
		{
			key: "experience",
			title: t("servers.players.experience"),
			value: formatNumber(player.xpLevel, locale),
		},
	]

	return (
		<div className="flex min-w-0 flex-col gap-3">
			<dl className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-card/65 p-3">
				{facts.map((fact) => {
					return (
						<div key={fact.key} className="min-w-0">
							<dt className="text-xs text-muted-foreground">{fact.title}</dt>
							<dd className="text-sm wrap-anywhere">{fact.value}</dd>
						</div>
					)
				})}
			</dl>
			{hasLocation && (
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
					<span className="wrap-anywhere text-muted-foreground">
						{t("servers.players.location", {
							dimension: formatDimensionName(player.dimension, t),
							x: formatNumber(Math.floor(player.x), locale, { useGrouping: false }),
							y: formatNumber(Math.floor(player.y), locale, { useGrouping: false }),
							z: formatNumber(Math.floor(player.z), locale, { useGrouping: false }),
						})}
					</span>
					{onShowOnMap && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={() => {
								onShowOnMap({ dimension: player.dimension, x: player.x, z: player.z })
							}}
						>
							<MapPin aria-hidden="true" />
							{t("servers.players.showOnMap")}
						</Button>
					)}
				</div>
			)}
			<ItemList title={t("servers.players.equipment")} items={equipment} />
			<ItemList title={t("servers.players.inventory")} items={player.inventory} />
			<ItemList title={t("servers.players.enderChest")} items={player.enderItems} />
			{player.effects.length > 0 && (
				<details className="rounded-xl border border-border p-3">
					<summary className="cursor-pointer text-sm font-medium">
						{t("servers.players.effects")}
					</summary>
					<ul className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
						{player.effects.map((effect) => {
							return (
								<li key={effect.id}>
									{t("servers.players.effectLevel", {
										name: formatWorldId(effect.id, t),
										level: formatNumber(effect.amplifier + 1, locale),
									})}
								</li>
							)
						})}
					</ul>
				</details>
			)}
		</div>
	)
}

const PlayerProfileDialog = ({
	server,
	status,
	name,
	onClose,
	onShowOnMap,
}: PlayerProfileDialogProps) => {
	const { t } = useTranslation()
	const profile = usePlayerDetails(server.id, name)
	const player = profile.data
	const bedrock = server.core === "bedrock"
	const online = status === "running" && player?.online
	const allowModeration = !bedrock && online && isJavaPlayerName(name)

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					onClose()
				}
			}}
		>
			<DialogContent className="custom-scrollbar scroll-fade-y-sm max-h-[calc(100dvh-var(--ingot-titlebar-height,0px)-2rem)] overscroll-contain sm:max-w-xl">
				<DialogHeader className="pr-8">
					<DialogTitle className="wrap-anywhere">{name}</DialogTitle>
					<DialogDescription>
						{online ? t("servers.players.live") : t("servers.players.saved")}
					</DialogDescription>
				</DialogHeader>
				{profile.isPending && <p role="status">{t("common.loading")}</p>}
				{profile.isError && (
					<div className="flex flex-wrap items-center gap-2">
						<p role="alert" className="text-sm wrap-anywhere text-destructive">
							{getApiErrorMessage(profile.error, t("servers.players.loadFailed"))}
						</p>
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={() => {
								void profile.refetch()
							}}
						>
							{t("common.retry")}
						</Button>
					</div>
				)}
				{player && bedrock && (
					<p className="text-sm text-muted-foreground">{t("servers.players.bedrockNote")}</p>
				)}
				{player && !bedrock && <PlayerDetailsView player={player} onShowOnMap={onShowOnMap} />}
				{allowModeration && <PlayerModeration serverId={server.id} name={name} />}
			</DialogContent>
		</Dialog>
	)
}

export default PlayerProfileDialog
