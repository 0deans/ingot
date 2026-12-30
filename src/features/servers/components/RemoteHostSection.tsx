import { Link } from "@tanstack/react-router"
import {
	ChevronDown,
	ChevronRight,
	CircleAlert,
	Laptop,
	Plug,
	RefreshCw,
	Server,
	Unplug,
} from "lucide-react"
import { useId } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import type { RemotePairedPeer, RemotePathKind } from "@/bindings"
import {
	isAuthorizedEmptyRemoteServers,
	useRemoteServersList,
} from "@/features/servers/api/remoteServersApi"
import RemoteGrantBadge from "@/features/servers/components/RemoteGrantBadge"
import RemoteStatusBadge from "@/features/servers/components/RemoteStatusBadge"
import { useRemotePeerActions } from "@/features/servers/hooks/useRemoteConnections"
import {
	selectRemotePeerExpanded,
	selectRemotePeerSession,
	useRemoteConnectionStore,
} from "@/features/servers/stores/remoteConnectionStore"
import { getRemotePeerDisplayName } from "@/features/settings/api/remoteApi"
import { extractApiError, getApiErrorMessage } from "@/shared/api/apiError"
import { formatDateTime } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

interface RemoteHostSectionProps {
	peer: RemotePairedPeer
}

const getPathLabelKey = (
	pathKind: RemotePathKind,
): "servers.remote.path.direct" | "servers.remote.path.relay" | "servers.remote.path.resolving" => {
	switch (pathKind) {
		case "direct": {
			return "servers.remote.path.direct"
		}
		case "relay": {
			return "servers.remote.path.relay"
		}
		case "resolving": {
			return "servers.remote.path.resolving"
		}
	}
}

