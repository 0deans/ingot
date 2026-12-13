import { getRouteApi, Link } from "@tanstack/react-router"
import {
	ArrowLeft,
	ArrowUpRight,
	Moon,
	Play,
	Plug,
	RefreshCw,
	RotateCw,
	Server,
	Square,
	Unplug,
} from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import type {
	RemoteActionCategory,
	RemoteMutationAction,
	RemoteOperationResult,
	RemotePairedPeer,
	RemotePathKind,
	RemoteServerSummary,
} from "@/bindings"
import {
	createRemoteOperationId,
	useGetRemoteOperation,
	useIsRemoteActionPending,
	useRemoteServersList,
	useRemoteSubscription,
	useRunRemoteAction,
} from "@/features/servers/api/remoteServersApi"
import RemoteGrantBadge from "@/features/servers/components/RemoteGrantBadge"
import RemoteMetricsPanel from "@/features/servers/components/RemoteMetricsPanel"
import RemotePlayerAdminCard from "@/features/servers/components/RemotePlayerAdminCard"
import RemoteServerConsole from "@/features/servers/components/RemoteServerConsole"
import RemoteStatusBadge from "@/features/servers/components/RemoteStatusBadge"
import { useDocumentActive } from "@/features/servers/hooks/useDocumentActive"
import { useRemotePeerActions } from "@/features/servers/hooks/useRemoteConnections"
import type { ServerTab } from "@/features/servers/serversSearch"
import {
	type RemotePeerSessionRecord,
	selectRemotePeerSession,
	useRemoteConnectionStore,
} from "@/features/servers/stores/remoteConnectionStore"
import { useRemotePeers } from "@/features/settings/api/remoteApi"
import { extractApiError, getApiErrorMessage } from "@/shared/api/apiError"
import DetailHeader from "@/shared/components/DetailHeader"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { cn } from "@/shared/lib/utils"
import { Button, buttonVariants } from "@/shared/ui/button"

interface RemoteServerWorkspaceProps {
	peerId: string
	serverId: string
}

interface RemoteActiveSessionWorkspaceProps {
	peer: RemotePairedPeer
	session: RemotePeerSessionRecord
	sessionId: string
	serverId: string
	documentActive: boolean
	requestedTab: ServerTab | undefined
	onNavigateTab: (tab: "overview" | "console") => void
	onDisconnect: () => void
}

type RemoteWorkspaceTab = "overview" | "console"

interface TrackedRemoteActionState {
	operationId: string
	action: RemoteMutationAction
	result: RemoteOperationResult | null
	error: unknown
}

const ALL_MUTATION_ACTIONS = new Set<RemoteActionCategory>([
	"start",
	"stop",
	"sleep",
	"restart",
	"consoleCommand",
	"playerAdmin",
])

const serversRoute = getRouteApi("/servers")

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

const findRemoteServerById = (
	servers: readonly RemoteServerSummary[] | undefined,
	serverId: string,
): RemoteServerSummary | undefined => {
	if (!servers) {
		return undefined
	}
	const found = servers.find((entry) => {
		return entry.serverId === serverId
	})
	return found
}

const BackToServersLink = ({ label }: { label: string }) => {
	return (
		<Link
			from="/servers"
			to="/servers"
			search={(previous) => {
				return {
					q: previous.q,
					core: previous.core,
				}
			}}
			resetScroll={false}
			className={cn(
				buttonVariants({ size: "icon", variant: "outline" }),
				"size-11 pointer-fine:size-8",
			)}
			aria-label={label}
		>
			<ArrowLeft aria-hidden="true" />
		</Link>
	)
}

