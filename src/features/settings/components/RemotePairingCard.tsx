import { useQueryClient } from "@tanstack/react-query"
import {
	Check,
	CheckCircle2,
	Copy,
	KeyRound,
	Link2,
	Loader2,
	QrCode,
	RefreshCw,
	ScanQrCode,
	ShieldAlert,
	X,
} from "lucide-react"
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { RemotePairingAttempt } from "@/bindings"
import { remoteKeys, useCompletePendingPairing } from "@/features/settings/api/remoteApi"
import InvitationQrCode from "@/features/settings/components/InvitationQrCode"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import {
	scanPairingQrCode,
	validatePairingInvitationInput,
} from "@/features/settings/lib/qrScanner"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { rpc } from "@/shared/api/rpc"
import { isPairingQrScannerAvailable } from "@/shared/lib/platform"
import { isTauriRuntime } from "@/shared/lib/tauriCommands"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"

const isNonTerminalPhase = (attempt: RemotePairingAttempt | null): boolean => {
	if (!attempt) {
		return false
	}
	return (
		attempt.state.phase === "awaitingJoiner" ||
		attempt.state.phase === "comparing" ||
		attempt.state.phase === "pendingAck"
	)
}

const isTerminalPhase = (phase: RemotePairingAttempt["state"]["phase"]): boolean => {
	return phase === "paired" || phase === "expired" || phase === "cancelled" || phase === "failed"
}

