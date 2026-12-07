import { AnimatePresence, motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import type { LaunchProgressEvent } from "@/bindings"
import { formatPlaytimeSeconds, formatRelativeTimestamp } from "@/features/play/instanceModel"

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

	const progressPct =
		progress?.percentage !== null && progress?.percentage !== undefined
			? Math.min(100, Math.max(0, Math.round(progress.percentage)))
			: null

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
						<span className="truncate">{progress.detail || progress.phase}</span>
						{progressPct !== null ? <span className="shrink-0">{progressPct}%</span> : null}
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
					className="flex w-full items-center justify-between gap-2 font-mono text-[10px] leading-none text-muted-foreground"
				>
					<span className="truncate">
						{t("play.card.played", {
							playtime: formatPlaytimeSeconds(totalPlayTimeSeconds),
						})}
					</span>
					<span className="shrink-0 truncate">
						{formatRelativeTimestamp(lastPlayed, t("play.card.neverPlayed"))}
					</span>
				</motion.div>
			)}
		</AnimatePresence>
	)
}

export default InstanceCardFooter
