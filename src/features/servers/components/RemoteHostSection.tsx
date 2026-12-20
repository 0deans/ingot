import { Link } from "@tanstack/react-router"
import { ChevronDown, ChevronRight, Laptop, Plug, RefreshCw, Server, Unplug } from "lucide-react"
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
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

interface RemoteHostSectionProps {
	peer: RemotePairedPeer
}

const formatLastContact = (unixMs: number, language: string | undefined): string => {
	try {
		return new Intl.DateTimeFormat(language, {
			dateStyle: "medium",
			timeStyle: "short",
		}).format(new Date(unixMs))
	} catch {
		return new Date(unixMs).toISOString()
	}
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
	const { t, i18n } = useTranslation()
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
					time: formatLastContact(peer.lastContactUnixMs, i18n.resolvedLanguage),
				})
			: t("settings.remote.devices.lastContactNever")

	const renderBody = () => {
		if (session.error !== null) {
			return (
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
					<p role="alert" className="min-w-0 flex-1 wrap-anywhere text-destructive">
						{getApiErrorMessage(session.error, t("servers.remote.connectFailed"))}
					</p>
					<Button
						type="button"
						variant="outline"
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
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
					<p role="alert" className="min-w-0 flex-1 wrap-anywhere text-destructive">
						{isDenied
							? t("servers.remote.denied")
							: getApiErrorMessage(serversQuery.error, t("servers.remote.loadFailed"))}
					</p>
					<Button
						type="button"
						variant="outline"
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
								className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background/60 px-3 py-2.5 text-left transition-colors hover:border-foreground/20 focus-visible:outline-2 focus-visible:outline-ring"
							>
								<div className="flex min-w-0 items-center gap-2.5">
									<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-foreground/6 text-primary">
										<Server aria-hidden="true" className="size-4" />
									</span>
									<div className="min-w-0">
										<p className="text-sm font-medium wrap-anywhere text-foreground">
											{server.displayName}
										</p>
										<p className="font-mono text-[11px] wrap-anywhere text-muted-foreground">
											{server.serverId}
										</p>
									</div>
								</div>
								<div className="flex flex-wrap items-center gap-2">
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
			className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-3.5"
		>
			<div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
				<button
					type="button"
					aria-expanded={expanded}
					aria-controls={panelId}
					onClick={() => {
						togglePeerExpanded(peer.peerId)
					}}
					className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-ring sm:items-center"
				>
					<span className="mt-0.5 shrink-0 text-muted-foreground sm:mt-0">
						{expanded ? (
							<ChevronDown aria-hidden="true" className="size-4" />
						) : (
							<ChevronRight aria-hidden="true" className="size-4" />
						)}
					</span>
					<Laptop
						aria-hidden="true"
						className="mt-0.5 size-4 shrink-0 text-muted-foreground sm:mt-0"
					/>
					<div className="min-w-0 flex-1">
						<div className="flex min-w-0 items-center gap-2">
							<span
								title={hostName}
								className="min-w-0 truncate text-sm font-semibold text-foreground"
							>
								{hostName}
							</span>
							<span
								className={cn(
									"inline-flex shrink-0 items-center rounded-full border border-border bg-foreground/5 px-2 py-0.5 text-[11px] font-medium text-muted-foreground",
									session.state === "connected" && "border-primary/25 bg-primary/10 text-primary",
									session.state === "connecting" && "border-warning/25 bg-warning/10 text-warning",
								)}
							>
								{t(`servers.remote.connection.${session.state}`)}
							</span>
							{session.state !== "disconnected" && (
								<span className="inline-flex shrink-0 items-center rounded-full border border-border bg-foreground/5 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
									{t(getPathLabelKey(session.pathKind))}
								</span>
							)}
						</div>
						<p className="mt-0.5 truncate text-[11px] text-muted-foreground">
							{peer.displayName ? `${peer.peerId} · ` : ""}
							{lastContactText}
						</p>
					</div>
				</button>

				<div className="flex shrink-0 items-center gap-1.5 sm:justify-end">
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
								aria-label={t("servers.remote.refreshHost", { host: hostName })}
							>
								<RefreshCw aria-hidden="true" />
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								className="flex-1 sm:flex-initial"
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
							className="w-full sm:w-auto"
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

			{expanded && (
				<div id={panelId} className="border-t border-border/70 pt-3">
					{renderBody()}
				</div>
			)}
		</section>
	)
}

export default RemoteHostSection
