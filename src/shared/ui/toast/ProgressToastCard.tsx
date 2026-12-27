import { motion } from "motion/react"
import { formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import ToastGlyph, {
	TOAST_GLASS_SURFACE_CLASS,
	TONE_STYLES,
	ToastDismissButton,
	ToastGlassBackdrop,
} from "@/shared/ui/toast/ToastGlyph"

const PROGRESS_RING_RADIUS = 8
const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RING_RADIUS

const clampProgressValue = (value: number): number => {
	if (!Number.isFinite(value)) {
		return 0
	}
	return Math.min(100, Math.max(0, value))
}

export interface ProgressToastCardProps {
	title: string
	value: number
	description?: string
	detail?: string
	indeterminate?: boolean
	onDismiss?: () => void
}

const ProgressToastCard = ({
	title,
	value,
	description,
	detail,
	indeterminate = false,
	onDismiss,
}: ProgressToastCardProps) => {
	const locale = useAppLocale()
	const clampedValue = clampProgressValue(value)
	const dashOffset = PROGRESS_RING_CIRCUMFERENCE * (1 - clampedValue / 100)
	const toneStyle = TONE_STYLES.loading

	return (
		<div role="status" className={TOAST_GLASS_SURFACE_CLASS}>
			<ToastGlassBackdrop auraClass={toneStyle.auraClass} />

			<div className="relative z-10 flex flex-col">
				<div className="flex items-start gap-3">
					<div
						className={cn(
							"relative mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[13px] border",
							toneStyle.medallionClass,
						)}
					>
						{indeterminate ? (
							<ToastGlyph tone="loading" customIcon={undefined} />
						) : (
							<svg viewBox="0 0 22 22" className="size-5 -rotate-90" aria-hidden="true">
								<circle
									cx="11"
									cy="11"
									r={PROGRESS_RING_RADIUS}
									fill="none"
									stroke="currentColor"
									strokeOpacity={0.2}
									strokeWidth={2.3}
								/>
								<motion.circle
									cx="11"
									cy="11"
									r={PROGRESS_RING_RADIUS}
									fill="none"
									stroke="currentColor"
									strokeWidth={2.3}
									strokeLinecap="round"
									strokeDasharray={PROGRESS_RING_CIRCUMFERENCE}
									animate={{ strokeDashoffset: dashOffset }}
									transition={{ type: "spring", stiffness: 260, damping: 28 }}
								/>
							</svg>
						)}
					</div>

					<div className="min-w-0 flex-1 pt-0.5">
						<div className="flex items-center justify-between gap-2">
							<p className="truncate text-[12.5px] leading-snug font-semibold tracking-tight text-popover-foreground">
								{title}
							</p>
							{!indeterminate ? (
								<span className="shrink-0 rounded-full bg-primary/14 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-primary tabular-nums">
									{formatPercent(Math.round(clampedValue) / 100, locale, {
										maximumFractionDigits: 0,
									})}
								</span>
							) : null}
						</div>

						{description ? (
							<p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
								{description}
							</p>
						) : null}
					</div>

					{onDismiss ? (
						<div
							className="flex shrink-0 items-center pt-0.5"
							onPointerDown={(event) => {
								event.stopPropagation()
							}}
						>
							<ToastDismissButton onClick={onDismiss} />
						</div>
					) : null}
				</div>

				<div className="mt-2.5 flex flex-col gap-1">
					{detail ? (
						<span className="truncate font-mono text-[10.5px] text-muted-foreground tabular-nums">
							{detail}
						</span>
					) : null}
					<div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/10 p-px">
						<motion.div
							animate={{ width: `${indeterminate ? 100 : clampedValue}%` }}
							transition={{ type: "spring", stiffness: 280, damping: 30 }}
							className={cn(
								"h-full rounded-full bg-linear-to-r from-primary via-primary to-emerald-400 shadow-[0_0_10px_var(--primary)]",
								indeterminate && "animate-pulse",
							)}
						/>
					</div>
				</div>
			</div>
		</div>
	)
}

export default ProgressToastCard
