import { InfoIcon, OctagonXIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"
import type { MouseEvent, ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { ToastT } from "sonner"
import { cn } from "@/shared/lib/utils"

export type ToastTone = "success" | "error" | "warning" | "info" | "loading" | "default"

export interface ToneStyleConfig {
	medallionClass: string
	auraClass: string
	actionClass: string
	haloClass: string
}

export const TONE_STYLES: Record<ToastTone, ToneStyleConfig> = {
	success: {
		medallionClass:
			"border-emerald-500/35 bg-linear-to-b from-emerald-400/25 to-emerald-500/12 text-emerald-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] dark:border-emerald-400/30 dark:from-emerald-400/24 dark:to-emerald-500/10 dark:text-emerald-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
		auraClass: "bg-emerald-500/28 dark:bg-emerald-400/24",
		actionClass:
			"border border-emerald-500/25 bg-emerald-500/14 text-emerald-700 hover:bg-emerald-500/22 dark:text-emerald-200 dark:hover:bg-emerald-400/25",
		haloClass: "border-emerald-400/60",
	},
	error: {
		medallionClass:
			"border-rose-500/35 bg-linear-to-b from-rose-400/25 to-rose-500/12 text-rose-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] dark:border-rose-400/30 dark:from-rose-400/24 dark:to-rose-500/10 dark:text-rose-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
		auraClass: "bg-rose-500/28 dark:bg-rose-400/24",
		actionClass:
			"border border-rose-500/25 bg-rose-500/14 text-rose-700 hover:bg-rose-500/22 dark:text-rose-200 dark:hover:bg-rose-400/25",
		haloClass: "border-rose-400/60",
	},
	warning: {
		medallionClass:
			"border-amber-500/35 bg-linear-to-b from-amber-400/25 to-amber-500/12 text-amber-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] dark:border-amber-400/30 dark:from-amber-400/24 dark:to-amber-500/10 dark:text-amber-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
		auraClass: "bg-amber-500/28 dark:bg-amber-400/24",
		actionClass:
			"border border-amber-500/25 bg-amber-500/14 text-amber-700 hover:bg-amber-500/22 dark:text-amber-200 dark:hover:bg-amber-400/25",
		haloClass: "border-amber-400/60",
	},
	info: {
		medallionClass:
			"border-sky-500/35 bg-linear-to-b from-sky-400/25 to-sky-500/12 text-sky-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] dark:border-sky-400/30 dark:from-sky-400/24 dark:to-sky-500/10 dark:text-sky-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
		auraClass: "bg-sky-500/28 dark:bg-sky-400/24",
		actionClass:
			"border border-sky-500/25 bg-sky-500/14 text-sky-700 hover:bg-sky-500/22 dark:text-sky-200 dark:hover:bg-sky-400/25",
		haloClass: "border-sky-400/60",
	},
	loading: {
		medallionClass:
			"border-primary/35 bg-linear-to-b from-primary/24 to-primary/10 text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
		auraClass: "bg-primary/26",
		actionClass: "border border-primary/25 bg-primary/14 text-primary hover:bg-primary/22",
		haloClass: "border-primary/55",
	},
	default: {
		medallionClass:
			"border-(--ingot-border-strong) bg-linear-to-b from-foreground/10 to-foreground/4 text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]",
		auraClass: "bg-primary/20",
		actionClass: "border border-border bg-foreground/8 text-foreground hover:bg-foreground/14",
		haloClass: "border-foreground/40",
	},
}

export const TOAST_GLASS_SURFACE_CLASS =
	"relative overflow-hidden rounded-[22px] border border-white/55 bg-(--ingot-surface-elevated) px-3.5 py-3 text-popover-foreground ring-1 ring-black/6 backdrop-blur-2xl backdrop-saturate-180 shadow-[0_18px_44px_-12px_rgba(15,23,42,0.26),0_4px_12px_rgba(15,23,42,0.08),inset_0_1px_0_rgba(255,255,255,0.72)] dark:border-white/14 dark:ring-black/40 dark:shadow-[0_24px_52px_-12px_rgba(0,0,0,0.68),0_4px_14px_rgba(0,0,0,0.34),inset_0_1px_0_rgba(255,255,255,0.16)]"

const LOADING_RING_RADIUS = 8
const LOADING_RING_CIRCUMFERENCE = 2 * Math.PI * LOADING_RING_RADIUS

export const resolveToastTone = (toastType: ToastT["type"]): ToastTone => {
	if (toastType === "success") {
		return "success"
	}
	if (toastType === "error") {
		return "error"
	}
	if (toastType === "warning") {
		return "warning"
	}
	if (toastType === "info") {
		return "info"
	}
	if (toastType === "loading") {
		return "loading"
	}
	return "default"
}

interface ToastGlassBackdropProps {
	auraClass: string
}

export const ToastGlassBackdrop = ({ auraClass }: ToastGlassBackdropProps) => {
	return (
		<>
			<span
				aria-hidden="true"
				className="pointer-events-none absolute inset-0 bg-linear-to-b from-white/45 via-white/4 to-black/3 dark:from-white/8 dark:via-transparent dark:to-black/22"
			/>
			<span
				aria-hidden="true"
				className={cn(
					"pointer-events-none absolute -top-9 -left-7 size-28 rounded-full opacity-55 blur-2xl",
					auraClass,
				)}
			/>
		</>
	)
}

interface ToastDismissButtonProps {
	visible?: boolean
	onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

export const ToastDismissButton = ({ visible = false, onClick }: ToastDismissButtonProps) => {
	const { t } = useTranslation()

	return (
		<button
			type="button"
			onClick={onClick}
			aria-label={t("shell.notifications.dismissToastAria")}
			className={cn(
				"flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/50 bg-foreground/8 text-muted-foreground transition-all hover:border-border hover:bg-foreground/15 hover:text-foreground focus-visible:opacity-100",
				visible ? "opacity-100" : "opacity-0 group-hover/toast:opacity-100",
			)}
		>
			<XIcon className="size-3" aria-hidden="true" />
		</button>
	)
}

interface ToastIconMedallionProps {
	toastId: string | number
	tone: ToastTone
	customIcon: ReactNode | undefined
	hasExpandedBody: boolean
}

export const ToastIconMedallion = ({
	toastId,
	tone,
	customIcon,
	hasExpandedBody,
}: ToastIconMedallionProps) => {
	const toneStyle = TONE_STYLES[tone]

	return (
		<div
			className={cn(
				"relative flex size-9 shrink-0 items-center justify-center rounded-[13px] border",
				hasExpandedBody && "mt-0.5",
				toneStyle.medallionClass,
			)}
		>
			{tone === "success" ? (
				<motion.span
					key={`halo-${String(toastId)}`}
					aria-hidden="true"
					initial={{ scale: 0.72, opacity: 0.65 }}
					animate={{ scale: 1.55, opacity: 0 }}
					transition={{ duration: 0.58, ease: [0.22, 1, 0.36, 1] }}
					className={cn(
						"pointer-events-none absolute inset-0 rounded-[13px] border",
						toneStyle.haloClass,
					)}
				/>
			) : null}

			<AnimatePresence mode="popLayout" initial={false}>
				<motion.span
					key={customIcon ? "custom" : tone}
					initial={{ opacity: 0, scale: 0.55, rotate: -10 }}
					animate={{ opacity: 1, scale: 1, rotate: 0 }}
					exit={{ opacity: 0, scale: 0.55, rotate: 10 }}
					transition={{ type: "spring", stiffness: 520, damping: 28 }}
					className="flex items-center justify-center"
				>
					<ToastGlyph tone={tone} customIcon={customIcon} />
				</motion.span>
			</AnimatePresence>
		</div>
	)
}

interface ToastGlyphProps {
	tone: ToastTone
	customIcon: ReactNode | undefined
}

const ToastGlyph = ({ tone, customIcon }: ToastGlyphProps) => {
	if (customIcon !== undefined && customIcon !== null && tone !== "loading") {
		return <span className="flex items-center justify-center">{customIcon}</span>
	}

	if (tone === "success") {
		return (
			<svg
				viewBox="0 0 20 20"
				fill="none"
				stroke="currentColor"
				strokeWidth={2.3}
				strokeLinecap="round"
				strokeLinejoin="round"
				className="size-4"
				aria-hidden="true"
			>
				<motion.path
					d="M5.2 10.4L8.5 13.6L14.8 6.8"
					initial={{ pathLength: 0, opacity: 0.4 }}
					animate={{ pathLength: 1, opacity: 1 }}
					transition={{ duration: 0.34, delay: 0.06, ease: [0.22, 1, 0.36, 1] }}
				/>
			</svg>
		)
	}

	if (tone === "error") {
		return <OctagonXIcon className="size-4" strokeWidth={2.1} aria-hidden="true" />
	}

	if (tone === "warning") {
		return <TriangleAlertIcon className="size-4" strokeWidth={2.1} aria-hidden="true" />
	}

	if (tone === "info") {
		return <InfoIcon className="size-4" strokeWidth={2.1} aria-hidden="true" />
	}

	if (tone === "loading") {
		return (
			<svg viewBox="0 0 22 22" className="size-4.5 animate-spin" aria-hidden="true">
				<circle
					cx="11"
					cy="11"
					r={LOADING_RING_RADIUS}
					fill="none"
					stroke="currentColor"
					strokeOpacity={0.2}
					strokeWidth={2.2}
				/>
				<circle
					cx="11"
					cy="11"
					r={LOADING_RING_RADIUS}
					fill="none"
					stroke="currentColor"
					strokeWidth={2.2}
					strokeLinecap="round"
					strokeDasharray={`${LOADING_RING_CIRCUMFERENCE * 0.32} ${LOADING_RING_CIRCUMFERENCE}`}
				/>
			</svg>
		)
	}

	return (
		<img
			src="/ingot.svg"
			alt=""
			draggable={false}
			className="size-4.5 object-contain"
			aria-hidden="true"
		/>
	)
}

export default ToastGlyph
