import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, ShieldAlert } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type {
	RemoteOperationFailureKind,
	RemoteReconciliationResolution,
	RemoteUnresolvedOperation,
} from "@/bindings"
import {
	useReconcileUnresolvedOperation,
	useUnresolvedOperations,
} from "@/features/settings/api/remoteApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatDateTime } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

type ReconciliationResolutionKind = RemoteReconciliationResolution["kind"]

interface OperationDraft {
	kind: ReconciliationResolutionKind | null
	failureReason: RemoteOperationFailureKind
}

interface PendingConfirmation {
	operation: RemoteUnresolvedOperation
	resolution: RemoteReconciliationResolution
}

const RESOLUTION_KINDS: readonly ReconciliationResolutionKind[] = [
	"confirmedSucceeded",
	"confirmedFailed",
	"confirmedPartial",
	"confirmedNotExecuted",
]

const FAILURE_KINDS: readonly RemoteOperationFailureKind[] = [
	"executionFailed",
	"timeout",
	"unavailable",
	"rejected",
	"unsupported",
	"busy",
	"conflict",
]

const DEFAULT_DRAFT: OperationDraft = {
	kind: null,
	failureReason: "executionFailed",
}

const isResolutionKind = (value: string | null): value is ReconciliationResolutionKind => {
	if (value === null) {
		return false
	}
	return RESOLUTION_KINDS.some((kind) => {
		return kind === value
	})
}

const isFailureKind = (value: string | null): value is RemoteOperationFailureKind => {
	if (value === null) {
		return false
	}
	return FAILURE_KINDS.some((kind) => {
		return kind === value
	})
}

const requiresFailureReason = (kind: ReconciliationResolutionKind | null): boolean => {
	return kind === "confirmedFailed" || kind === "confirmedPartial"
}

const getOperationKey = (operation: RemoteUnresolvedOperation): string => {
	return `${operation.peerId}:${operation.operationId}`
}

const getDraftForOperation = (
	drafts: Record<string, OperationDraft>,
	operationKey: string,
): OperationDraft => {
	const existing = drafts[operationKey]
	return existing ?? DEFAULT_DRAFT
}

const buildResolution = (draft: OperationDraft): RemoteReconciliationResolution | null => {
	if (draft.kind === null) {
		return null
	}
	switch (draft.kind) {
		case "confirmedSucceeded": {
			return { kind: "confirmedSucceeded" }
		}
		case "confirmedFailed": {
			return { kind: "confirmedFailed", reason: draft.failureReason }
		}
		case "confirmedPartial": {
			return { kind: "confirmedPartial", reason: draft.failureReason }
		}
		case "confirmedNotExecuted": {
			return { kind: "confirmedNotExecuted" }
		}
	}
}