const RemoteActiveSessionWorkspace = ({
	peer,
	session,
	sessionId,
	serverId,
	documentActive,
	requestedTab,
	onNavigateTab,
	onDisconnect,
}: RemoteActiveSessionWorkspaceProps) => {
	const { t, i18n } = useTranslation()
	const serversQuery = useRemoteServersList(peer.peerId, sessionId)
	const actionPending = useIsRemoteActionPending(peer.peerId, serverId)
	const runActionMutation = useRunRemoteAction(peer.peerId, sessionId, serverId)
	const getOperationMutation = useGetRemoteOperation(peer.peerId, sessionId)

	const [trackedAction, setTrackedAction] = useState<TrackedRemoteActionState | null>(null)

	const catalogSummary = findRemoteServerById(serversQuery.data?.servers, serverId)
	const serverAuthorized = serversQuery.isSuccess && catalogSummary !== undefined
	const hasCapStatus = session.negotiatedCapabilities.includes("statusStream")
	const hasCapMetrics = session.negotiatedCapabilities.includes("metricsStream")
	const hasCapLogs = session.negotiatedCapabilities.includes("logStream")
	const hasCapMutations = session.negotiatedCapabilities.includes("mutations")
	const catalogCanView =
		catalogSummary !== undefined &&
		catalogSummary.effectiveGrant !== "none" &&
		catalogSummary.supportedActions.includes("viewStatus")

	const statusEnabled = serverAuthorized && catalogCanView && hasCapStatus && documentActive
	const statusSnapshot = useRemoteSubscription({
		peerId: peer.peerId,
		sessionId,
		serverId,
		kind: "status",
		enabled: statusEnabled,
	})

	const activeSummary = serverAuthorized ? (statusSnapshot.summary ?? catalogSummary) : null
	const statusSetupError = extractApiError(statusSnapshot.setupError)
	const statusDenied =
		statusSnapshot.streamError === "denied" || statusSetupError?.kind === "unauthorized"

	const activeTab: RemoteWorkspaceTab = requestedTab === "console" ? "console" : "overview"
	const canSubscribeMetrics =
		activeSummary !== null &&
		!statusDenied &&
		activeSummary.effectiveGrant !== "none" &&
		activeSummary.supportedActions.includes("subscribeMetrics") &&
		hasCapMetrics
	const isAdmin =
		activeSummary !== null &&
		!statusDenied &&
		activeSummary.effectiveGrant === "admin" &&
		activeSummary.supportedActions.includes("subscribeLogs") &&
		hasCapLogs

	const metricsEnabled = canSubscribeMetrics && documentActive && activeTab === "overview"
	const metricsSnapshot = useRemoteSubscription({
		peerId: peer.peerId,
		sessionId,
		serverId,
		kind: "metrics",
		enabled: metricsEnabled,
	})

	const logsEnabled = isAdmin && activeTab === "console" && documentActive

	const handleCloseConsole = useCallback(() => {
		onNavigateTab("overview")
	}, [onNavigateTab])

	const handleRunAction = useCallback(
		(action: RemoteMutationAction) => {
			if (actionPending) {
				return
			}
			const operationId = createRemoteOperationId()
			getOperationMutation.reset()
			setTrackedAction({
				operationId,
				action,
				result: null,
				error: null,
			})
			void runActionMutation
				.mutateAsync({ operationId, action })
				.then((result) => {
					setTrackedAction((current) => {
						if (current === null || current.operationId !== operationId) {
							return current
						}
						return {
							...current,
							result,
							error: null,
						}
					})
				})
				.catch((error: unknown) => {
					setTrackedAction((current) => {
						if (current === null || current.operationId !== operationId) {
							return current
						}
						return {
							...current,
							result: null,
							error,
						}
					})
				})
		},
		[actionPending, getOperationMutation, runActionMutation],
	)

	const handleCheckOperation = useCallback(() => {
		if (trackedAction === null || getOperationMutation.isPending) {
			return
		}
		const targetOpId = trackedAction.operationId
		void getOperationMutation
			.mutateAsync(targetOpId)
			.then((result) => {
				setTrackedAction((current) => {
					if (current === null || current.operationId !== targetOpId) {
						return current
					}
					return {
						...current,
						result,
						error: null,
					}
				})
			})
			.catch(() => {
				// Preserve `trackedAction.operationId` so the user can manually re-query later.
			})
	}, [getOperationMutation, trackedAction])

	const hostName = peer.displayName ?? peer.peerId
	const lastContactText =
		peer.lastContactUnixMs !== null
			? t("settings.remote.devices.lastContact", {
					time: formatLastContact(peer.lastContactUnixMs, i18n.resolvedLanguage),
				})
			: t("settings.remote.devices.lastContactNever")

	if (serversQuery.isPending) {
		return (
			<section className="flex min-w-0 flex-col gap-4" aria-label={serverId}>
				<DetailHeader>
					<div className="flex items-center gap-3">
						<BackToServersLink label={t("servers.backToList")} />
						<div>
							<h1 className="text-base font-semibold wrap-anywhere">{serverId}</h1>
							<p className="text-xs text-muted-foreground">{hostName}</p>
						</div>
					</div>
				</DetailHeader>
				<p role="status" className="text-sm text-muted-foreground">
					{t("servers.remote.loadingServers")}
				</p>
			</section>
		)
	}

	if (serversQuery.isError) {
		const apiError = extractApiError(serversQuery.error)
		const isDenied = apiError?.kind === "unauthorized"
		return (
			<section className="flex min-w-0 flex-col gap-4" aria-label={serverId}>
				<DetailHeader>
					<div className="flex items-center gap-3">
						<BackToServersLink label={t("servers.backToList")} />
						<div>
							<h1 className="text-base font-semibold wrap-anywhere">{serverId}</h1>
							<p className="text-xs text-muted-foreground">{hostName}</p>
						</div>
					</div>
				</DetailHeader>
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 p-3 text-sm">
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
			</section>
		)
	}

	if (activeSummary === null) {
		return (
			<section className="flex min-w-0 flex-col gap-4" aria-label={serverId}>
				<DetailHeader>
					<div className="flex items-center gap-3">
						<BackToServersLink label={t("servers.backToList")} />
						<div>
							<h1 className="text-base font-semibold wrap-anywhere">{serverId}</h1>
							<p className="text-xs text-muted-foreground">{hostName}</p>
						</div>
					</div>
				</DetailHeader>
				<p
					role="alert"
					className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
				>
					{t("servers.remote.serverUnavailableOrRevoked")}
				</p>
			</section>
		)
	}

	const effectiveLifecycleState = statusSnapshot.lifecycleState ?? activeSummary.lifecycleState
	const availableTabs: SegmentedOption<RemoteWorkspaceTab>[] = [
		{ value: "overview", label: t("servers.tabs.overview") },
	]
	if (isAdmin) {
		availableTabs.push({ value: "console", label: t("servers.tabs.console") })
	}

	const canOperate =
		!statusDenied &&
		hasCapMutations &&
		(activeSummary.effectiveGrant === "operate" || activeSummary.effectiveGrant === "admin")
	const showStart = canOperate && activeSummary.supportedActions.includes("start")
	const showStop = canOperate && activeSummary.supportedActions.includes("stop")
	const showSleep = canOperate && activeSummary.supportedActions.includes("sleep")
	const showRestart = canOperate && activeSummary.supportedActions.includes("restart")

	const canClickStart =
		!actionPending &&
		(effectiveLifecycleState === "stopped" ||
			effectiveLifecycleState === "sleeping" ||
			effectiveLifecycleState === "unavailable" ||
			effectiveLifecycleState === "stale")
	const canClickStop =
		!actionPending &&
		effectiveLifecycleState !== "stopped" &&
		effectiveLifecycleState !== "stopping"
	const canClickSleep = !actionPending && effectiveLifecycleState === "running"
	const canClickRestart = !actionPending && effectiveLifecycleState === "running"

	const hasUnavailableMutations =
		!hasCapMutations &&
		activeSummary.supportedActions.some((action) => {
			return ALL_MUTATION_ACTIONS.has(action)
		})
	const showAdminSection = !statusDenied && activeSummary.effectiveGrant === "admin"
	const canSendConsoleCommands =
		isAdmin && hasCapMutations && activeSummary.supportedActions.includes("consoleCommand")
	const consoleActionSupported = activeSummary.supportedActions.includes("consoleCommand")
	const playerAdminSupported = activeSummary.supportedActions.includes("playerAdmin")

	const renderOperationBanner = () => {
		if (actionPending) {
			const actionKind = trackedAction?.action.kind ?? "start"
			const actionLabel = t(`servers.remote.actions.${actionKind}`)
			return (
				<p
					role="status"
					className="rounded-xl border border-border bg-card/65 p-3 text-xs text-muted-foreground"
				>
					{t("servers.remote.operation.pending", { action: actionLabel })}
				</p>
			)
		}

		if (trackedAction === null) {
			return null
		}

		const actionLabel = t(`servers.remote.actions.${trackedAction.action.kind}`)

		if (trackedAction.result !== null) {
			const opStatus = trackedAction.result.status
			switch (opStatus.kind) {
				case "succeeded": {
					const isCommandDelivery =
						trackedAction.result.outcomeDetail === "commandDelivered" ||
						trackedAction.result.actionCategory === "consoleCommand" ||
						trackedAction.result.actionCategory === "playerAdmin"
					const message = isCommandDelivery
						? t("servers.remote.operation.commandDelivered")
						: t("servers.remote.operation.succeeded", { action: actionLabel })
					return (
						<p
							role="status"
							className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300"
						>
							{message}
						</p>
					)
				}
				case "pending": {
					return (
						<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/65 p-3 text-xs">
							<p role="status" className="text-muted-foreground">
								{t("servers.remote.operation.pending", { action: actionLabel })}
							</p>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={getOperationMutation.isPending}
								onClick={handleCheckOperation}
							>
								<RefreshCw
									aria-hidden="true"
									className={cn(getOperationMutation.isPending && "animate-spin")}
								/>
								{getOperationMutation.isPending
									? t("servers.remote.operation.checkingStatus")
									: t("servers.remote.operation.checkStatus")}
							</Button>
						</div>
					)
				}
				case "failed": {
					return (
						<p
							role="alert"
							className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
						>
							{t("servers.remote.operation.failedWithReason", {
								action: actionLabel,
								reason: t(`servers.remote.operation.failures.${opStatus.reason}`),
							})}
						</p>
					)
				}
				case "partial": {
					const isRestart = trackedAction.result.actionCategory === "restart"
					const reasonText = t(`servers.remote.operation.failures.${opStatus.reason}`)
					const message = isRestart
						? t("servers.remote.operation.partialRestart", { reason: reasonText })
						: t("servers.remote.operation.partial", {
								action: actionLabel,
								reason: reasonText,
							})
					return (
						<div
							role="alert"
							className="border-warning/30 bg-warning/10 text-warning flex flex-wrap items-center gap-2 rounded-xl border p-3 text-xs"
						>
							<span className="border-warning/40 bg-warning/15 rounded-full border px-2 py-0.5 text-[11px] font-medium">
								{t("servers.remote.operation.partialBadge")}
							</span>
							<p className="min-w-0 flex-1">{message}</p>
						</div>
					)
				}
				case "denied": {
					return (
						<p
							role="alert"
							className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
						>
							{t("servers.remote.operation.denied", { action: actionLabel })}
						</p>
					)
				}
				case "cancelled": {
					return (
						<p
							role="status"
							className="rounded-xl border border-border bg-card/65 p-3 text-xs text-muted-foreground"
						>
							{t("servers.remote.operation.cancelled", { action: actionLabel })}
						</p>
					)
				}
				case "uncertain": {
					return (
						<div className="border-warning/30 bg-warning/10 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-xs">
							<div className="grid gap-1">
								<p role="alert" className="text-warning font-medium">
									{t("servers.remote.operation.uncertain")}
								</p>
								<p className="font-mono text-[11px] text-muted-foreground">
									{t("servers.remote.operation.operationIdLabel", {
										id: trackedAction.operationId,
									})}
								</p>
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={getOperationMutation.isPending}
								onClick={handleCheckOperation}
							>
								<RefreshCw
									aria-hidden="true"
									className={cn(getOperationMutation.isPending && "animate-spin")}
								/>
								{getOperationMutation.isPending
									? t("servers.remote.operation.checkingStatus")
									: t("servers.remote.operation.checkStatus")}
							</Button>
						</div>
					)
				}
			}
		}

		if (trackedAction.error !== null) {
			const apiError = extractApiError(trackedAction.error)
			const isUncertain =
				apiError?.kind === "incompleteRecovery" || apiError?.kind === "providerUnavailable"

			if (isUncertain) {
				return (
					<div className="border-warning/30 bg-warning/10 flex flex-col gap-2 rounded-xl border p-3 text-xs">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="grid gap-1">
								<p role="alert" className="text-warning font-medium">
									{t("servers.remote.operation.uncertain")}
								</p>
								<p className="font-mono text-[11px] text-muted-foreground">
									{t("servers.remote.operation.operationIdLabel", {
										id: trackedAction.operationId,
									})}
								</p>
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={getOperationMutation.isPending}
								onClick={handleCheckOperation}
							>
								<RefreshCw
									aria-hidden="true"
									className={cn(getOperationMutation.isPending && "animate-spin")}
								/>
								{getOperationMutation.isPending
									? t("servers.remote.operation.checkingStatus")
									: t("servers.remote.operation.checkStatus")}
							</Button>
						</div>
						{getOperationMutation.isError ? (
							<p role="alert" className="text-destructive">
								{getApiErrorMessage(
									getOperationMutation.error,
									t("servers.remote.operation.checkStatusFailed"),
								)}
							</p>
						) : null}
					</div>
				)
			}

			return (
				<p
					role="alert"
					className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
				>
					{getApiErrorMessage(trackedAction.error, t("servers.remote.operation.failedFallback"))}
				</p>
			)
		}

		return null
	}

	return (
		<section className="flex min-w-0 flex-col gap-4" aria-label={activeSummary.displayName}>
			<DetailHeader className="gap-y-4 @sm:flex-wrap @xl:flex-nowrap">
				<div className="flex w-full min-w-0 items-center gap-3 @xl:w-auto @xl:flex-1">
					<BackToServersLink label={t("servers.backToList")} />
					<span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-border bg-background/60 text-primary">
						<Server aria-hidden="true" className="size-5" />
					</span>
					<div className="min-w-0 flex-1">
						<h1 className="text-base font-semibold wrap-anywhere">{activeSummary.displayName}</h1>
						<p className="text-xs wrap-anywhere text-muted-foreground">
							{hostName} · {lastContactText}
						</p>
					</div>
				</div>
				<div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border pt-3 @xl:w-auto @xl:border-0 @xl:pt-0">
					<div className="flex flex-wrap items-center gap-2">
						<span className="inline-flex items-center rounded-full border border-border bg-foreground/5 px-2.5 py-1 text-xs font-medium text-muted-foreground">
							{t(getPathLabelKey(session.pathKind))}
						</span>
						<RemoteGrantBadge grant={activeSummary.effectiveGrant} />
						<RemoteStatusBadge status={effectiveLifecycleState} />
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{showStart && (
							<Button
								type="button"
								size="sm"
								disabled={!canClickStart}
								onClick={() => {
									handleRunAction({ kind: "start" })
								}}
							>
								<Play aria-hidden="true" />
								{t("servers.remote.actions.start")}
							</Button>
						)}
						{showStop && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={!canClickStop}
								onClick={() => {
									handleRunAction({ kind: "stop" })
								}}
							>
								<Square aria-hidden="true" />
								{t("servers.remote.actions.stop")}
							</Button>
						)}
						{showSleep && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={!canClickSleep}
								onClick={() => {
									handleRunAction({ kind: "sleep" })
								}}
							>
								<Moon aria-hidden="true" />
								{t("servers.remote.actions.sleep")}
							</Button>
						)}
						{showRestart && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={!canClickRestart}
								onClick={() => {
									handleRunAction({ kind: "restart" })
								}}
							>
								<RotateCw aria-hidden="true" />
								{t("servers.remote.actions.restart")}
							</Button>
						)}
						<Button type="button" variant="outline" size="sm" onClick={onDisconnect}>
							<Unplug aria-hidden="true" />
							{t("servers.remote.disconnect")}
						</Button>
					</div>
				</div>
			</DetailHeader>

			{renderOperationBanner()}

			{statusDenied && (
				<p
					role="alert"
					className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
				>
					{t("servers.remote.denied")}
				</p>
			)}

			{!statusDenied && effectiveLifecycleState === "stale" && (
				<p
					role="status"
					className="border-warning/30 bg-warning/10 text-warning rounded-xl border p-3 text-xs"
				>
					{t("servers.remote.staleNotice")}
				</p>
			)}

			{!statusDenied &&
				(effectiveLifecycleState === "unavailable" ||
					statusSnapshot.streamError === "unavailable") && (
					<p
						role="status"
						className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
					>
						{t("servers.remote.unavailableNotice")}
					</p>
				)}

			<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
				<SegmentedControl
					className="max-w-full [&_[role=tab]]:min-h-11 pointer-fine:[&_[role=tab]]:min-h-0"
					options={availableTabs}
					value={isAdmin ? activeTab : "overview"}
					onChange={onNavigateTab}
				/>
			</div>

			{activeTab === "console" && !isAdmin && (
				<p
					role="alert"
					className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
				>
					{t("servers.remote.console.adminRequired")}
				</p>
			)}

			{activeTab === "console" && isAdmin && !documentActive && (
				<p
					role="status"
					className="rounded-xl border border-border bg-card/65 p-3 text-xs text-muted-foreground"
				>
					{t("servers.remote.console.pausedInactive")}
				</p>
			)}

			{logsEnabled && (
				<RemoteServerConsole
					key={`${peer.peerId}:${sessionId}:${serverId}`}
					peerId={peer.peerId}
					sessionId={sessionId}
					serverId={serverId}
					enabled={logsEnabled}
					canSendCommands={canSendConsoleCommands}
					mutationsSupported={hasCapMutations}
					commandActionSupported={consoleActionSupported}
					lifecycleState={effectiveLifecycleState}
					onClose={handleCloseConsole}
				/>
			)}

			{activeTab === "overview" && (
				<div className="flex min-w-0 flex-col gap-3">
					<div className="grid min-w-0 gap-3 @2xl:grid-cols-2">
						<section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4">
							<h2 className="text-sm font-semibold">{t("servers.remote.capabilitiesTitle")}</h2>
							<div className="flex flex-wrap gap-1.5">
								{activeSummary.supportedActions.map((action) => {
									return (
										<span
											key={action}
											className="rounded-full border border-border bg-background/60 px-2.5 py-0.5 text-xs text-foreground"
										>
											{t(`servers.remote.actions.${action}`)}
										</span>
									)
								})}
							</div>
							{hasUnavailableMutations && (
								<p className="text-xs text-muted-foreground">
									{t("servers.remote.mutationsUnavailableNotice")}
								</p>
							)}
						</section>

						<section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<h2 className="text-sm font-semibold">{t("servers.tabs.console")}</h2>
								{isAdmin && (
									<Button
										type="button"
										size="sm"
										variant="outline"
										onClick={() => {
											onNavigateTab("console")
										}}
									>
										{t("servers.console.openConsole", { defaultValue: "Open console" })}
										<ArrowUpRight aria-hidden="true" />
									</Button>
								)}
							</div>
							<p className="text-xs text-muted-foreground">
								{isAdmin
									? t("servers.remote.console.openPrompt")
									: t("servers.remote.console.adminRequired")}
							</p>
						</section>
					</div>

					{showAdminSection && (
						<RemotePlayerAdminCard
							supported={playerAdminSupported}
							mutationsSupported={hasCapMutations}
							lifecycleState={effectiveLifecycleState}
							actionPending={actionPending}
							onRunAction={handleRunAction}
						/>
					)}

					<RemoteMetricsPanel
						status={metricsSnapshot.status}
						metrics={metricsSnapshot.metrics}
						history={metricsSnapshot.metricsHistory}
						streamError={metricsSnapshot.streamError}
						setupError={metricsSnapshot.setupError}
					/>
				</div>
			)}
		</section>
	)
}

