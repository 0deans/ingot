import {
	Check,
	CheckCircle2,
	Clock,
	Copy,
	KeyRound,
	Loader2,
	RefreshCw,
	ShieldAlert,
	ShieldCheck,
	X,
	XCircle,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import type { RemotePairingAttempt } from "@/bindings"
import InvitationQrCode from "@/features/settings/components/InvitationQrCode"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

const INVITATION_TTL_SECONDS = 120

interface PairingActivePanelProps {
	attempt: RemotePairingAttempt
	transientInvitation: string | null
	remainingSeconds: number
	copiedState: "idle" | "copied" | "failed"
	controlsDisabled: boolean
	isBusy: boolean
	isRetryingPendingAck: boolean
	onCopyInvitation: () => void
	onCancelPairing: () => void
	onConfirmPairing: () => void
	onRejectMismatch: () => void
	onRetryPendingAck: () => void
	onDismissAttempt: () => void
}

const PairingActivePanel = ({
	attempt,
	transientInvitation,
	remainingSeconds,
	copiedState,
	controlsDisabled,
	isBusy,
	isRetryingPendingAck,
	onCopyInvitation,
	onCancelPairing,
	onConfirmPairing,
	onRejectMismatch,
	onRetryPendingAck,
	onDismissAttempt,
}: PairingActivePanelProps) => {
	const { t } = useTranslation()
	const isExpiringSoon = remainingSeconds <= 30
	const progressPercent = Math.min(
		100,
		Math.max(0, Math.round((remainingSeconds / INVITATION_TTL_SECONDS) * 100)),
	)

	if (attempt.state.phase === "awaitingJoiner") {
		let copyLabel = t("settings.remote.pairing.copyInvitation")
		if (copiedState === "copied") {
			copyLabel = t("settings.remote.pairing.copiedInvitation")
		} else if (copiedState === "failed") {
			copyLabel = t("settings.remote.pairing.copyFailedInvitation")
		}

		return (
			<div className="overflow-hidden rounded-2xl border border-primary/25 bg-linear-to-b from-primary/7 to-card/70">
				<div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3.5 pb-2.5">
					<span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
						<span className="relative flex size-2.5 shrink-0 items-center justify-center">
							<span className="absolute inline-flex size-full animate-ping rounded-full bg-primary/50" />
							<span className="relative inline-flex size-2 rounded-full bg-primary" />
						</span>
						<span>{t("settings.remote.pairing.awaitingJoiner")}</span>
					</span>
					<span
						className={cn(
							"inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums",
							isExpiringSoon
								? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
								: "border-border bg-background/70 text-muted-foreground",
						)}
					>
						<Clock className="size-3 shrink-0" />
						<span>{t("settings.remote.pairing.countdown", { seconds: remainingSeconds })}</span>
					</span>
				</div>

				<div className="h-0.5 w-full bg-border/50">
					<div
						className={cn(
							"h-full transition-[width] duration-1000 ease-linear",
							isExpiringSoon ? "bg-amber-500" : "bg-primary",
						)}
						style={{ width: `${progressPercent}%` }}
					/>
				</div>

				{transientInvitation !== null && (
					<div className="grid grid-cols-1 items-center gap-5 p-4 sm:grid-cols-[auto_minmax(0,1fr)]">
						<div className="flex justify-center sm:justify-start">
							<InvitationQrCode
								value={transientInvitation}
								ariaLabel={t("settings.remote.pairing.qrAriaLabel")}
							/>
						</div>

						<div className="flex min-w-0 flex-col gap-3.5">
							<div className="flex flex-col gap-1">
								<p className="text-sm font-semibold text-foreground">
									{t("settings.remote.pairing.invitationLabel")}
								</p>
								<p className="text-xs leading-relaxed text-muted-foreground">
									{t("settings.remote.pairing.invitationHelp")}
								</p>
							</div>

							<div className="flex min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-background/75 px-3 py-2">
								<code
									title={transientInvitation}
									className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground/85 select-all"
								>
									{transientInvitation}
								</code>
								<Button
									type="button"
									size="icon-xs"
									variant="ghost"
									aria-label={copyLabel}
									onClick={onCopyInvitation}
									className="shrink-0 cursor-pointer rounded-md text-muted-foreground hover:text-foreground"
								>
									{copiedState === "copied" ? (
										<Check className="size-3.5 text-emerald-500" />
									) : (
										<Copy className="size-3.5" />
									)}
								</Button>
							</div>

							<div className="flex flex-wrap items-center gap-2">
								<Button
									type="button"
									size="sm"
									variant="secondary"
									onClick={onCopyInvitation}
									className="cursor-pointer rounded-xl px-3.5 text-xs font-medium"
								>
									{copiedState === "copied" ? (
										<Check className="size-3.5 shrink-0 text-emerald-500" />
									) : (
										<Copy className="size-3.5 shrink-0" />
									)}
									<span>{copyLabel}</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={controlsDisabled}
									onClick={onCancelPairing}
									className="cursor-pointer rounded-xl px-3 text-xs text-muted-foreground hover:text-foreground"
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

	if (attempt.state.phase === "comparing") {
		const { peerId, sasCode, localConfirmed, peerConfirmed } = attempt.state
		const sasHelpSegments = t("settings.remote.pairing.sasHelp", { peerId: "\u0000" }).split(
			"\u0000",
		)
		let confirmLabel = t("settings.remote.pairing.confirmButton")
		if (localConfirmed) {
			confirmLabel = t("settings.remote.pairing.waitingForPeerConfirm")
		} else if (isBusy) {
			confirmLabel = t("settings.remote.pairing.confirmingButton")
		}

		return (
			<div className="overflow-hidden rounded-2xl border border-primary/30 bg-linear-to-b from-primary/8 to-card/70">
				<div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3.5 pb-2.5">
					<div className="flex items-center gap-2 text-xs font-semibold text-foreground">
						<KeyRound className="size-4 text-primary" />
						<span>{t("settings.remote.pairing.sasLabel")}</span>
					</div>
					<span
						className={cn(
							"inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums",
							isExpiringSoon
								? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
								: "border-border bg-background/70 text-muted-foreground",
						)}
					>
						<Clock className="size-3 shrink-0" />
						<span>{t("settings.remote.pairing.countdown", { seconds: remainingSeconds })}</span>
					</span>
				</div>

				<div className="h-0.5 w-full bg-border/50">
					<div
						className={cn(
							"h-full transition-[width] duration-1000 ease-linear",
							isExpiringSoon ? "bg-amber-500" : "bg-primary",
						)}
						style={{ width: `${progressPercent}%` }}
					/>
				</div>

				<div className="flex flex-col items-center gap-4 p-4 text-center">
					<div className="flex w-full max-w-md flex-col items-center gap-2 rounded-2xl border border-border bg-background/80 px-5 py-4 shadow-xs">
						<p
							data-testid="pairing-sas-code"
							className="pl-[0.32em] font-mono text-3xl font-bold tracking-[0.32em] text-foreground tabular-nums"
						>
							{sasCode}
						</p>
						<p className="max-w-full text-xs leading-relaxed text-muted-foreground">
							{sasHelpSegments.map((segment, index) => {
								if (index === sasHelpSegments.length - 1) {
									return segment
								}
								return (
									<span key={index}>
										{segment}
										<code
											title={peerId}
											className="inline-block max-w-full truncate rounded bg-foreground/6 px-1 py-0.5 align-bottom font-mono text-[11px] text-foreground"
										>
											{peerId}
										</code>
									</span>
								)
							})}
						</p>
						<span
							className={cn(
								"mt-1 inline-flex max-w-full items-center gap-1.5 rounded-xl border px-2.5 py-1 text-left text-[11px] leading-snug font-medium",
								peerConfirmed
									? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
									: "border-primary/25 bg-primary/10 text-primary",
							)}
						>
							{peerConfirmed ? (
								<ShieldCheck className="size-3 shrink-0" />
							) : (
								<Loader2 className="size-3 shrink-0 animate-spin" />
							)}
							<span>
								{peerConfirmed
									? t("settings.remote.pairing.peerConfirmed")
									: t("settings.remote.pairing.waitingForPeerConfirm")}
							</span>
						</span>
					</div>

					<div className="flex flex-wrap items-center justify-center gap-2">
						<Button
							type="button"
							size="sm"
							disabled={controlsDisabled || localConfirmed}
							onClick={onConfirmPairing}
							className="h-auto min-h-8 max-w-full cursor-pointer rounded-xl px-4 py-1.5 text-center text-xs font-semibold whitespace-normal"
						>
							<CheckCircle2 className="size-3.5 shrink-0" />
							<span>{confirmLabel}</span>
						</Button>
						<Button
							type="button"
							size="sm"
							variant="destructive"
							disabled={controlsDisabled}
							onClick={onRejectMismatch}
							className="h-auto min-h-8 max-w-full cursor-pointer rounded-xl px-3.5 py-1.5 text-center text-xs whitespace-normal"
						>
							<ShieldAlert className="size-3.5 shrink-0" />
							<span>{t("settings.remote.pairing.mismatchButton")}</span>
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							disabled={controlsDisabled}
							onClick={onCancelPairing}
							className="cursor-pointer rounded-xl px-3 text-xs text-muted-foreground hover:text-foreground"
						>
							<span>{t("settings.remote.pairing.cancelButton")}</span>
						</Button>
					</div>
				</div>
			</div>
		)
	}

	if (attempt.state.phase === "pendingAck") {
		const isJoiner = attempt.role === "joiner"
		const guidanceText = isJoiner
			? t("settings.remote.pairing.pendingAckJoinerNotice")
			: t("settings.remote.pairing.pendingAckInviterNotice")

		return (
			<div className="flex flex-col gap-3 rounded-2xl border border-primary/30 bg-primary/6 p-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="inline-flex items-center gap-2 text-xs font-semibold text-foreground">
						<Loader2 className="size-3.5 animate-spin text-primary" />
						<span>{t("settings.remote.pairing.waitingForFinalAck")}</span>
					</span>
					<span className="rounded-lg border border-border bg-background/75 px-2.5 py-0.5 font-mono text-xs font-semibold text-foreground tabular-nums">
						{attempt.state.sasCode}
					</span>
				</div>
				<p className="text-xs leading-relaxed text-muted-foreground">{guidanceText}</p>
				<div className="flex flex-wrap items-center gap-2">
					{isJoiner ? (
						<Button
							type="button"
							size="sm"
							disabled={controlsDisabled}
							onClick={onRetryPendingAck}
							className="cursor-pointer rounded-xl px-3.5 text-xs font-semibold"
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
						variant="ghost"
						disabled={controlsDisabled}
						onClick={onCancelPairing}
						className="cursor-pointer rounded-xl px-3 text-xs text-muted-foreground hover:text-foreground"
					>
						<span>{t("settings.remote.pairing.cancelButton")}</span>
					</Button>
				</div>
			</div>
		)
	}

	if (attempt.state.phase === "paired") {
		return (
			<div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3">
				<div className="flex min-w-0 flex-1 items-center gap-2.5">
					<CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
					<p className="min-w-0 flex-1 text-xs font-medium wrap-break-word text-emerald-700 dark:text-emerald-300">
						{t("settings.remote.pairing.pairedSuccess", { peerId: attempt.state.peerId })}
					</p>
				</div>
				<Button
					type="button"
					size="xs"
					variant="outline"
					onClick={onDismissAttempt}
					className="cursor-pointer rounded-lg text-xs"
				>
					{t("settings.remote.pairing.dismissButton")}
				</Button>
			</div>
		)
	}

	let terminalText = t("settings.remote.pairing.cancelledNotice")
	if (attempt.state.phase === "expired") {
		terminalText = t("settings.remote.pairing.expiredNotice")
	} else if (attempt.state.phase === "failed") {
		terminalText = t("settings.remote.pairing.failedNotice", {
			reason: attempt.state.reason,
		})
	}

	return (
		<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-foreground/4 px-4 py-3">
			<div className="flex min-w-0 flex-1 items-center gap-2.5">
				<XCircle className="size-4 shrink-0 text-muted-foreground" />
				<p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
					{terminalText}
				</p>
			</div>
			<Button
				type="button"
				size="xs"
				variant="outline"
				onClick={onDismissAttempt}
				className="cursor-pointer rounded-lg text-xs"
			>
				{t("settings.remote.pairing.dismissButton")}
			</Button>
		</div>
	)
}

export default PairingActivePanel