const RemoteReconciliationCard = () => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const unresolvedQuery = useUnresolvedOperations()
	const reconcileMutation = useReconcileUnresolvedOperation()

	const [draftsByOperation, setDraftsByOperation] = useState<Record<string, OperationDraft>>({})
	const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null)

	const uncertainOperations = useMemo(() => {
		const operations = unresolvedQuery.data ?? []
		return operations.filter((operation) => {
			return operation.status.kind === "uncertain"
		})
	}, [unresolvedQuery.data])

	const resolutionLabels: Record<ReconciliationResolutionKind, string> = {
		confirmedSucceeded: t("settings.remote.reconciliation.resolutions.confirmedSucceeded"),
		confirmedFailed: t("settings.remote.reconciliation.resolutions.confirmedFailed"),
		confirmedPartial: t("settings.remote.reconciliation.resolutions.confirmedPartial"),
		confirmedNotExecuted: t("settings.remote.reconciliation.resolutions.confirmedNotExecuted"),
	}

	const failureKindLabels: Record<RemoteOperationFailureKind, string> = {
		executionFailed: t("settings.remote.reconciliation.failureKinds.executionFailed"),
		timeout: t("settings.remote.reconciliation.failureKinds.timeout"),
		unavailable: t("settings.remote.reconciliation.failureKinds.unavailable"),
		rejected: t("settings.remote.reconciliation.failureKinds.rejected"),
		unsupported: t("settings.remote.reconciliation.failureKinds.unsupported"),
		busy: t("settings.remote.reconciliation.failureKinds.busy"),
		conflict: t("settings.remote.reconciliation.failureKinds.conflict"),
	}

	const updateOperationDraft = (
		operationKey: string,
		updater: (current: OperationDraft) => OperationDraft,
	) => {
		setDraftsByOperation((previous) => {
			const current = getDraftForOperation(previous, operationKey)
			return {
				...previous,
				[operationKey]: updater(current),
			}
		})
	}

	const handleConfirmOutcome = () => {
		if (!pendingConfirm || reconcileMutation.isPending) {
			return
		}
		const targetKey = getOperationKey(pendingConfirm.operation)
		reconcileMutation.mutate(
			{
				peerId: pendingConfirm.operation.peerId,
				operationId: pendingConfirm.operation.operationId,
				resolution: pendingConfirm.resolution,
			},
			{
				onSuccess: () => {
					setPendingConfirm(null)
					setDraftsByOperation((previous) => {
						const entries = Object.entries(previous).filter(([key]) => {
							return key !== targetKey
						})
						return Object.fromEntries(entries)
					})
				},
			},
		)
	}

	const renderHeaderStatusBadge = () => {
		if (unresolvedQuery.isLoading) {
			return (
				<span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-foreground/5 px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground">
					<Loader2 className="size-3 shrink-0 animate-spin" />
					<span>{t("common.loading")}</span>
				</span>
			)
		}
		if (unresolvedQuery.isError || uncertainOperations.length > 0) {
			const countText = unresolvedQuery.isError
				? t("settings.remote.hosting.statusUnavailable")
				: t("settings.remote.reconciliation.statusBlocked", {
						count: uncertainOperations.length,
					})
			return (
				<span className="inline-flex shrink-0 items-center rounded-full border border-amber-500/35 bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-amber-700 dark:text-amber-300">
					{countText}
				</span>
			)
		}
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-emerald-700 dark:text-emerald-400">
				<CheckCircle2 className="size-3 shrink-0" />
				<span>{t("settings.remote.reconciliation.statusClear")}</span>
			</span>
		)
	}

	const renderBody = () => {
		if (unresolvedQuery.isLoading) {
			return (
				<div className="flex items-center gap-2 rounded-xl border border-border bg-foreground/2 px-3.5 py-3 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin text-primary" />
					<span>{t("settings.remote.reconciliation.loading")}</span>
				</div>
			)
		}

		if (unresolvedQuery.isError) {
			return (
				<div
					role="alert"
					className="flex flex-col items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-3 sm:flex-row sm:items-start sm:justify-between"
				>
					<div className="flex min-w-0 flex-1 items-start gap-2.5">
						<AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
						<div className="min-w-0 flex-1 space-y-1 text-xs">
							<p className="font-semibold text-destructive">
								{t("settings.remote.reconciliation.loadBlockedWarning")}
							</p>
							<p className="wrap-anywhere text-destructive/90">
								{getApiErrorMessage(
									unresolvedQuery.error,
									t("settings.remote.reconciliation.loadError"),
								)}
							</p>
						</div>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							void unresolvedQuery.refetch()
						}}
						className="cursor-pointer rounded-lg text-xs"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("common.retry")}</span>
					</Button>
				</div>
			)
		}

		if (uncertainOperations.length === 0) {
			return (
				<div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
					<CheckCircle2 className="size-4 shrink-0" />
					<p className="min-w-0 flex-1">{t("settings.remote.reconciliation.healthyNote")}</p>
				</div>
			)
		}

		return (
			<div className="grid gap-3">
				<div
					role="alert"
					className="flex items-start gap-2.5 rounded-xl border border-amber-500/45 bg-amber-500/12 px-3.5 py-3 text-xs text-amber-950 dark:text-amber-200"
				>
					<AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
					<p className="min-w-0 flex-1 leading-relaxed font-medium">
						{t("settings.remote.reconciliation.blockedAlert")}
					</p>
				</div>

				<div className="grid gap-2.5">
					{uncertainOperations.map((operation) => {
						const operationKey = getOperationKey(operation)
						const draft = getDraftForOperation(draftsByOperation, operationKey)
						const resolution = buildResolution(draft)
						const actionLabel = t(`servers.remote.actions.${operation.actionCategory}`)
						const issuedAtText = formatDateTime(operation.issuedAtUnixMs, locale)
						const showFailureReason = requiresFailureReason(draft.kind)

						return (
							<div
								key={operationKey}
								className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-foreground/3 p-3.5"
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex flex-wrap items-center gap-2">
										<span className="text-xs font-semibold text-foreground">{actionLabel}</span>
										<span className="inline-flex shrink-0 items-center rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-amber-700 dark:text-amber-300">
											{t("settings.remote.reconciliation.uncertainBadge")}
										</span>
									</div>
									<span className="text-[11px] text-muted-foreground">
										{t("settings.remote.reconciliation.issuedAt", { time: issuedAtText })}
									</span>
								</div>

								<div className="grid gap-1 text-[11px] text-muted-foreground sm:grid-cols-3">
									<div className="flex min-w-0 items-baseline gap-1">
										<span className="shrink-0">
											{t("settings.remote.reconciliation.serverLabel")}:
										</span>
										<code
											title={operation.serverId}
											className="min-w-0 truncate font-mono text-foreground"
										>
											{operation.serverId}
										</code>
									</div>
									<div className="flex min-w-0 items-baseline gap-1">
										<span className="shrink-0">
											{t("settings.remote.reconciliation.peerLabel")}:
										</span>
										<code
											title={operation.peerId}
											className="min-w-0 truncate font-mono text-foreground"
										>
											{operation.peerId}
										</code>
									</div>
									<div className="flex min-w-0 items-baseline gap-1">
										<span className="shrink-0">
											{t("settings.remote.reconciliation.operationLabel")}:
										</span>
										<code
											title={operation.operationId}
											className="min-w-0 truncate font-mono text-foreground"
										>
											{operation.operationId}
										</code>
									</div>
								</div>

								<div className="flex flex-wrap items-center gap-2">
									<Select
										value={draft.kind ?? ""}
										disabled={reconcileMutation.isPending}
										onValueChange={(nextValue) => {
											if (!isResolutionKind(nextValue)) {
												return
											}
											updateOperationDraft(operationKey, (current) => {
												return {
													...current,
													kind: nextValue,
												}
											})
										}}
									>
										<SelectTrigger
											aria-label={t("settings.remote.reconciliation.resolutionSelectAria", {
												operationId: operation.operationId,
											})}
											size="sm"
											className="min-w-48 rounded-lg text-xs"
										>
											<SelectValue
												placeholder={t("settings.remote.reconciliation.resolutionPlaceholder")}
											>
												{draft.kind !== null ? resolutionLabels[draft.kind] : null}
											</SelectValue>
										</SelectTrigger>
										<SelectContent>
											{RESOLUTION_KINDS.map((kind) => {
												return (
													<SelectItem key={kind} value={kind}>
														{resolutionLabels[kind]}
													</SelectItem>
												)
											})}
										</SelectContent>
									</Select>

									{showFailureReason ? (
										<Select
											value={draft.failureReason}
											disabled={reconcileMutation.isPending}
											onValueChange={(nextValue) => {
												if (!isFailureKind(nextValue)) {
													return
												}
												updateOperationDraft(operationKey, (current) => {
													return {
														...current,
														failureReason: nextValue,
													}
												})
											}}
										>
											<SelectTrigger
												aria-label={t("settings.remote.reconciliation.failureKindSelectAria", {
													operationId: operation.operationId,
												})}
												size="sm"
												className="min-w-40 rounded-lg text-xs"
											>
												<SelectValue>{failureKindLabels[draft.failureReason]}</SelectValue>
											</SelectTrigger>
											<SelectContent>
												{FAILURE_KINDS.map((kind) => {
													return (
														<SelectItem key={kind} value={kind}>
															{failureKindLabels[kind]}
														</SelectItem>
													)
												})}
											</SelectContent>
										</Select>
									) : null}

									<Button
										type="button"
										size="sm"
										disabled={resolution === null || reconcileMutation.isPending}
										onClick={() => {
											if (resolution === null) {
												return
											}
											reconcileMutation.reset()
											setPendingConfirm({ operation, resolution })
										}}
										className="cursor-pointer rounded-lg text-xs font-semibold"
									>
										<span>{t("settings.remote.reconciliation.reviewButton")}</span>
									</Button>
								</div>
							</div>
						)
					})}
				</div>
			</div>
		)
	}

	if (!unresolvedQuery.isLoading && !unresolvedQuery.isError && uncertainOperations.length === 0) {
		return null
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={ShieldAlert}
					title={t("settings.remote.reconciliation.title")}
					description={t("settings.remote.reconciliation.description")}
				/>
				<div className="flex shrink-0 flex-wrap items-center gap-2 @3xl:flex-nowrap">
					{renderHeaderStatusBadge()}
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={unresolvedQuery.isFetching}
						onClick={() => {
							void unresolvedQuery.refetch()
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						<RefreshCw
							className={cn("size-3.5 shrink-0", unresolvedQuery.isFetching && "animate-spin")}
						/>
						<span>{t("common.refresh")}</span>
					</Button>
				</div>
			</SettingsSectionCard.Header>

			<SettingsSectionCard.Body>{renderBody()}</SettingsSectionCard.Body>

			<Dialog
				open={pendingConfirm !== null}
				onOpenChange={(open) => {
					if (!open && !reconcileMutation.isPending) {
						reconcileMutation.reset()
						setPendingConfirm(null)
					}
				}}
			>
				<DialogContent showCloseButton={!reconcileMutation.isPending}>
					<DialogHeader>
						<DialogTitle>{t("settings.remote.reconciliation.dialogTitle")}</DialogTitle>
						<DialogDescription>
							{t("settings.remote.reconciliation.dialogDescription")}
						</DialogDescription>
					</DialogHeader>

					{pendingConfirm ? (
						<dl className="grid gap-2 rounded-xl border border-border bg-foreground/3 p-3 text-xs">
							<div className="flex items-center justify-between gap-2">
								<dt className="text-muted-foreground">
									{t("settings.remote.reconciliation.summaryAction")}
								</dt>
								<dd className="font-medium text-foreground">
									{t(`servers.remote.actions.${pendingConfirm.operation.actionCategory}`)}
								</dd>
							</div>
							<div className="flex min-w-0 items-baseline justify-between gap-2">
								<dt className="shrink-0 text-muted-foreground">
									{t("settings.remote.reconciliation.summaryServer")}
								</dt>
								<dd
									title={pendingConfirm.operation.serverId}
									className="min-w-0 truncate font-mono text-foreground"
								>
									{pendingConfirm.operation.serverId}
								</dd>
							</div>
							<div className="flex min-w-0 items-baseline justify-between gap-2">
								<dt className="shrink-0 text-muted-foreground">
									{t("settings.remote.reconciliation.summaryPeer")}
								</dt>
								<dd
									title={pendingConfirm.operation.peerId}
									className="min-w-0 truncate font-mono text-foreground"
								>
									{pendingConfirm.operation.peerId}
								</dd>
							</div>
							<div className="flex min-w-0 items-baseline justify-between gap-2">
								<dt className="shrink-0 text-muted-foreground">
									{t("settings.remote.reconciliation.summaryOperation")}
								</dt>
								<dd
									title={pendingConfirm.operation.operationId}
									className="min-w-0 truncate font-mono text-foreground"
								>
									{pendingConfirm.operation.operationId}
								</dd>
							</div>
							<div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
								<dt className="text-muted-foreground">
									{t("settings.remote.reconciliation.summaryOutcome")}
								</dt>
								<dd className="font-semibold text-foreground">
									{resolutionLabels[pendingConfirm.resolution.kind]}
								</dd>
							</div>
							{"reason" in pendingConfirm.resolution ? (
								<div className="flex items-center justify-between gap-2">
									<dt className="text-muted-foreground">
										{t("settings.remote.reconciliation.summaryFailureReason")}
									</dt>
									<dd className="font-medium text-foreground">
										{failureKindLabels[pendingConfirm.resolution.reason]}
									</dd>
								</div>
							) : null}
						</dl>
					) : null}

					{reconcileMutation.error ? (
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{getApiErrorMessage(
								reconcileMutation.error,
								t("settings.remote.reconciliation.reconcileError"),
							)}
						</p>
					) : null}

					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={reconcileMutation.isPending}
							onClick={() => {
								reconcileMutation.reset()
								setPendingConfirm(null)
							}}
							className="cursor-pointer rounded-xl text-xs"
						>
							{t("common.cancel")}
						</Button>
						<Button
							type="button"
							disabled={reconcileMutation.isPending}
							onClick={handleConfirmOutcome}
							className="cursor-pointer rounded-xl text-xs font-semibold"
						>
							{reconcileMutation.isPending
								? t("settings.remote.reconciliation.confirmingButton")
								: t("settings.remote.reconciliation.confirmButton")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</SettingsSectionCard>
	)
}

export default RemoteReconciliationCard
