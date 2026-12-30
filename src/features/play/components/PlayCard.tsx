import { AnimatePresence, motion, type Transition } from "motion/react"
import type { KeyboardEvent, ReactNode } from "react"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"

interface PlayCardRootProps {
	isSelected: boolean
	ariaLabel: string
	borderHoverClass: string
	activeRingClass: string
	className?: string
	onSelect: () => void
	onActivateSelected?: () => void
	onDoubleClick?: () => void
	onHoverOrFocus?: () => void
	children: ReactNode
}

interface PlayCardSlotProps {
	className?: string
	children: ReactNode
}

const CARD_TRANSITION: Transition = { duration: 0.24, ease: SMOOTH_EASE }
const SELECTED_RING_TRANSITION: Transition = { duration: 0.26, ease: SMOOTH_EASE }

const PlayCardRoot = ({
	isSelected,
	ariaLabel,
	borderHoverClass,
	activeRingClass,
	className,
	onSelect,
	onActivateSelected,
	onDoubleClick,
	onHoverOrFocus,
	children,
}: PlayCardRootProps) => {
	const cardSurfaceClass = isSelected
		? "border-border bg-card"
		: cn("border-border bg-card/60 hover:bg-card", borderHoverClass)

	const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.target !== e.currentTarget) {
			return
		}
		if (e.key === "Enter" && isSelected && onActivateSelected) {
			e.preventDefault()
			onActivateSelected()
			return
		}
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault()
			onSelect()
		}
	}

	return (
		<motion.div
			initial={{ opacity: 0, scale: 0.96 }}
			animate={{ opacity: 1, scale: isSelected ? [0.98, 1.008, 1] : 1 }}
			exit={{ opacity: 0, scale: 0.96 }}
			transition={CARD_TRANSITION}
			role="button"
			tabIndex={0}
			aria-label={ariaLabel}
			aria-pressed={isSelected}
			onMouseEnter={onHoverOrFocus}
			onFocus={onHoverOrFocus}
			onClick={onSelect}
			onDoubleClick={onDoubleClick}
			onKeyDown={handleKeyDown}
			className={cn(
				"group relative flex h-full cursor-pointer flex-col justify-between rounded-2xl border p-3 select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
				cardSurfaceClass,
				className,
			)}
		>
			<AnimatePresence initial={false}>
				{isSelected ? (
					<motion.span
						key="selected-ring"
						aria-hidden="true"
						initial={{ opacity: 0, scale: 0.96 }}
						animate={{ opacity: 1, scale: 1 }}
						exit={{ opacity: 0, scale: 0.97 }}
						transition={SELECTED_RING_TRANSITION}
						className={cn(
							"pointer-events-none absolute -inset-px rounded-2xl border shadow-md",
							activeRingClass,
						)}
					/>
				) : null}
			</AnimatePresence>

			{children}
		</motion.div>
	)
}

const PlayCardHeader = ({ className, children }: PlayCardSlotProps) => {
	return (
		<div className={cn("flex min-h-6 items-center justify-between gap-2", className)}>
			{children}
		</div>
	)
}

const PlayCardIdentity = ({ className, children }: PlayCardSlotProps) => {
	return <div className={cn("flex min-w-0 flex-1 items-center gap-2", className)}>{children}</div>
}

const PlayCardTitle = ({ className, children }: PlayCardSlotProps) => {
	return (
		<span
			title={typeof children === "string" ? children : undefined}
			className={cn("min-w-0 truncate text-xs font-bold text-foreground", className)}
		>
			{children}
		</span>
	)
}

const PlayCardActions = ({ className, children }: PlayCardSlotProps) => {
	return <div className={cn("flex h-6 shrink-0 items-center gap-1.5", className)}>{children}</div>
}

const PlayCardMeta = ({ className, children }: PlayCardSlotProps) => {
	return (
		<div className={cn("mt-2 flex min-h-5 items-center justify-between gap-1.5", className)}>
			<div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
		</div>
	)
}

const PlayCardBadge = ({ className, children }: PlayCardSlotProps) => {
	return (
		<span
			className={cn(
				"shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] leading-none",
				className,
			)}
		>
			{children}
		</span>
	)
}

const PlayCardSubtitle = ({ className, children }: PlayCardSlotProps) => {
	return (
		<span
			title={typeof children === "string" ? children : undefined}
			className={cn("min-w-0 truncate font-mono text-[10px] text-muted-foreground", className)}
		>
			{children}
		</span>
	)
}

const PlayCardFooter = ({ className, children }: PlayCardSlotProps) => {
	return (
		<div
			className={cn(
				"mt-3 flex h-7 min-w-0 items-center overflow-hidden border-t border-border pt-2.5",
				className,
			)}
		>
			{children}
		</div>
	)
}

const PlayCard = Object.assign(PlayCardRoot, {
	Header: PlayCardHeader,
	Identity: PlayCardIdentity,
	Title: PlayCardTitle,
	Actions: PlayCardActions,
	Meta: PlayCardMeta,
	Badge: PlayCardBadge,
	Subtitle: PlayCardSubtitle,
	Footer: PlayCardFooter,
})

export default PlayCard
