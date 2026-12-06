import { getRouteApi, Link, Navigate } from "@tanstack/react-router"
import { Plus, RefreshCw } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useServers } from "@/features/servers/api/serversApi"
import ServerList from "@/features/servers/components/ServerList"
import ServerWorkspace from "@/features/servers/components/ServerWorkspace"
import { useServerRuntime } from "@/features/servers/hooks/useServerRuntime"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"
import { Button, buttonVariants } from "@/shared/ui/button"

const serversRoute = getRouteApi("/servers")

const ServersPage = () => {
	const { t } = useTranslation()
	const search = serversRoute.useSearch()
	const directory = useServers()
	const runtime = useServerRuntime()

	const servers = directory.data ?? []
	const selectedId = search.server ?? search.delete
	const selected = servers.find((server) => {
		return server.id === selectedId
	})
	const selectionMissing = Boolean(selectedId) && !selected && directory.isSuccess
	const refreshing = directory.isFetching || runtime.isFetching
	const getStatus = (serverId: string): ServerRuntimeStatus => {
		if (!directory.isSuccess) {
			return "unknown"
		}
		return runtime.getStatus(serverId)
	}

	const handleRefresh = () => {
		void Promise.all([directory.refetch(), runtime.refresh()])
	}

	const filters = { q: search.q, core: search.core }
	if (search.action === "new") {
		return <Navigate to="/servers/new" search={filters} replace />
	}

	return (
		<div className="@container mx-auto flex w-full max-w-6xl flex-col gap-4 pb-6">
			{!selected && (
				<header className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0">
						<h1 className="text-lg font-semibold tracking-tight">{t("servers.title")}</h1>
						<p className="text-xs text-muted-foreground">
							{directory.isSuccess
								? t("servers.count", { count: servers.length })
								: t("servers.subtitle")}
						</p>
					</div>

					<div className="flex min-w-0 flex-wrap gap-2">
						<Button
							type="button"
							variant="outline"
							disabled={refreshing}
							onClick={handleRefresh}
							aria-label={t("common.refresh")}
							title={t("common.refresh")}
							className="min-h-11 min-w-11 pointer-fine:min-h-0 pointer-fine:min-w-0"
						>
							<RefreshCw aria-hidden="true" />
							<span className="hidden @sm:inline">{t("common.refresh")}</span>
						</Button>
						<Link
							to="/servers/new"
							search={filters}
							className={cn(
								buttonVariants(),
								"min-h-11 max-w-full whitespace-normal pointer-fine:min-h-0",
							)}
						>
							<Plus aria-hidden="true" />
							{t("servers.addServer")}
						</Link>
					</div>
				</header>
			)}

			{directory.isPending && (
				<p role="status" className="text-sm text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{directory.isError && (
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 p-3 text-sm">
					<p role="alert">{getApiErrorMessage(directory.error, t("servers.loadFailed"))}</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={handleRefresh}
						disabled={refreshing}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{runtime.error && (
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 p-3 text-sm">
					<p role="alert">{getApiErrorMessage(runtime.error, t("servers.statusFailed"))}</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={handleRefresh}
						disabled={refreshing}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{selectionMissing && (
				<p
					role="status"
					className="rounded-xl border border-border p-3 text-sm text-muted-foreground"
				>
					{t("servers.missing")}
				</p>
			)}

			{selected ? (
				<ServerWorkspace key={selected.id} server={selected} status={getStatus(selected.id)} />
			) : (
				directory.data && <ServerList servers={servers} getStatus={getStatus} />
			)}
		</div>
	)
}

export default ServersPage
