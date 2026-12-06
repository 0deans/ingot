import { getRouteApi, Link } from "@tanstack/react-router"
import { ArrowLeft } from "lucide-react"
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
import { cn } from "@/shared/lib/utils"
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
	let addonLabel = t("servers.tabs.addons", { defaultValue: "Add-ons" })
	if (addonKind) {
		addonLabel = t(`servers.tabs.${addonKind}`)
	}
	const availableTabs: SegmentedOption<ServerTab>[] = [
		{ value: "overview", label: t("servers.tabs.overview") },
		{ value: "console", label: t("servers.tabs.console") },
		{ value: "players", label: t("servers.tabs.players") },
		{ value: "map", label: t("servers.tabs.map") },
		{ value: "plugins", label: addonLabel },
		{ value: "settings", label: t("servers.tabs.settings") },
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
						className={cn(
							buttonVariants({ size: "icon", variant: "outline" }),
							"size-11 pointer-fine:size-8",
						)}
						aria-label={t("servers.backToList")}
					>
						<ArrowLeft aria-hidden="true" />
					</Link>
					<span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-border bg-background/60">
						<ServerIcon core={server.core} src={icon.data} fallbackSize={24} />
					</span>
					<div className="min-w-0 flex-1">
						<h1 className="text-base font-semibold wrap-anywhere">{server.name}</h1>
						<p className="text-xs wrap-anywhere text-muted-foreground">
							{SERVER_CORE_LABELS[server.core]} · {server.gameVersion}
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

			<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
				<SegmentedControl
					className="max-w-full [&_[role=tab]]:min-h-11 pointer-fine:[&_[role=tab]]:min-h-0"
					options={availableTabs}
					value={tab}
					onChange={navigateTab}
				/>
				{tab === "plugins" && addonKind && (
					<SegmentedControl<AddonsView>
						className="max-w-full [&_[role=tab]]:min-h-11 pointer-fine:[&_[role=tab]]:min-h-0"
						value={addonsView}
						onChange={setAddonsView}
						options={[
							{
								value: "installed",
								label: t("servers.addons.installed", { defaultValue: "Installed" }),
							},
							{ value: "browse", label: t("common.browse") },
						]}
					/>
				)}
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
					onBrowse={() => {
						setAddonsView("browse")
					}}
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
						<div className="grid gap-1">
							<h3 className="text-sm font-semibold">
								{t("servers.removal.title", { defaultValue: "Server removal" })}
							</h3>
							<p className="text-xs text-muted-foreground">
								{t("servers.removal.settingsDescription", {
									defaultValue: "Review what will be removed before continuing.",
								})}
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
							{t("servers.removal.action", { defaultValue: "Remove server" })}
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
