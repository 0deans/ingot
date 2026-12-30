import { Link } from "@tanstack/react-router"
import { Network, Settings2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { useServerProperties } from "@/features/servers/api/serverConfigApi"
import { useServerIcon } from "@/features/servers/api/serversApi"
import ServerConnectionAddresses from "@/features/servers/components/ServerConnectionAddresses"
import ServerIcon from "@/features/servers/components/ServerIcon"
import ServerLifecycleButton from "@/features/servers/components/ServerLifecycleButton"
import ServerMotd from "@/features/servers/components/ServerMotd"
import ServerStatusBadge from "@/features/servers/components/ServerStatusBadge"
import { SERVER_CORE_LABELS, type ServerRuntimeStatus } from "@/features/servers/serverModel"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { Button, buttonVariants } from "@/shared/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/shared/ui/popover"

interface ServerRowProps {
	server: ServerConfig
	status: ServerRuntimeStatus
}

const ServerRow = ({ server, status }: ServerRowProps) => {
	const { t } = useTranslation()
	const properties = useServerProperties(server.id)
	const icon = useServerIcon(server.id)

	const motd = properties.data?.motd.trim()
	const settingsLabel = t("servers.openSettings", {
		name: server.name,
	})

	return (
		<article className="grid min-w-0 items-center gap-x-3 gap-y-2.5 rounded-2xl border border-border bg-card/65 px-3 py-2.5 transition-colors focus-within:border-foreground/20 hover:border-foreground/20 @3xl:grid-cols-[minmax(0,1fr)_auto] @3xl:items-start">
			<Link
				from="/servers"
				to="/servers"
				search={(previous) => {
					return {
						...previous,
						source: undefined,
						peer: undefined,
						server: server.id,
						tab: undefined,
					}
				}}
				resetScroll={false}
				aria-label={server.name}
				className="group/server grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-ring"
			>
				<span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-foreground/6 text-primary transition-colors group-hover/server:bg-foreground/10">
					<ServerIcon core={server.core} src={icon.data} fallbackSize={20} />
				</span>
				<div className="min-w-0 flex-1">
					<h2
						title={server.name}
						className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground transition-colors group-hover/server:text-primary"
					>
						{server.name}
					</h2>
					<div className="mt-1 flex min-w-0 items-center gap-2">
						<div className="shrink-0 @3xl:hidden">
							<ServerStatusBadge status={status} />
						</div>
						<p className="truncate text-xs text-muted-foreground">
							{t("common.metaPair", {
								first: formatLoaderLabel(SERVER_CORE_LABELS[server.core], t),
								second: server.gameVersion,
							})}
						</p>
					</div>
				</div>
				{motd && (
					<div title={motd} className="col-span-full min-w-0 @3xl:col-start-2">
						<ServerMotd motd={motd} compact />
					</div>
				)}
			</Link>
			<div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 @3xl:min-h-10 @3xl:border-t-0 @3xl:pt-0">
				<div className="flex min-w-0 items-center gap-1">
					<Popover>
						<PopoverTrigger
							render={<Button variant="ghost" size="sm" className="px-2.5 text-muted-foreground" />}
						>
							<Network aria-hidden="true" />
							{t("servers.addresses.action")}
						</PopoverTrigger>
						<PopoverContent align="start" className="w-80 max-w-[calc(100vw-1.5rem)]">
							<ServerConnectionAddresses
								server={server}
								heading={
									<PopoverTitle title={server.name} className="min-w-0 truncate">
										{server.name}
									</PopoverTitle>
								}
							/>
						</PopoverContent>
					</Popover>
					<Link
						from="/servers"
						to="/servers"
						search={(previous) => {
							return {
								...previous,
								source: undefined,
								peer: undefined,
								server: server.id,
								tab: "settings",
							}
						}}
						resetScroll={false}
						aria-label={settingsLabel}
						title={settingsLabel}
						className={buttonVariants({
							variant: "ghost",
							size: "icon-sm",
							className: "text-muted-foreground",
						})}
					>
						<Settings2 aria-hidden="true" />
					</Link>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<div className="hidden @3xl:block">
						<ServerStatusBadge status={status} />
					</div>
					<ServerLifecycleButton serverId={server.id} status={status} />
				</div>
			</div>
		</article>
	)
}

export default ServerRow
