import { getRouteApi, Link } from "@tanstack/react-router"
import { ArrowLeft, LayoutDashboard, Terminal, Users, Map, Puzzle, Settings } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { useServerIcon } from "@/features/servers/api/serversApi"
import { getServerAddonKind } from "@/features/servers/components/addons/addonModel"
import ServerAddonsPanel, {
	type AddonsView,
} from "@/features/servers/components/addons/ServerAddonsPanel"
import PlayersPanel from "@/features/servers/components/PlayersPanel"
import ServerCompanionSettings from "@/features/servers/components/ServerCompanionSettings"
import ServerConsole from "@/features/servers/components/ServerConsole"
import ServerIcon from "@/features/servers/components/ServerIcon"
import ServerLifecycleButton from "@/features/servers/components/ServerLifecycleButton"
import ServerMapPanel from "@/features/servers/components/ServerMapPanel"
import ServerOverview from "@/features/servers/components/ServerOverview"
import ServerRemovalDialog from "@/features/servers/components/ServerRemovalDialog"
import ServerStatusBadge from "@/features/servers/components/ServerStatusBadge"
import ServerTransferSettings from "@/features/servers/components/ServerTransferSettings"
import ServerSettingsPanel from "@/features/servers/components/settings/ServerSettingsPanel"
import type { ServerMapFocus } from "@/features/servers/components/world/worldMapModel"
import { SERVER_CORE_LABELS, type ServerRuntimeStatus } from "@/features/servers/serverModel"
import type { ServerTab } from "@/features/servers/serversSearch"
import DetailHeader from "@/shared/components/DetailHeader"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { Button, buttonVariants } from "@/shared/ui/button"

interface ServerWorkspaceProps {
	server: ServerConfig
	status: ServerRuntimeStatus
}

const serversRoute = getRouteApi("/servers")

const ServerWorkspace = ({ server, status }: ServerWorkspaceProps) => {
	const { t } = useTranslation()
	const search = serversRoute.useSearch()
	const navigate = serversRoute.useNavigate()
	const icon = useServerIcon(server.id)

	const [mapFocus, setMapFocus] = useState<ServerMapFocus | null>(null)
	const [addonsView, setAddonsView] = useState<AddonsView>("installed")

	const removalOpen = search.delete === server.id
	const tab = search.tab ?? (removalOpen ? "settings" : "overview")
	const addonKind = getServerAddonKind(server.core)
	const metaText = t("common.metaPair", {
		first: formatLoaderLabel(SERVER_CORE_LABELS[server.core], t),
		second: server.gameVersion,
	})
	let addonLabel = t("servers.tabs.addons")
	if (addonKind) {
		addonLabel = t(`servers.tabs.${addonKind}`)
	}
	const availableTabs: SegmentedOption<ServerTab>[] = [
		{ value: "overview", compactIcon: LayoutDashboard, label: t("servers.tabs.overview") },
		{ value: "console", compactIcon: Terminal, label: t("servers.tabs.console") },
		{ value: "players", compactIcon: Users, label: t("servers.tabs.players") },
		{ value: "map", compactIcon: Map, label: t("servers.tabs.map") },
		{ value: "plugins", compactIcon: Puzzle, label: addonLabel },
		{ value: "settings", compactIcon: Settings, label: t("servers.tabs.settings") },
	]

	const navigateTab = (value: ServerTab) => {
		if (value !== "plugins") {
			setAddonsView("installed")
		}
		void navigate({
			resetScroll: false,
			search: (previous) => {
				return { ...previous, tab: value === "overview" ? undefined : value }
			},
		})
	}

	const closeRemoval = () => {
		void navigate({
			replace: true,
			resetScroll: false,
			search: (previous) => {
				return { ...previous, server: server.id, delete: undefined, tab: "settings" }
			},
		})
	}

	return (
		<section className="flex min-w-0 flex-col gap-4" aria-label={server.name}>
			<DetailHeader className="gap-y-4 @sm:flex-wrap @xl:flex-nowrap">
				<div className="flex w-full min-w-0 items-center gap-3 @xl:w-auto @xl:flex-1">
					<Link
						from="/servers"
						to="/servers"
						search={(previous) => {
							return { ...previous, server: undefined, tab: undefined, delete: undefined }
						}}
						resetScroll={false}
						className={buttonVariants({ size: "icon", variant: "outline" })}
						aria-label={t("servers.backToList")}
					>
						<ArrowLeft aria-hidden="true" />
					</Link>
					<span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-border bg-background/60">
						<ServerIcon core={server.core} src={icon.data} fallbackSize={24} />
					</span>
					<div className="min-w-0 flex-1">
						<h1 title={server.name} className="truncate text-base font-semibold">
							{server.name}
						</h1>
						<p title={metaText} className="truncate text-xs text-muted-foreground">
							{metaText}
						</p>
					</div>
				</div>
				<div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border pt-3 @xl:w-auto @xl:border-0 @xl:pt-0">
					<ServerStatusBadge status={status} />
					<div className="ml-auto flex flex-wrap items-center gap-2">
						<ServerLifecycleButton serverId={server.id} status={status} />
						{status === "sleeping" && (
							<ServerLifecycleButton serverId={server.id} status={status} stopSleeping />
						)}
					</div>
				</div>
			</DetailHeader>

			<div className="flex min-w-0 items-center">
				<SegmentedControl
					className="w-full @lg:w-fit"
					options={availableTabs}
					value={tab}
					onChange={navigateTab}
				/>
			</div>

			{tab === "overview" && (
				<ServerOverview
					server={server}
					status={status}
					onOpenConsole={() => {
						navigateTab("console")
					}}
				/>
			)}
			{tab === "console" && <ServerConsole serverId={server.id} running={status === "running"} />}
			{tab === "players" && (
				<PlayersPanel
					server={server}
					status={status}
					onShowOnMap={(target) => {
						setMapFocus(target)
						navigateTab("map")
					}}
				/>
			)}
			{tab === "map" && <ServerMapPanel server={server} status={status} focus={mapFocus} />}
			{tab === "plugins" && (
				<ServerAddonsPanel
					server={server}
					status={status}
					view={addonsView}
					onViewChange={setAddonsView}
				/>
			)}
			{tab === "settings" && (
				<div className="flex min-w-0 flex-col gap-4">
					<ServerSettingsPanel server={server} status={status} />
					<ServerCompanionSettings serverId={server.id} status={status} />
					<ServerTransferSettings
						server={server}
						status={status}
						onDuplicated={(copy) => {
							void navigate({
								search: (previous) => {
									return { ...previous, server: copy.id, tab: undefined, delete: undefined }
								},
							})
						}}
					/>
					<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-card/65 p-4 @lg:p-5">
						<div className="grid min-w-0 flex-1 gap-1">
							<h3 className="text-sm font-semibold">{t("servers.removal.settingsTitle")}</h3>
							<p className="text-xs text-muted-foreground">
								{t("servers.removal.settingsDescription")}
							</p>
						</div>
						<Button
							type="button"
							variant="destructive"
							onClick={() => {
								void navigate({
									resetScroll: false,
									search: (previous) => {
										return { ...previous, delete: server.id }
									},
								})
							}}
						>
							{t("servers.removal.action")}
						</Button>
					</div>
				</div>
			)}
			{removalOpen && (
				<ServerRemovalDialog
					server={server}
					status={status}
					onClose={closeRemoval}
					onRemoved={() => {
						void navigate({
							replace: true,
							search: (previous) => {
								return { ...previous, server: undefined, tab: undefined, delete: undefined }
							},
						})
					}}
				/>
			)}
		</section>
	)
}

export default ServerWorkspace
