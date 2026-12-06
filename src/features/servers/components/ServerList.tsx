import { getRouteApi } from "@tanstack/react-router"
import { Server } from "lucide-react"
import { useDeferredValue } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig, ServerCoreType } from "@/bindings"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import ServerRow from "@/features/servers/components/ServerRow"
import {
	filterServers,
	SERVER_CORE_LABELS,
	SERVER_CORES,
	type ServerRuntimeStatus,
} from "@/features/servers/serverModel"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface ServerListProps {
	servers: readonly ServerConfig[]
	getStatus: (serverId: string) => ServerRuntimeStatus
}

const serversRoute = getRouteApi("/servers")

const ServerList = ({ servers, getStatus }: ServerListProps) => {
	const { t } = useTranslation()
	const navigate = serversRoute.useNavigate()
	const search = serversRoute.useSearch()
	const query = search.q ?? ""
	const deferredQuery = useDeferredValue(query)
	const core = search.core ?? "all"
	const filtered = filterServers(servers, deferredQuery, core)

	const updateQuery = (value: string) => {
		void navigate({
			replace: true,
			resetScroll: false,
			search: (previous) => {
				return { ...previous, q: value || undefined }
			},
		})
	}

	const updateCore = (value: ServerCoreType | "all" | null) => {
		if (value === null) {
			return
		}
		void navigate({
			replace: true,
			resetScroll: false,
			search: (previous) => {
				return { ...previous, core: value === "all" ? undefined : value }
			},
		})
	}

	if (servers.length === 0) {
		return (
			<div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border bg-card/65 px-5 py-10 text-center">
				<Server aria-hidden="true" className="mb-1 size-5 text-muted-foreground" />
				<h2 className="text-sm font-semibold">{t("servers.empty")}</h2>
				<p className="text-xs text-muted-foreground">{t("servers.emptyDescription")}</p>
			</div>
		)
	}

	return (
		<section className="flex min-w-0 flex-col gap-3" aria-label={t("servers.title")}>
			<div className="grid items-center gap-2 @sm:grid-cols-[minmax(0,1fr)_minmax(8rem,auto)]">
				<SearchInput
					value={query}
					onChange={updateQuery}
					placeholder={t("servers.searchPlaceholder")}
					className="[&_input]:min-h-11 pointer-fine:[&_input]:min-h-0"
				/>
				<Select<ServerCoreType | "all"> value={core} onValueChange={updateCore}>
					<SelectTrigger
						aria-label={t("servers.coreFilter")}
						className="min-h-11 w-full min-w-0 rounded-xl pointer-fine:min-h-0"
					>
						<SelectValue>
							{core !== "all" && <LoaderIcon loader={core} size={16} alt="" />}
							<span>{core === "all" ? t("servers.allCores") : SERVER_CORE_LABELS[core]}</span>
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">{t("servers.allCores")}</SelectItem>
						{SERVER_CORES.map((option) => {
							return (
								<SelectItem key={option} value={option}>
									<span className="inline-flex items-center gap-2">
										<LoaderIcon loader={option} size={16} alt="" />
										{SERVER_CORE_LABELS[option]}
									</span>
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
			</div>

			{filtered.length === 0 ? (
				<div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border p-6">
					<p className="text-sm text-muted-foreground">{t("common.noResults")}</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							void navigate({ replace: true, search: {} })
						}}
					>
						{t("servers.clearFilters")}
					</Button>
				</div>
			) : (
				<div className="flex flex-col gap-2.5">
					{filtered.map((server) => {
						return <ServerRow key={server.id} server={server} status={getStatus(server.id)} />
					})}
				</div>
			)}
		</section>
	)
}

export default ServerList