const RemotePairingCard = () => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const completePendingPairing = useCompletePendingPairing()
	const {
		mutate: retryPendingAck,
		reset: resetPendingAck,
		isPending: isRetryingPendingAck,
	} = completePendingPairing

	const mountedRef = useRef(true)
	const activeAttemptRef = useRef<RemotePairingAttempt | null>(null)
	const unlistenRef = useRef<(() => void) | null>(null)
	const listenerPromiseRef = useRef<Promise<void> | null>(null)
	const operationSeqRef = useRef(0)
	const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const scanAbortControllerRef = useRef<AbortController | null>(null)

	const [activeAttempt, setActiveAttempt] = useState<RemotePairingAttempt | null>(null)
	const [transientInvitation, setTransientInvitation] = useState<string | null>(null)
	const [pasteInput, setPasteInput] = useState("")
	const [isBusy, setIsBusy] = useState(false)
	const [isScanning, setIsScanning] = useState(false)
	const [actionError, setActionError] = useState<string | null>(null)
	const [scannerNotice, setScannerNotice] = useState<string | null>(null)
	const [copiedState, setCopiedState] = useState<"idle" | "copied" | "failed">("idle")
	const [nowMs, setNowMs] = useState(() => {
		return Date.now()
	})

	const applyAttemptUpdate = useCallback(
		(nextAttempt: RemotePairingAttempt) => {
			activeAttemptRef.current = nextAttempt
			setActiveAttempt(nextAttempt)

			if (nextAttempt.state.phase !== "awaitingJoiner") {
				setTransientInvitation(null)
			}
			if (nextAttempt.state.phase === "paired") {
				void queryClient.invalidateQueries({ queryKey: remoteKeys.peers() })
				void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
			} else if (isTerminalPhase(nextAttempt.state.phase)) {
				void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
			}
		},
		[queryClient],
	)

	const ensureListenerRegistered = useCallback(async () => {
		if (unlistenRef.current !== null) {
			return
		}
		if (listenerPromiseRef.current !== null) {
			await listenerPromiseRef.current
			return
		}

		const subscribe = async () => {
			try {
				const dispose = await rpc.events.on_remote_pairing_changed.on((incoming) => {
					if (!mountedRef.current) {
						return
					}
					const current = activeAttemptRef.current
					if (current === null || current.attemptId !== incoming.attemptId) {
						return
					}
					applyAttemptUpdate(incoming)
				})

				if (!mountedRef.current) {
					dispose()
					return
				}
				unlistenRef.current = dispose
			} catch (error: unknown) {
				if (isTauriRuntime()) {
					throw error
				}
			} finally {
				listenerPromiseRef.current = null
			}
		}

		const pending = subscribe()
		listenerPromiseRef.current = pending
		await pending
	}, [applyAttemptUpdate])

	const handleCreateInvitation = useCallback(async () => {
		if (isBusy || isScanning) {
			return
		}
		const seq = operationSeqRef.current + 1
		operationSeqRef.current = seq
		resetPendingAck()
		setActionError(null)
		setScannerNotice(null)
		setIsBusy(true)

		try {
			await ensureListenerRegistered()
			const result = await rpc.remote.begin_pairing()
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			activeAttemptRef.current = result.attempt
			setActiveAttempt(result.attempt)
			setTransientInvitation(result.invitation)
			setPasteInput("")
			setCopiedState("idle")
			setNowMs(Date.now())
			void queryClient.invalidateQueries({ queryKey: remoteKeys.settings() })
		} catch (error: unknown) {
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setActionError(getApiErrorMessage(error, t("settings.remote.pairing.actionError")))
		} finally {
			if (mountedRef.current && seq === operationSeqRef.current) {
				setIsBusy(false)
			}
		}
	}, [ensureListenerRegistered, isBusy, isScanning, queryClient, resetPendingAck, t])

	const joinPairingPayload = useCallback(
		async (validatedPayload: string, clearPasteOnSuccess: boolean) => {
			const seq = operationSeqRef.current + 1
			operationSeqRef.current = seq
			resetPendingAck()
			setActionError(null)
			setScannerNotice(null)
			setIsBusy(true)

			try {
				await ensureListenerRegistered()
				const attempt = await rpc.remote.join_pairing(validatedPayload)
				if (!mountedRef.current || seq !== operationSeqRef.current) {
					return
				}
				if (clearPasteOnSuccess) {
					setPasteInput("")
				}
				setTransientInvitation(null)
				setNowMs(Date.now())
				applyAttemptUpdate(attempt)
			} catch (error: unknown) {
				if (!mountedRef.current || seq !== operationSeqRef.current) {
					return
				}
				setActionError(getApiErrorMessage(error, t("settings.remote.pairing.joinError")))
			} finally {
				if (mountedRef.current && seq === operationSeqRef.current) {
					setIsBusy(false)
				}
			}
		},
		[applyAttemptUpdate, ensureListenerRegistered, resetPendingAck, t],
	)

	const handleJoinPairing = useCallback(
		async (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault()
			if (isBusy || isScanning) {
				return
			}
			const validation = validatePairingInvitationInput(pasteInput)
			if (!validation.valid) {
				if (validation.reason === "empty") {
					return
				}
				setScannerNotice(null)
				setActionError(t("settings.remote.pairing.invalidInvitationError"))
				return
			}
			await joinPairingPayload(validation.payload, true)
		},
		[isBusy, isScanning, joinPairingPayload, pasteInput, t],
	)

	const handleScanQrCode = useCallback(async () => {
		if (isBusy || isScanning) {
			return
		}

		const seq = operationSeqRef.current + 1
		operationSeqRef.current = seq
		setActionError(null)
		setScannerNotice(null)
		setIsScanning(true)

		const controller = new AbortController()
		scanAbortControllerRef.current = controller

		try {
			const result = await scanPairingQrCode({ signal: controller.signal })
			if (scanAbortControllerRef.current === controller) {
				scanAbortControllerRef.current = null
			}
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setIsScanning(false)

			if (result.kind === "cancelled") {
				setScannerNotice(t("settings.remote.pairing.scanCancelledNotice"))
				return
			}
			if (result.kind === "unavailable") {
				setScannerNotice(
					t("settings.remote.pairing.scanUnavailableNotice", { reason: result.reason }),
				)
				return
			}
			if (result.kind === "failed") {
				setActionError(t("settings.remote.pairing.scanFailedError", { reason: result.reason }))
				return
			}

			const validation = validatePairingInvitationInput(result.payload)
			if (!validation.valid) {
				setActionError(t("settings.remote.pairing.invalidScannedQrError"))
				return
			}

			await joinPairingPayload(validation.payload, false)
		} catch (error: unknown) {
			if (scanAbortControllerRef.current === controller) {
				scanAbortControllerRef.current = null
			}
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setIsScanning(false)
			setActionError(getApiErrorMessage(error, t("settings.remote.pairing.actionError")))
		}
	}, [isBusy, isScanning, joinPairingPayload, t])

	const handleConfirmPairing = useCallback(async () => {
		if (!activeAttempt || isBusy) {
			return
		}

		const seq = operationSeqRef.current + 1
		operationSeqRef.current = seq
		setActionError(null)
		setIsBusy(true)

		try {
			await ensureListenerRegistered()
			const updated = await rpc.remote.confirm_pairing(activeAttempt.attemptId)
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			applyAttemptUpdate(updated)
		} catch (error: unknown) {
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setActionError(getApiErrorMessage(error, t("settings.remote.pairing.actionError")))
		} finally {
			if (mountedRef.current && seq === operationSeqRef.current) {
				setIsBusy(false)
			}
		}
	}, [activeAttempt, applyAttemptUpdate, ensureListenerRegistered, isBusy, t])

	const handleRejectMismatch = useCallback(async () => {
		if (!activeAttempt || isBusy) {
			return
		}

		const seq = operationSeqRef.current + 1
		operationSeqRef.current = seq
		setActionError(null)
		setIsBusy(true)

		try {
			await ensureListenerRegistered()
			const updated = await rpc.remote.reject_pairing_mismatch(activeAttempt.attemptId)
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setTransientInvitation(null)
			applyAttemptUpdate(updated)
		} catch (error: unknown) {
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setActionError(getApiErrorMessage(error, t("settings.remote.pairing.actionError")))
		} finally {
			if (mountedRef.current && seq === operationSeqRef.current) {
				setIsBusy(false)
			}
		}
	}, [activeAttempt, applyAttemptUpdate, ensureListenerRegistered, isBusy, t])

	const handleCancelPairing = useCallback(async () => {
		if (!activeAttempt || isBusy) {
			return
		}

		const seq = operationSeqRef.current + 1
		operationSeqRef.current = seq
		resetPendingAck()
		setActionError(null)
		setIsBusy(true)

		try {
			await ensureListenerRegistered()
			const updated = await rpc.remote.cancel_pairing(activeAttempt.attemptId)
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setTransientInvitation(null)
			setPasteInput("")
			applyAttemptUpdate(updated)
		} catch (error: unknown) {
			if (!mountedRef.current || seq !== operationSeqRef.current) {
				return
			}
			setActionError(getApiErrorMessage(error, t("settings.remote.pairing.actionError")))
		} finally {
			if (mountedRef.current && seq === operationSeqRef.current) {
				setIsBusy(false)
			}
		}
	}, [activeAttempt, applyAttemptUpdate, ensureListenerRegistered, isBusy, resetPendingAck, t])

	const handleRetryPendingAck = useCallback(() => {
		if (!activeAttempt || isBusy || isScanning || isRetryingPendingAck) {
			return
		}
		setActionError(null)
		retryPendingAck(activeAttempt.attemptId, {
			onSuccess: (updated) => {
				if (!mountedRef.current) {
					return
				}
				applyAttemptUpdate(updated)
			},
			onError: (error: unknown) => {
				if (!mountedRef.current) {
					return
				}
				setActionError(getApiErrorMessage(error, t("settings.remote.pairing.retryAckError")))
			},
		})
	}, [
		activeAttempt,
		applyAttemptUpdate,
		isBusy,
		isRetryingPendingAck,
		isScanning,
		retryPendingAck,
		t,
	])

	const handleCopyInvitation = useCallback(async () => {
		if (!transientInvitation) {
			return
		}
		if (copyResetTimerRef.current !== null) {
			clearTimeout(copyResetTimerRef.current)
			copyResetTimerRef.current = null
		}
		try {
			await navigator.clipboard.writeText(transientInvitation)
			if (!mountedRef.current) {
				return
			}
			setCopiedState("copied")
		} catch {
			if (!mountedRef.current) {
				return
			}
			setCopiedState("failed")
		}
		copyResetTimerRef.current = setTimeout(() => {
			if (mountedRef.current) {
				setCopiedState("idle")
			}
		}, 2000)
	}, [transientInvitation])

	const handleDismissAttempt = useCallback(() => {
		activeAttemptRef.current = null
		resetPendingAck()
		setActiveAttempt(null)
		setTransientInvitation(null)
		setPasteInput("")
		setActionError(null)
		setScannerNotice(null)
	}, [resetPendingAck])

	useEffect(() => {
		mountedRef.current = true
		void ensureListenerRegistered().catch(() => {
			// Surfacing listener registration failures happens when an active operation starts.
		})

		return () => {
			mountedRef.current = false
			operationSeqRef.current += 1
			if (scanAbortControllerRef.current !== null) {
				scanAbortControllerRef.current.abort()
				scanAbortControllerRef.current = null
			}
			activeAttemptRef.current = null
			setTransientInvitation(null)
			setPasteInput("")
			if (copyResetTimerRef.current !== null) {
				clearTimeout(copyResetTimerRef.current)
				copyResetTimerRef.current = null
			}
			if (unlistenRef.current !== null) {
				unlistenRef.current()
				unlistenRef.current = null
			}
		}
	}, [ensureListenerRegistered])

	useEffect(() => {
		if (!isNonTerminalPhase(activeAttempt)) {
			return
		}

		const checkExpiry = () => {
			const now = Date.now()
			setNowMs(now)
			const current = activeAttemptRef.current
			if (current && isNonTerminalPhase(current) && now >= current.expiresAtUnixMs) {
				applyAttemptUpdate({
					...current,
					state: { phase: "expired" },
				})
			}
		}

		checkExpiry()
		const interval = setInterval(checkExpiry, 1000)
		return () => {
			clearInterval(interval)
		}
	}, [activeAttempt, applyAttemptUpdate])

	const qrScannerAvailable = isPairingQrScannerAvailable()
	const controlsDisabled = isBusy || isScanning || isRetryingPendingAck
	const remainingSeconds =
		activeAttempt && isNonTerminalPhase(activeAttempt)
			? Math.max(0, Math.ceil((activeAttempt.expiresAtUnixMs - nowMs) / 1000))
			: 0

	const renderActiveAttempt = () => {
		if (!activeAttempt) {
			return null
		}

		if (activeAttempt.state.phase === "awaitingJoiner") {
			return (
				<div className="flex flex-col gap-3 rounded-xl border border-primary/25 bg-primary/5 p-3.5">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
							<Loader2 className="size-3.5 animate-spin text-primary" />
							<span>{t("settings.remote.pairing.awaitingJoiner")}</span>
						</span>
						<span className="rounded-full border border-border bg-background/70 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
							{t("settings.remote.pairing.countdown", { seconds: remainingSeconds })}
						</span>
					</div>

					{transientInvitation !== null && (
						<div className="flex flex-col gap-3 sm:flex-row sm:items-start">
							<InvitationQrCode
								value={transientInvitation}
								ariaLabel={t("settings.remote.pairing.qrAriaLabel")}
							/>
							<div className="flex min-w-0 flex-1 flex-col gap-2">
								<p className="text-xs font-medium text-foreground">
									{t("settings.remote.pairing.invitationLabel")}
								</p>
								<p className="text-[11.5px] leading-relaxed text-muted-foreground">
									{t("settings.remote.pairing.invitationHelp")}
								</p>
								<code className="max-h-24 overflow-y-auto rounded-lg border border-border bg-background/80 p-2 font-mono text-[11px] break-all text-foreground select-all">
									{transientInvitation}
								</code>
								<div className="flex flex-wrap items-center gap-2 pt-1">
									<Button
										type="button"
										size="sm"
										variant="secondary"
										onClick={() => {
											void handleCopyInvitation()
										}}
										className="cursor-pointer rounded-lg text-xs"
									>
										{copiedState === "copied" ? (
											<Check className="size-3.5 shrink-0" />
										) : (
											<Copy className="size-3.5 shrink-0" />
										)}
										<span>
											{copiedState === "copied"
												? t("settings.remote.pairing.copiedInvitation")
												: copiedState === "failed"
													? t("settings.remote.pairing.copyFailedInvitation")
													: t("settings.remote.pairing.copyInvitation")}
										</span>
									</Button>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={controlsDisabled}
										onClick={() => {
											void handleCancelPairing()
										}}
										className="cursor-pointer rounded-lg text-xs"
									>
										<X className="size-3.5 shrink-0" />
										<span>{t("settings.remote.pairing.hideInvitation")}</span>
									</Button>
								</div>
							</div>
						</div>
					)}
				</div>
			)
		}

		if (activeAttempt.state.phase === "comparing") {
			const { peerId, sasCode, localConfirmed, peerConfirmed } = activeAttempt.state
			return (
				<div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3.5">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex items-center gap-2 text-xs font-semibold text-foreground">
							<KeyRound className="size-4 text-primary" />
							<span>{t("settings.remote.pairing.sasLabel")}</span>
						</div>
						<span className="rounded-full border border-border bg-background/70 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
							{t("settings.remote.pairing.countdown", { seconds: remainingSeconds })}
						</span>
					</div>

					<div className="flex flex-col gap-2 rounded-xl border border-border bg-background/80 p-3 text-center">
						<p
							data-testid="pairing-sas-code"
							className="font-mono text-2xl font-bold tracking-[0.28em] text-foreground"
						>
							{sasCode}
						</p>
						<p className="text-xs leading-relaxed text-muted-foreground">
							{t("settings.remote.pairing.sasHelp", { peerId })}
						</p>
						<p className="text-[11px] font-medium text-primary">
							{peerConfirmed
								? t("settings.remote.pairing.peerConfirmed")
								: t("settings.remote.pairing.waitingForPeerConfirm")}
						</p>
					</div>

					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							disabled={controlsDisabled || localConfirmed}
							onClick={() => {
								void handleConfirmPairing()
							}}
							className="cursor-pointer rounded-lg text-xs font-semibold"
						>
							<CheckCircle2 className="size-3.5 shrink-0" />
							<span>
								{localConfirmed
									? t("settings.remote.pairing.waitingForPeerConfirm")
									: isBusy
										? t("settings.remote.pairing.confirmingButton")
										: t("settings.remote.pairing.confirmButton")}
							</span>
						</Button>
						<Button
							type="button"
							size="sm"
							variant="destructive"
							disabled={controlsDisabled}
							onClick={() => {
								void handleRejectMismatch()
							}}
							className="cursor-pointer rounded-lg text-xs"
						>
							<ShieldAlert className="size-3.5 shrink-0" />
							<span>{t("settings.remote.pairing.mismatchButton")}</span>
						</Button>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={controlsDisabled}
							onClick={() => {
								void handleCancelPairing()
							}}
							className="cursor-pointer rounded-lg text-xs"
						>
							<span>{t("settings.remote.pairing.cancelButton")}</span>
						</Button>
					</div>
				</div>
			)
		}

		if (activeAttempt.state.phase === "pendingAck") {
			const isJoiner = activeAttempt.role === "joiner"
			const guidanceText = isJoiner
				? t("settings.remote.pairing.pendingAckJoinerNotice")
				: t("settings.remote.pairing.pendingAckInviterNotice")

			return (
				<div className="flex flex-col gap-2.5 rounded-xl border border-primary/30 bg-primary/5 p-3.5">
					<div className="flex items-center justify-between gap-2">
						<span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
							<Loader2 className="size-3.5 animate-spin text-primary" />
							<span>{t("settings.remote.pairing.waitingForFinalAck")}</span>
						</span>
						<span className="font-mono text-xs font-semibold text-foreground">
							{activeAttempt.state.sasCode}
						</span>
					</div>
					<p className="text-[11.5px] leading-relaxed text-muted-foreground">{guidanceText}</p>
					<div className="flex flex-wrap items-center gap-2">
						{isJoiner ? (
							<Button
								type="button"
								size="sm"
								disabled={controlsDisabled}
								onClick={handleRetryPendingAck}
								className="cursor-pointer rounded-lg text-xs font-semibold"
							>
								{isRetryingPendingAck ? (
									<Loader2 className="size-3.5 animate-spin" />
								) : (
									<RefreshCw className="size-3.5 shrink-0" />
								)}
								<span>
									{isRetryingPendingAck
										? t("settings.remote.pairing.retryingAckButton")
										: t("settings.remote.pairing.retryAckButton")}
								</span>
							</Button>
						) : null}
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={controlsDisabled}
							onClick={() => {
								void handleCancelPairing()
							}}
							className="cursor-pointer rounded-lg text-xs"
						>
							<span>{t("settings.remote.pairing.cancelButton")}</span>
						</Button>
					</div>
				</div>
			)
		}

		if (activeAttempt.state.phase === "paired") {
			return (
				<div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5">
					<p className="min-w-0 flex-1 text-xs font-medium wrap-anywhere text-emerald-700 dark:text-emerald-300">
						{t("settings.remote.pairing.pairedSuccess", { peerId: activeAttempt.state.peerId })}
					</p>
					<Button
						type="button"
						size="xs"
						variant="outline"
						onClick={handleDismissAttempt}
						className="cursor-pointer rounded-lg text-xs"
					>
						{t("settings.remote.pairing.dismissButton")}
					</Button>
				</div>
			)
		}

		let terminalText = t("settings.remote.pairing.cancelledNotice")
		if (activeAttempt.state.phase === "expired") {
			terminalText = t("settings.remote.pairing.expiredNotice")
		} else if (activeAttempt.state.phase === "failed") {
			terminalText = t("settings.remote.pairing.failedNotice", {
				reason: activeAttempt.state.reason,
			})
		}

		return (
			<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-foreground/4 px-3.5 py-2.5">
				<p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
					{terminalText}
				</p>
				<Button
					type="button"
					size="xs"
					variant="outline"
					onClick={handleDismissAttempt}
					className="cursor-pointer rounded-lg text-xs"
				>
					{t("settings.remote.pairing.dismissButton")}
				</Button>
			</div>
		)
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={QrCode}
					title={t("settings.remote.pairing.title")}
					description={t("settings.remote.pairing.description")}
				/>
				<Button
					type="button"
					size="sm"
					disabled={controlsDisabled}
					onClick={() => {
						void handleCreateInvitation()
					}}
					className="cursor-pointer rounded-xl px-3 text-xs font-semibold"
				>
					{isBusy ? (
						<Loader2 className="size-3.5 animate-spin" />
					) : (
						<QrCode className="size-3.5 shrink-0" />
					)}
					<span>
						{isBusy
							? t("settings.remote.pairing.creatingButton")
							: t("settings.remote.pairing.createButton")}
					</span>
				</Button>
			</SettingsSectionCard.Header>

			<SettingsSectionCard.Body className="grid min-w-0 grid-cols-1 gap-3">
				{renderActiveAttempt()}

				<form
					onSubmit={(event) => {
						void handleJoinPairing(event)
					}}
					className="flex flex-col gap-2 rounded-xl border border-border bg-foreground/3 p-3"
				>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<label
							htmlFor="remote-pairing-paste-input"
							className="text-xs font-medium text-foreground"
						>
							{t("settings.remote.pairing.pasteLabel")}
						</label>
						{qrScannerAvailable && (
							<Button
								type="button"
								size="xs"
								variant="outline"
								disabled={controlsDisabled}
								onClick={() => {
									void handleScanQrCode()
								}}
								className="cursor-pointer rounded-lg text-xs"
							>
								{isScanning ? (
									<Loader2 className="size-3.5 animate-spin" />
								) : (
									<ScanQrCode className="size-3.5 shrink-0" />
								)}
								<span>
									{isScanning
										? t("settings.remote.pairing.scanningQrButton")
										: t("settings.remote.pairing.scanQrButton")}
								</span>
							</Button>
						)}
					</div>
					<div className="flex flex-col gap-2 sm:flex-row">
						<Input
							id="remote-pairing-paste-input"
							type="text"
							value={pasteInput}
							disabled={controlsDisabled}
							onChange={(event) => {
								setPasteInput(event.target.value)
							}}
							placeholder={t("settings.remote.pairing.pastePlaceholder")}
							autoComplete="off"
							spellCheck={false}
							className="min-w-0 flex-1 font-mono text-xs"
						/>
						<Button
							type="submit"
							size="sm"
							variant="secondary"
							disabled={controlsDisabled || pasteInput.trim().length === 0}
							className="cursor-pointer rounded-xl px-3 text-xs font-semibold"
						>
							<Link2 className="size-3.5 shrink-0" />
							<span>
								{isBusy
									? t("settings.remote.pairing.joiningButton")
									: t("settings.remote.pairing.joinButton")}
							</span>
						</Button>
					</div>
				</form>

				{scannerNotice !== null && (
					<p role="status" className="text-xs text-muted-foreground">
						{scannerNotice}
					</p>
				)}

				{actionError !== null && (
					<p role="alert" className="text-xs wrap-anywhere text-destructive">
						{actionError}
					</p>
				)}
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default RemotePairingCard