const RemoteHostSection = ({ peer }: RemoteHostSectionProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const panelId = useId()
	const { connectPeer, disconnectPeer, togglePeerExpanded } = useRemotePeerActions()

	const { session, expanded } = useRemoteConnectionStore(
		useShallow((state) => {
			return {
				session: selectRemotePeerSession(state, peer.peerId),
				expanded: selectRemotePeerExpanded(state, peer.peerId),
			}
		}),
	)

	const isConnected = session.state === "connected" && session.sessionId !== null
	const activeSessionId = session.sessionId ?? ""
	const serversQuery = useRemoteServersList(peer.peerId, activeSessionId, {
		enabled: isConnected,
	})

	const hostName = getRemotePeerDisplayName(peer)
	const lastContactText =
		peer.lastContactUnixMs !== null
			? t("settings.remote.devices.lastContact", {
					time: formatDateTime(peer.lastContactUnixMs, locale),
				})
			: t("settings.remote.devices.lastContactNever")

	const renderBody = () => {
		if (session.error !== null) {
			return (
				<div className="flex flex-wrap items-center gap-2 rounded-xl bg-destructive/5 p-3 text-xs leading-5">
					<CircleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
					<p role="alert" className="min-w-0 flex-[1_1_10rem] wrap-anywhere text-foreground">
						{getApiErrorMessage(session.error, t("servers.remote.connectFailed"))}
					</p>
					<Button
						type="button"
						variant="outline"
						className="ml-auto h-9 @xl/host:h-8"
						size="sm"
						onClick={() => {
							void connectPeer(peer.peerId)
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)
		}

		if (session.state === "connecting") {
			return (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.connectingMessage")}
				</p>
			)
		}

		if (!isConnected) {
			return (
				<div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
					{session.reason && (
						<p role="status" className="text-foreground">
							{session.reason}
						</p>
					)}
					<p>{t("servers.remote.disconnectedHint")}</p>
				</div>
			)
		}

		if (serversQuery.isPending) {
			return (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.loadingServers")}
				</p>
			)
		}

		if (serversQuery.isError) {
			const apiError = extractApiError(serversQuery.error)
			const isDenied = apiError?.kind === "unauthorized"
			return (
				<div className="flex flex-wrap items-center gap-2 rounded-xl bg-destructive/5 p-3 text-xs leading-5">
					<CircleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
					<p role="alert" className="min-w-0 flex-[1_1_10rem] wrap-anywhere text-foreground">
						{isDenied
							? t("servers.remote.denied")
							: getApiErrorMessage(serversQuery.error, t("servers.remote.loadFailed"))}
					</p>
					<Button
						type="button"
						variant="outline"
						className="ml-auto h-9 @xl/host:h-8"
						size="sm"
						disabled={serversQuery.isFetching}
						onClick={() => {
							void serversQuery.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)
		}

		if (isAuthorizedEmptyRemoteServers(serversQuery.data)) {
			return (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.emptyShared")}
				</p>
			)
		}

		const servers = serversQuery.data?.servers ?? []

		return (
			<ul className="flex flex-col gap-2">
				{servers.map((server) => {
					return (
						<li key={`${peer.peerId}:${activeSessionId}:${server.serverId}`}>
							<Link
								from="/servers"
								to="/servers"
								search={(previous) => {
									return {
										q: previous.q,
										core: previous.core,
										source: "remote",
										peer: peer.peerId,
										server: server.serverId,
									}
								}}
								resetScroll={false}
								aria-label={`${server.displayName} (${hostName})`}
								className="flex flex-col gap-2 rounded-xl border border-border bg-background/60 px-3 py-2.5 text-left transition-colors hover:border-foreground/20 focus-visible:outline-2 focus-visible:outline-ring @xl/host:flex-row @xl/host:items-center @xl/host:justify-between"
							>
								<div className="flex min-w-0 flex-1 items-center gap-2.5">
									<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-foreground/6 text-primary">
										<Server aria-hidden="true" className="size-4" />
									</span>
									<div className="min-w-0 flex-1">
										<p
											title={server.displayName}
											className="truncate text-sm font-medium text-foreground"
										>
											{server.displayName}
										</p>
										<p
											title={server.serverId}
											className="truncate font-mono text-[11px] text-muted-foreground"
										>
											{server.serverId}
										</p>
									</div>
								</div>
								<div className="flex shrink-0 flex-wrap items-center gap-2 pl-10 @xl/host:pl-0">
									<RemoteGrantBadge grant={server.effectiveGrant} />
									<RemoteStatusBadge status={server.lifecycleState} />
								</div>
							</Link>
						</li>
					)
				})}
			</ul>
		)
	}

	return (
		<section
			aria-label={hostName}
			className="@container/host flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-3.5"
		>
			<div className="flex flex-col gap-3 @xl/host:flex-row @xl/host:items-center">
				<button
					type="button"
					aria-expanded={expanded}
					aria-controls={panelId}
					onClick={() => {
						togglePeerExpanded(peer.peerId)
					}}
					className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-2 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-ring @xl/host:flex-1 @xl/host:gap-y-0.5"
				>
					<span className="grid size-9 place-items-center rounded-xl bg-primary/10 text-primary @xl/host:row-span-2">
						<Laptop aria-hidden="true" className="size-5" />
					</span>
					<span className="min-w-0 flex-1">
						<span title={hostName} className="block truncate text-sm font-semibold text-foreground">
							{hostName}
						</span>
						{peer.displayName && (
							<span
								title={peer.peerId}
								className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground"
							>
								{peer.peerId}
							</span>
						)}
					</span>
					<span
						title={lastContactText}
						className="col-span-full row-start-2 text-xs text-muted-foreground @xl/host:col-span-1 @xl/host:col-start-2"
					>
						{lastContactText}
					</span>
					<span className="col-start-3 row-start-1 text-muted-foreground @xl/host:row-span-2">
						{expanded ? (
							<ChevronDown aria-hidden="true" className="size-4" />
						) : (
							<ChevronRight aria-hidden="true" className="size-4" />
						)}
					</span>
				</button>

				<div className="flex flex-wrap items-center justify-between gap-2 @xl/host:flex-col @xl/host:items-end">
					<span className="inline-flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
						<span
							className={cn(
								"inline-flex items-center gap-1.5 font-medium",
								session.state === "connected" && "text-primary",
								session.state === "connecting" && "text-warning",
							)}
						>
							<span className="size-1.5 shrink-0 rounded-full bg-current" />
							{t(`servers.remote.connection.${session.state}`)}
						</span>
						{session.state !== "disconnected" && (
							<>
								<span aria-hidden="true" className="text-border">
									·
								</span>
								<span>{t(getPathLabelKey(session.pathKind))}</span>
							</>
						)}
					</span>
					<div className="flex items-center gap-2">
						{isConnected && (
							<>
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={serversQuery.isFetching}
									onClick={() => {
										void serversQuery.refetch()
									}}
									className="size-8"
									aria-label={t("servers.remote.refreshHost", { host: hostName })}
								>
									<RefreshCw aria-hidden="true" />
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									className="h-8 rounded-xl text-xs"
									onClick={() => {
										if (session.sessionId !== null) {
											void disconnectPeer(peer.peerId, session.sessionId)
										}
									}}
								>
									<Unplug aria-hidden="true" />
									{t("servers.remote.disconnect")}
								</Button>
							</>
						)}
						{!isConnected && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								className="h-8 rounded-xl text-xs"
								disabled={session.state === "connecting"}
								onClick={() => {
									void connectPeer(peer.peerId)
								}}
							>
								<Plug aria-hidden="true" />
								{session.state === "connecting"
									? t("servers.remote.connection.connecting")
									: t("servers.remote.connect")}
							</Button>
						)}
					</div>
				</div>
			</div>

			{expanded && (
				<div id={panelId} className="border-t border-border/70 pt-3">
					{renderBody()}
				</div>
			)}
		</section>
	)
}

export default RemoteHostSection
