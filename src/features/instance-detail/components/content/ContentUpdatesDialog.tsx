import { ArrowUpCircle, Check, Download, Loader2, RefreshCw } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useApplyContentUpdates } from "@/features/instance-detail/api/instanceContentApi"
import { toggleStringInSet } from "@/features/instance-detail/components/content/contentModel"
import { useInstanceContentContext } from "@/features/instance-detail/components/content/InstanceContentContext"
import { useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedWidth from "@/shared/components/motion/AnimatedWidth"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatReleaseChannel } from "@/shared/i18n/domainLabels"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import { toast } from "@/shared/ui/sonner"

const getChannelBadgeClassName = (channel: string): string => {
	const normalized = channel.toLowerCase()
	if (normalized === "beta") {
		return "border-amber-500/30 bg-amber-500/12 text-amber-600 dark:text-amber-400"
	}
	if (normalized === "alpha") {
		return "border-rose-500/30 bg-rose-500/12 text-rose-600 dark:text-rose-400"
	}
	return "border-border/70 bg-foreground/5 text-muted-foreground"
}

const SWAP_TRANSITION: Transition = { duration: 0.16, ease: SMOOTH_EASE }

const ContentUpdatesDialog = () => {
	const { t } = useTranslation()
	const { scope, list, updates } = useInstanceContentContext()
	const isRunning = useIsInstanceRunning(scope.instanceId)
	const applyUpdatesMutation = useApplyContentUpdates()

	const [prevCandidates, setPrevCandidates] = useState(updates.candidates)
	const [deselectedFiles, setDeselectedFiles] = useState<Set<string>>(() => {
		return new Set()
	})

	const candidates = updates.candidates
	if (prevCandidates !== candidates) {
		setPrevCandidates(candidates)
		if (deselectedFiles.size > 0) {
			setDeselectedFiles(new Set())
		}
	}

	const open = updates.isDialogOpen && candidates.length > 0
	const isChecking = updates.isChecking
	const isPlaceholderData = list.isPlaceholderData
	const isApplying = applyUpdatesMutation.isPending
	const isRunningOrStale = isRunning || isPlaceholderData

	const selectedCandidates = candidates.filter((candidate) => {
		return !deselectedFiles.has(candidate.fileName)
	})
	const selectedCount = selectedCandidates.length
	const allSelected = candidates.length > 0 && selectedCount === candidates.length

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen && isApplying) {
			return
		}
		updates.setDialogOpen(nextOpen)
	}

	const handleToggleFile = (fileName: string) => {
		setDeselectedFiles((prev) => {
			return toggleStringInSet(prev, fileName)
		})
	}

	const handleSelectAll = () => {
		setDeselectedFiles(new Set())
	}

	const handleClearSelection = () => {
		const allCandidateFiles = candidates.map((candidate) => {
			return candidate.fileName
		})
		setDeselectedFiles(new Set(allCandidateFiles))
	}

	const handleApply = async () => {
		if (isPlaceholderData || selectedCandidates.length === 0) {
			return
		}
		try {
			await applyUpdatesMutation.mutateAsync({
				instanceId: scope.instanceId,
				category: scope.category,
				selections: selectedCandidates,
			})
			updates.clearUpdates()
			toast.success(t("instanceDetail.content.updatesApplied"))
		} catch (err: unknown) {
			toast.error(t("instanceDetail.content.applyUpdatesError"), {
				description: getApiErrorMessage(err, t("instanceDetail.content.applyUpdatesError")),
			})
		}
	}

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent
				showCloseButton={!isApplying}
				className="ingot-glass-elevated flex flex-col gap-4 overflow-clip rounded-2xl border border-border/80 bg-transparent p-5 text-foreground shadow-2xl sm:max-w-xl"
			>
				<DialogHeader className="flex shrink-0 flex-row items-start gap-3.5 pr-6 text-left">
					<div className="flex size-11 shrink-0 items-center justify-center rounded-2xl border border-primary/25 bg-primary/12 text-primary">
						<ArrowUpCircle className="size-5" />
					</div>
					<div className="min-w-0 flex-1 space-y-1">
						<DialogTitle className="text-base font-semibold tracking-tight text-foreground">
							{t("instanceDetail.content.updatesAvailable")}
						</DialogTitle>
						<DialogDescription className="text-xs leading-relaxed text-muted-foreground">
							{t("instanceDetail.content.updatesDescription", { count: candidates.length })}
						</DialogDescription>
					</div>
				</DialogHeader>

				<div className="flex shrink-0 items-center justify-between gap-2 border-y border-border/70 py-2 text-xs">
					<div className="flex items-center gap-2">
						<span className="font-medium text-muted-foreground tabular-nums">
							{t("instanceDetail.content.selectedCount", {
								count: selectedCount,
							})}
						</span>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={isApplying || candidates.length === 0}
							onClick={allSelected ? handleClearSelection : handleSelectAll}
							className="h-6 rounded-lg px-2 text-xs text-primary hover:bg-primary/10 hover:text-primary"
						>
							{allSelected ? t("common.clear") : t("common.selectAll")}
						</Button>
					</div>

					<Button
						type="button"
						variant="ghost"
						size="xs"
						aria-label={t("instanceDetail.content.checkUpdates")}
						disabled={isChecking || isApplying}
						onClick={updates.recheck}
						className="h-7 gap-1.5 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
					>
						<RefreshCw className={cn("size-3.5", isChecking && "animate-spin")} />
						<span>{t("common.refresh")}</span>
					</Button>
				</div>

				<div className="custom-scrollbar relative -mx-1 -my-2 flex min-h-0 flex-1 scroll-fade-y flex-col gap-1.5 overflow-x-hidden overflow-y-auto px-1 py-4 pr-2">
					{candidates.map((candidate) => {
						const checked = !deselectedFiles.has(candidate.fileName)
						const currentVersionLabel = candidate.currentVersion ?? t("common.unknown")
						const showChannelBadge = candidate.channel.toLowerCase() !== "release"
						return (
							<button
								key={candidate.fileName}
								type="button"
								role="checkbox"
								aria-checked={checked}
								disabled={isApplying}
								onClick={() => {
									handleToggleFile(candidate.fileName)
								}}
								className={cn(
									"group flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-2.5 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none",
									checked
										? "border-primary/20 bg-primary/5 hover:border-primary/30 hover:bg-primary/8"
										: "border-border/50 bg-background/35 opacity-70 hover:border-border/80 hover:bg-background/60 hover:opacity-100",
									isApplying && "cursor-not-allowed opacity-70",
								)}
							>
								<span
									aria-hidden="true"
									className={cn(
										"mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors",
										checked
											? "border-primary bg-primary text-primary-foreground"
											: "border-border/80 bg-background/60 text-transparent group-hover:border-primary/50",
									)}
								>
									<Check className="size-3 stroke-3" />
								</span>
								<div className="flex min-w-0 flex-1 flex-col gap-1.5">
									<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
										<span className="text-[13px] leading-snug font-semibold wrap-break-word text-foreground">
											{candidate.title}
										</span>
										{showChannelBadge ? (
											<span
												className={cn(
													"inline-flex items-center rounded-[5px] border px-1.5 py-0.5 text-[10px] font-medium uppercase",
													getChannelBadgeClassName(candidate.channel),
												)}
											>
												{formatReleaseChannel(candidate.channel, t)}
											</span>
										) : null}
									</div>
									<div className="grid grid-cols-1 gap-y-1.5 text-[11px] leading-snug sm:grid-cols-[max-content_minmax(0,1fr)] sm:items-baseline sm:gap-x-3 sm:gap-y-1">
										<div className="flex min-w-0 flex-col gap-0.5 sm:contents">
											<span className="text-[10px] font-medium tracking-wide text-muted-foreground/75 uppercase sm:text-[11px] sm:tracking-normal sm:normal-case">
												{t("instanceDetail.content.updateCurrentLabel")}
											</span>
											<span className="font-mono wrap-anywhere text-muted-foreground">
												{currentVersionLabel}
											</span>
										</div>
										<div className="flex min-w-0 flex-col gap-0.5 sm:contents">
											<span className="text-[10px] font-medium tracking-wide text-primary/85 uppercase sm:text-[11px] sm:tracking-normal sm:normal-case">
												{t("instanceDetail.content.updateLatestLabel")}
											</span>
											<span className="font-mono font-medium wrap-anywhere text-primary">
												{candidate.latestVersion}
											</span>
										</div>
									</div>
								</div>
							</button>
						)
					})}
				</div>

				<div className="flex shrink-0 flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
					<Button
						type="button"
						variant="outline"
						disabled={isApplying}
						onClick={() => {
							updates.setDialogOpen(false)
						}}
						className="h-9 rounded-xl px-4 text-xs font-medium"
					>
						{t("common.close")}
					</Button>
					<Button
						type="button"
						disabled={selectedCount === 0 || isApplying || isRunningOrStale}
						aria-busy={isApplying}
						onClick={() => {
							void handleApply()
						}}
						className="h-9 justify-center overflow-hidden rounded-xl px-4 text-xs font-semibold"
					>
						<AnimatedWidth>
							<AnimatePresence mode="wait" initial={false}>
								{isApplying ? (
									<motion.span
										key="applying"
										initial={{ opacity: 0, y: 6 }}
										animate={{ opacity: 1, y: 0 }}
										exit={{ opacity: 0, y: -6 }}
										transition={SWAP_TRANSITION}
										className="inline-flex items-center gap-1.5"
									>
										<Loader2 className="size-3.5 animate-spin" />
										<span>{t("instanceDetail.content.applyingUpdates")}</span>
									</motion.span>
								) : (
									<motion.span
										key="apply"
										initial={{ opacity: 0, y: 6 }}
										animate={{ opacity: 1, y: 0 }}
										exit={{ opacity: 0, y: -6 }}
										transition={SWAP_TRANSITION}
										className="inline-flex items-center gap-1.5"
									>
										<Download className="size-3.5" />
										<span>{t("instanceDetail.content.applyUpdates")}</span>
										{selectedCount > 0 ? (
											<span className="rounded-full bg-primary-foreground/20 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
												{selectedCount}
											</span>
										) : null}
									</motion.span>
								)}
							</AnimatePresence>
						</AnimatedWidth>
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	)
}

export default ContentUpdatesDialog
