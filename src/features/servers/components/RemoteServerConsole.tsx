import { AlertTriangle, RefreshCw } from "lucide-react"
import { type FormEvent, useCallback, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { RemoteOperationResult, RemoteServerLifecycleState } from "@/bindings"
import {
	createRemoteOperationId,
	useGetRemoteOperation,
	useIsRemoteActionPending,
	useRemoteSubscription,
	useRunRemoteAction,
} from "@/features/servers/api/remoteServersApi"
import {
	type RemoteConsoleValidationError,
	validateRemoteConsoleCommand,
} from "@/features/servers/lib/remoteActionValidation"
import { extractApiError, getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"

interface RemoteServerConsoleProps {
	peerId: string
	sessionId: string
	serverId: string
	enabled: boolean
	canSendCommands: boolean
	mutationsSupported: boolean
	commandActionSupported: boolean
	lifecycleState: RemoteServerLifecycleState
	onClose: () => void
}

interface TrackedConsoleCommandState {
	operationId: string
	result: RemoteOperationResult | null
	error: unknown
}

const FOLLOW_TAIL_THRESHOLD_PX = 24

const RemoteServerConsole = ({
	peerId,
	sessionId,
	serverId,
	enabled,
	canSendCommands,
	mutationsSupported,
	commandActionSupported,
	lifecycleState,
	onClose,
}: RemoteServerConsoleProps) => {
	const { t } = useTranslation()
	const snapshot = useRemoteSubscription({
		peerId,
		sessionId,
		serverId,
		kind: "logs",
		enabled,
	})
	const actionPending = useIsRemoteActionPending(peerId, serverId)
	const runActionMutation = useRunRemoteAction(peerId, sessionId, serverId)
	const getOperationMutation = useGetRemoteOperation(peerId, sessionId)

	const viewportRef = useRef<HTMLDivElement>(null)

	const [followTail, setFollowTail] = useState(true)
	const [command, setCommand] = useState("")
	const [validationError, setValidationError] = useState<RemoteConsoleValidationError | null>(null)
	const [trackedCommand, setTrackedCommand] = useState<TrackedConsoleCommandState | null>(null)

	const handleCheckOperation = useCallback(() => {
		if (trackedCommand === null || getOperationMutation.isPending) {
			return
		}
		const targetOpId = trackedCommand.operationId
		void getOperationMutation
			.mutateAsync(targetOpId)
			.then((result) => {
				setTrackedCommand((current) => {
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
				// Keep operationId so the operator can retry checking status manually.
			})
	}, [getOperationMutation, trackedCommand])

	useLayoutEffect(() => {
		const viewport = viewportRef.current
		if (viewport && followTail) {
			viewport.scrollTop = viewport.scrollHeight
		}
	}, [snapshot.logs, followTail])

	const isRunning = lifecycleState === "running"
	const canSubmitCommand = canSendCommands && isRunning && !actionPending

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (!canSubmitCommand) {
			return
		}
		const trimmed = command.trim()
		const error = validateRemoteConsoleCommand(trimmed)
		if (error !== null) {
			setValidationError(error)
			return
		}
		setValidationError(null)
		const operationId = createRemoteOperationId()
		getOperationMutation.reset()
		setTrackedCommand({
			operationId,
			result: null,
			error: null,
		})
		void runActionMutation
			.mutateAsync({
				operationId,
				action: { kind: "consoleCommand", command: trimmed },
			})
			.then((result) => {
				if (result.status.kind === "succeeded") {
					setCommand("")
				}
				setTrackedCommand((current) => {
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
			.catch((cause: unknown) => {
				setTrackedCommand((current) => {
					if (current === null || current.operationId !== operationId) {
						return current
					}
					return {
						...current,
						result: null,
						error: cause,
					}
				})
			})
	}

	const renderCommandOutcome = () => {
		if (trackedCommand === null) {
			return null
		}
		if (actionPending && trackedCommand.result === null && trackedCommand.error === null) {
			return (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.operation.pending", {
						action: t("servers.remote.actions.consoleCommand"),
					})}
				</p>
			)
		}

		if (trackedCommand.result !== null) {
			const opStatus = trackedCommand.result.status
			switch (opStatus.kind) {
				case "succeeded": {
					return (
						<p
							role="status"
							className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-700 dark:text-emerald-300"
						>
							{t("servers.remote.operation.commandDelivered")}
						</p>
					)
				}
				case "pending":
				case "uncertain": {
					return (
						<div className="border-warning/30 bg-warning/10 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs">
							<p role="alert" className="text-warning">
								{opStatus.kind === "pending"
									? t("servers.remote.operation.pending", {
											action: t("servers.remote.actions.consoleCommand"),
										})
									: t("servers.remote.operation.uncertain")}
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
						<p role="alert" className="text-xs text-destructive">
							{t("servers.remote.operation.failedWithReason", {
								action: t("servers.remote.actions.consoleCommand"),
								reason: t(`servers.remote.operation.failures.${opStatus.reason}`),
							})}
						</p>
					)
				}
				case "partial": {
					return (
						<p role="alert" className="text-xs text-destructive">
							{t("servers.remote.operation.partial", {
								action: t("servers.remote.actions.consoleCommand"),
								reason: t(`servers.remote.operation.failures.${opStatus.reason}`),
							})}
						</p>
					)
				}
				case "denied": {
					return (
						<p role="alert" className="text-xs text-destructive">
							{t("servers.remote.operation.denied", {
								action: t("servers.remote.actions.consoleCommand"),
							})}
						</p>
					)
				}
				case "cancelled": {
					return (
						<p role="status" className="text-xs text-muted-foreground">
							{t("servers.remote.operation.cancelled", {
								action: t("servers.remote.actions.consoleCommand"),
							})}
						</p>
					)
				}
			}
		}

		if (trackedCommand.error !== null) {
			const apiError = extractApiError(trackedCommand.error)
			const isUncertain =
				apiError?.kind === "incompleteRecovery" || apiError?.kind === "providerUnavailable"
			if (isUncertain) {
				return (
					<div className="border-warning/30 bg-warning/10 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs">
						<p role="alert" className="text-warning">
							{t("servers.remote.operation.uncertain")}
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
			return (
				<p role="alert" className="text-xs text-destructive">
					{getApiErrorMessage(trackedCommand.error, t("servers.remote.operation.failedFallback"))}
				</p>
			)
		}

		return null
	}

	return (
		<section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-xl border border-border bg-card p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-sm font-medium">{t("servers.console.sessionOutput")}</h2>
				<div className="flex min-w-0 flex-wrap gap-2">
					{!followTail && snapshot.logs.length > 0 && (
						<Button
							type="button"
							variant="outline"
							className="min-h-11 pointer-fine:min-h-0"
							onClick={() => {
								setFollowTail(true)
							}}
						>
							{t("servers.console.jumpToLatest")}
						</Button>
					)}
					<Button
						type="button"
						variant="outline"
						className="min-h-11 pointer-fine:min-h-0"
						onClick={onClose}
					>
						{t("servers.remote.console.closeConsole")}
					</Button>
				</div>
			</div>

			{snapshot.status === "error" && (
				<p role="alert" className="text-sm text-destructive">
					{snapshot.streamError !== null
						? t(`servers.remote.streamErrors.${snapshot.streamError}`)
						: getApiErrorMessage(snapshot.setupError, t("servers.remote.console.loadFailed"))}
				</p>
			)}

			{snapshot.status === "closed" && snapshot.streamError === null && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.console.streamClosed")}
				</p>
			)}

			<div
				ref={viewportRef}
				role="region"
				aria-label={t("servers.remote.console.liveTitle")}
				tabIndex={0}
				onScroll={(event) => {
					const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
					setFollowTail(scrollHeight - scrollTop - clientHeight <= FOLLOW_TAIL_THRESHOLD_PX)
				}}
				className="custom-scrollbar h-[clamp(9rem,calc(100dvh-33rem),36rem)] min-w-0 overflow-auto overscroll-contain rounded-lg border border-border bg-background p-3 focus-visible:ring-2 focus-visible:ring-ring @xl:h-[clamp(12rem,calc(100dvh-18rem),48rem)]"
			>
				{snapshot.status === "subscribing" && (
					<p role="status" className="text-sm text-muted-foreground">
						{t("common.loading")}
					</p>
				)}
				{snapshot.status === "active" && snapshot.logs.length === 0 && (
					<p className="text-sm text-muted-foreground">{t("servers.remote.console.waiting")}</p>
				)}
				{snapshot.logs.length > 0 && (
					<div className="flex flex-col font-mono text-xs">
						{snapshot.logs.map((entry) => {
							if (entry.kind === "gap") {
								return (
									<div
										key={`gap-${entry.sequence}`}
										role="status"
										className="border-warning/30 bg-warning/10 text-warning my-1 rounded border px-2 py-1"
									>
										{t("servers.remote.console.logGap", { count: entry.droppedCount })}
									</div>
								)
							}
							return (
								<pre
									key={`line-${entry.sequence}`}
									className={cn(
										"font-mono text-xs wrap-anywhere whitespace-pre-wrap",
										entry.severity === "warn" && "text-amber-600 dark:text-amber-300",
										entry.severity === "error" && "text-destructive",
									)}
								>
									{entry.truncated
										? t("servers.remote.console.truncatedInline", {
												message: entry.text,
												suffix: t("servers.remote.console.truncated"),
											})
										: entry.text}
								</pre>
							)
						})}
					</div>
				)}
			</div>

			{canSendCommands ? (
				<div className="flex min-w-0 flex-col gap-2">
					<form
						className="grid min-w-0 gap-2 @sm:grid-cols-[minmax(0,1fr)_auto]"
						onSubmit={handleSubmit}
					>
						<Input
							aria-label={t("servers.remote.console.commandLabel")}
							placeholder={t("servers.remote.console.commandPlaceholder")}
							className="min-h-11 min-w-0 font-mono pointer-fine:min-h-0"
							disabled={!isRunning}
							readOnly={actionPending}
							autoComplete="off"
							value={command}
							onChange={(event) => {
								setCommand(event.currentTarget.value)
								if (validationError !== null) {
									setValidationError(null)
								}
							}}
						/>
						<Button
							type="submit"
							disabled={!canSubmitCommand}
							className="min-h-11 pointer-fine:min-h-0"
						>
							{t("servers.remote.console.sendCommand")}
						</Button>
					</form>

					{!isRunning && (
						<p className="text-xs text-muted-foreground">
							{t("servers.remote.console.commandsUnavailable")}
						</p>
					)}

					{validationError !== null && (
						<p role="alert" className="text-xs text-destructive">
							{t(`servers.remote.console.validation.${validationError}`)}
						</p>
					)}

					{renderCommandOutcome()}
					<p role="note" className="flex items-start gap-2 text-xs text-muted-foreground">
						<AlertTriangle aria-hidden="true" className="text-warning mt-0.5 size-3.5 shrink-0" />
						<span>{t("servers.remote.console.pluginWarning")}</span>
					</p>
				</div>
			) : (
				<p className="text-xs text-muted-foreground">
					{mutationsSupported && !commandActionSupported
						? t("servers.remote.console.commandsUnsupported")
						: t("servers.remote.console.commandsReadOnlyNotice")}
				</p>
			)}
		</section>
	)
}

export default RemoteServerConsole
