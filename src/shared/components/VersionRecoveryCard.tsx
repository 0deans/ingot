import {
	AlertTriangle,
	ArchiveRestore,
	ChevronDown,
	Ellipsis,
	RefreshCw,
	RotateCcw,
	Trash2,
} from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { VersionTransactionStatus } from "@/bindings"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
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
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"

export type RecoveryAction = "recover" | "undo" | "discard"

interface VersionRecoveryCardProps {
	target: "server" | "instance"
	transaction: VersionTransactionStatus
	stopped: boolean
	pending: boolean
	onAction: (action: RecoveryAction) => Promise<void>
}

const VersionRecoveryCard = ({
	target,
	transaction,
	stopped,
	pending,
	onAction,
}: VersionRecoveryCardProps) => {
	const { t } = useTranslation()
	const [confirmation, setConfirmation] = useState<RecoveryAction | null>(null)
	const [failure, setFailure] = useState<string | null>(null)
	const { backup, isIncomplete, canRecover, error } = transaction
	if (!isIncomplete && !backup) {
		return null
	}
	const backupLabels = {
		fromLoader: backup?.fromLoader ? formatLoaderLabel(backup.fromLoader, t) : "",
		fromVer: backup?.fromGameVersion ?? "",
		toLoader: backup?.toLoader ? formatLoaderLabel(backup.toLoader, t) : "",
		toVer: backup?.toGameVersion ?? "",
	}
	const backupText = t("instanceVersion.backupAvailable", backupLabels)
	const heading = isIncomplete ? t("instanceVersion.incompleteMigration") : backupText
	const Icon = isIncomplete ? AlertTriangle : ArchiveRestore
	const ActionIcon = isIncomplete ? RefreshCw : RotateCcw
	const primary = isIncomplete ? "recover" : "undo"
	const showActions = !isIncomplete || canRecover
	const disabled = !stopped || pending
	const labels = {
		recover: t("instanceVersion.recoverButton"),
		undo: t("instanceVersion.undoButton"),
		discard: t("instanceVersion.discardButton"),
	}
	const errors = {
		recover: t("instanceVersion.recoverError"),
		undo: t("instanceVersion.undoError"),
		discard: t("instanceVersion.discardError"),
	}
	const selectAction = (action: RecoveryAction | null) => {
		setFailure(null)
		setConfirmation(action)
	}
	const confirm = async () => {
		if (!confirmation || disabled || !showActions) return
		if (isIncomplete !== (confirmation === "recover")) return
		setFailure(null)
		try {
			await onAction(confirmation)
			setConfirmation(null)
		} catch (cause) {
			setFailure(getApiErrorMessage(cause, errors[confirmation]))
		}
	}
	const confirmationText = () => {
		if (!confirmation) return ""
		if (target === "server" || confirmation === "discard") {
			return t(`servers.versions.confirmation.${confirmation}`)
		}
		return backup ? backupText : heading
	}
	return (
		<section
			className={cn(
				"flex min-w-0 flex-col gap-3 rounded-2xl border p-3 text-xs @lg:flex-row @lg:items-center @lg:justify-between",
				isIncomplete ? "border-amber-500/30 bg-amber-500/10" : "border-border bg-card",
			)}
		>
			<div className="flex min-w-0 items-start gap-2">
				<Icon
					aria-hidden="true"
					className={cn(
						"size-4 shrink-0",
						isIncomplete ? "text-amber-600 dark:text-amber-300" : "text-primary",
					)}
				/>
				<div className="min-w-0 space-y-1">
					<p className="font-semibold wrap-anywhere">{heading}</p>
					{isIncomplete && backup && (
						<p className="text-[11px] wrap-anywhere text-muted-foreground tabular-nums">
							{backupLabels.fromLoader} {backupLabels.fromVer} → {backupLabels.toLoader}{" "}
							{backupLabels.toVer}
						</p>
					)}
					{error && (
						<details className="group/details min-w-0">
							<summary className="flex min-h-6 cursor-pointer list-none items-center gap-1.5 text-muted-foreground hover:text-foreground">
								<ChevronDown
									aria-hidden="true"
									className="size-3.5 shrink-0 -rotate-90 group-open/details:rotate-0 motion-safe:transition-transform"
								/>
								{t("errors.fallback.technicalDetails")}
							</summary>
							<p className="mt-1 rounded-lg bg-background/60 p-2 wrap-anywhere select-text">
								{error}
							</p>
						</details>
					)}
				</div>
			</div>
			{showActions && (
				<div className="flex min-w-0 items-center gap-2 @lg:max-w-1/2 @lg:shrink-0">
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={disabled}
						onClick={() => {
							selectAction(primary)
						}}
						title={labels[primary]}
						className="h-8 min-w-0 flex-1 rounded-lg text-xs disabled:opacity-70"
					>
						<ActionIcon aria-hidden="true" className="size-3.5" />
						<span className="truncate">{labels[primary]}</span>
					</Button>
					{!isIncomplete && (
						<DropdownMenu>
							<DropdownMenuTrigger
								disabled={disabled}
								render={
									<Button
										type="button"
										size="icon"
										variant="outline"
										aria-label={t("common.more")}
										className="size-8 shrink-0 rounded-lg"
									/>
								}
							>
								<Ellipsis aria-hidden="true" />
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="w-max max-w-[min(18rem,90vw)]">
								<DropdownMenuItem
									variant="destructive"
									disabled={disabled}
									onClick={() => {
										selectAction("discard")
									}}
								>
									<Trash2 />
									{labels.discard}
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					)}
				</div>
			)}
			<Dialog
				open={confirmation !== null}
				onOpenChange={(open) => {
					if (!open && !pending) {
						selectAction(null)
					}
				}}
			>
				<DialogContent showCloseButton={!pending}>
					<DialogHeader>
						<DialogTitle>{confirmation && labels[confirmation]}</DialogTitle>
						<DialogDescription>{confirmationText()}</DialogDescription>
					</DialogHeader>
					{failure && (
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{failure}
						</p>
					)}
					<DialogFooter>
						<Button
							variant="outline"
							disabled={pending}
							onClick={() => {
								selectAction(null)
							}}
						>
							{t("common.cancel")}
						</Button>
						<Button
							variant={confirmation === "discard" ? "destructive" : "default"}
							disabled={disabled}
							onClick={confirm}
						>
							{t("common.confirm")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</section>
	)
}
export default VersionRecoveryCard
