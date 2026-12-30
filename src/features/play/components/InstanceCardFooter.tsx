import { AnimatePresence, motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import type { LaunchProgressEvent } from "@/bindings"
import { formatPlaytimeSeconds, formatRelativeTimestamp } from "@/features/play/instanceModel"
import { formatProcessPhase } from "@/shared/i18n/domainLabels"
import { formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"

interface InstanceCardFooterProps {
	progress: LaunchProgressEvent | null
	totalPlayTimeSeconds: number
	lastPlayed: number | null
}

const FOOTER_SWAP_TRANSITION: Transition = { duration: 0.15, ease: "easeOut" }
const PROGRESS_TRANSITION: Transition = { duration: 0.2, ease: "easeOut" }

const InstanceCardFooter = ({
	progress,
	totalPlayTimeSeconds,
	lastPlayed,
}: InstanceCardFooterProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const progressPct =
		progress?.percentage !== null && progress?.percentage !== undefined
			? Math.min(100, Math.max(0, Math.round(progress.percentage)))
			: null
	const progressLabel = progress ? progress.detail || formatProcessPhase(progress.phase, t) : ""
	const playtimeLabel = t("play.card.played", {
		playtime: formatPlaytimeSeconds(totalPlayTimeSeconds, t, locale),
	})
	const lastPlayedLabel = formatRelativeTimestamp(lastPlayed, t("play.card.neverPlayed"), t, locale)

	return (
		<AnimatePresence mode="popLayout" initial={false}>
			{progress ? (
				<motion.div
					key="progress"
					initial={{ opacity: 0, y: 2 }}
					animate={{ opacity: 1, y: 0 }}
					exit={{ opacity: 0, y: -2 }}
					transition={FOOTER_SWAP_TRANSITION}
					className="w-full space-y-1.5"
				>
					<div className="flex items-center justify-between gap-2 font-mono text-[10px] leading-none text-muted-foreground">
						<span title={progressLabel} className="truncate">
							{progressLabel}
						</span>
						{progressPct !== null ? (
							<span className="shrink-0">
								{formatPercent(progressPct / 100, locale, { maximumFractionDigits: 0 })}
							</span>
						) : null}
					</div>
					<div className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
						<motion.div
							initial={false}
							animate={{ width: `${progressPct ?? 30}%` }}
							transition={PROGRESS_TRANSITION}
							className="h-full rounded-full bg-primary"
						/>
					</div>
				</motion.div>
			) : (
				<motion.div
					key="meta"
					initial={{ opacity: 0, y: 2 }}
					animate={{ opacity: 1, y: 0 }}
					exit={{ opacity: 0, y: -2 }}
					transition={FOOTER_SWAP_TRANSITION}
					className="flex w-full min-w-0 items-center justify-between gap-2 font-mono text-[10px] leading-none text-muted-foreground"
				>
					<span title={playtimeLabel} className="min-w-0 truncate">
						{playtimeLabel}
					</span>
					<span title={lastPlayedLabel} className="max-w-[50%] min-w-0 truncate text-right">
						{lastPlayedLabel}
					</span>
				</motion.div>
			)}
		</AnimatePresence>
	)
}

export default InstanceCardFooter
