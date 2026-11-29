import { motion, type Transition } from "motion/react"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"

const PILL_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

export interface SegmentedOption<T extends string> {
	value: T
	label: string
	count?: number
	dotColor?: string
	dotClass?: string
}

interface SegmentedControlProps<T extends string> {
	layoutId: string
	options: SegmentedOption<T>[]
	value: T
	onChange: (value: T) => void
	onOptionHover?: (value: T) => void
	size?: "sm" | "md"
	tone?: "neutral" | "emerald"
	fullWidth?: boolean
	className?: string
}

const SegmentedControl = <T extends string>({
	layoutId,
	options,
	value,
	onChange,
	onOptionHover,
	size = "sm",
	tone = "neutral",
	fullWidth = false,
	className,
}: SegmentedControlProps<T>) => {
	const activePillClass =
		tone === "emerald" ? "border-primary/35 bg-primary/15" : "border-foreground/15 bg-foreground/10"
	const activeTextClass = tone === "emerald" ? "text-primary" : "text-foreground"

	return (
		<motion.div
			layoutScroll
			className={cn(
				"no-scrollbar max-w-full scroll-fade-x items-center gap-0.5 overflow-x-auto rounded-xl border border-border bg-card/85 p-1",
				fullWidth ? "flex w-full" : "inline-flex w-fit",
				className,
			)}
			role="tablist"
		>
			{options.map((opt) => {
				const isActive = opt.value === value
				const sizeClass = size === "sm" ? "h-8 px-2.5 text-xs md:h-7" : "h-9 px-3 text-xs md:h-8"
				const textClass = isActive ? activeTextClass : "text-muted-foreground hover:text-foreground"

				return (
					<button
						key={opt.value}
						type="button"
						role="tab"
						aria-selected={isActive}
						onClick={() => {
							onChange(opt.value)
						}}
						onMouseEnter={() => {
							onOptionHover?.(opt.value)
						}}
						onFocus={() => {
							onOptionHover?.(opt.value)
						}}
						className={cn(
							"relative flex cursor-pointer items-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors select-none",
							fullWidth ? "min-w-0 flex-1 justify-center" : "shrink-0",
							sizeClass,
							textClass,
						)}
					>
						{isActive ? (
							<motion.span
								layoutId={layoutId}
								transition={PILL_TRANSITION}
								className={cn(
									"pointer-events-none absolute inset-0 rounded-lg border shadow-xs",
									activePillClass,
								)}
							/>
						) : null}
						{opt.dotClass ? (
							<span className={cn("relative z-10 h-2 w-2 shrink-0 rounded-full", opt.dotClass)} />
						) : null}
						{!opt.dotClass && opt.dotColor ? (
							<span
								className="relative z-10 h-2 w-2 shrink-0 rounded-full"
								style={{ backgroundColor: opt.dotColor }}
							/>
						) : null}
						<span className="relative z-10">{opt.label}</span>
						{opt.count !== undefined ? (
							<span
								className={cn(
									"relative z-10 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums",
									isActive
										? "bg-foreground/10 text-foreground"
										: "bg-foreground/6 text-muted-foreground",
								)}
							>
								{opt.count}
							</span>
						) : null}
					</button>
				)
			})}
		</motion.div>
	)
}

export default SegmentedControl