const RemoteServerWorkspace = ({ peerId, serverId }: RemoteServerWorkspaceProps) => {
	const { t, i18n } = useTranslation()
	const search = serversRoute.useSearch()
	const navigate = serversRoute.useNavigate()
	const peersQuery = useRemotePeers()
	const { connectPeer, disconnectPeer } = useRemotePeerActions()
	const documentActive = useDocumentActive()

	const session = useRemoteConnectionStore(
		useShallow((state) => {
			return selectRemotePeerSession(state, peerId)
		}),
	)

	const pairedPeer = useMemo(() => {
		const found = peersQuery.data?.peers.find((entry) => {
			return entry.peerId === peerId
		})
		return found
	}, [peersQuery.data, peerId])

	const navigateTab = useCallback(
		(value: RemoteWorkspaceTab) => {
			void navigate({
				resetScroll: false,
				search: (previous) => {
					return {
						...previous,
						source: "remote",
						peer: peerId,
						server: serverId,
						tab: value === "overview" ? undefined : value,
					}
				},
			})
		},
		[navigate, peerId, serverId],
	)

	const handleDisconnect = useCallback(() => {
		if (session.sessionId !== null) {
			void disconnectPeer(peerId, session.sessionId)
		}
	}, [disconnectPeer, peerId, session.sessionId])

	if (peersQuery.isPending) {
		return (
			<section className="flex min-w-0 flex-col gap-4" aria-label={serverId}>
				<DetailHeader>
					<div className="flex items-center gap-3">
						<BackToServersLink label={t("servers.backToList")} />
						<h1 className="text-base font-semibold wrap-anywhere">{serverId}</h1>
					</div>
				</DetailHeader>
				<p role="status" className="text-sm text-muted-foreground">
					{t("servers.remote.loadingHosts")}
				</p>
			</section>
		)
	}

	if (peersQuery.isError) {
		return (
			<section className="flex min-w-0 flex-col gap-4" aria-label={serverId}>
				<DetailHeader>
					<div className="flex items-center gap-3">
						<BackToServersLink label={t("servers.backToList")} />
						<h1 className="text-base font-semibold wrap-anywhere">{serverId}</h1>
					</div>
				</DetailHeader>
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 p-3 text-sm">
					<p role="alert" className="min-w-0 flex-1 wrap-anywhere text-destructive">
						{getApiErrorMessage(peersQuery.error, t("servers.remote.hostsLoadFailed"))}
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							void peersQuery.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			</section>
		)
	}

	if (pairedPeer === undefined) {
		return (
			<section className="flex min-w-0 flex-col gap-4" aria-label={serverId}>
				<DetailHeader>
					<div className="flex items-center gap-3">
						<BackToServersLink label={t("servers.backToList")} />
						<div>
							<h1 className="text-base font-semibold wrap-anywhere">{serverId}</h1>
							<p className="font-mono text-xs wrap-anywhere text-muted-foreground">{peerId}</p>
						</div>
					</div>
				</DetailHeader>
				<p
					role="alert"
					className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
				>
					{t("servers.remote.peerRevokedNotice")}
				</p>
			</section>
		)
	}

	if (session.state !== "connected" || session.sessionId === null) {
		const hostName = pairedPeer.displayName ?? pairedPeer.peerId
		const lastContactText =
			pairedPeer.lastContactUnixMs !== null
				? t("settings.remote.devices.lastContact", {
						time: formatLastContact(pairedPeer.lastContactUnixMs, i18n.resolvedLanguage),
					})
				: t("settings.remote.devices.lastContactNever")

		return (
			<section className="flex min-w-0 flex-col gap-4" aria-label={serverId}>
				<DetailHeader>
					<div className="flex w-full min-w-0 items-center gap-3 @xl:w-auto @xl:flex-1">
						<BackToServersLink label={t("servers.backToList")} />
						<div>
							<h1 className="text-base font-semibold wrap-anywhere">{serverId}</h1>
							<p className="text-xs wrap-anywhere text-muted-foreground">
								{hostName} · {lastContactText}
							</p>
						</div>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={session.state === "connecting"}
						onClick={() => {
							void connectPeer(peerId)
						}}
					>
						<Plug aria-hidden="true" />
						{session.state === "connecting"
							? t("servers.remote.connection.connecting")
							: t("servers.remote.reconnect")}
					</Button>
				</DetailHeader>

				{session.error !== null && (
					<p
						role="alert"
						className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
					>
						{getApiErrorMessage(session.error, t("servers.remote.connectFailed"))}
					</p>
				)}

				{session.error === null && (
					<p
						role="status"
						className="rounded-xl border border-border bg-card/65 p-3 text-sm text-muted-foreground"
					>
						{session.reason ?? t("servers.remote.disconnectedWorkspaceNotice", { host: hostName })}
					</p>
				)}
			</section>
		)
	}

	const requestedTab = search.tab

	return (
		<RemoteActiveSessionWorkspace
			key={`${pairedPeer.peerId}:${session.sessionId}:${serverId}`}
			peer={pairedPeer}
			session={session}
			sessionId={session.sessionId}
			serverId={serverId}
			documentActive={documentActive}
			requestedTab={requestedTab}
			onNavigateTab={navigateTab}
			onDisconnect={handleDisconnect}
		/>
	)
}

export default RemoteServerWorkspace
