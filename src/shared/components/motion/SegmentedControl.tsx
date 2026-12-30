import type { LucideIcon } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { useActiveTabIndicator } from "@/shared/components/motion/useActiveTabIndicator"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"

const PILL_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

export interface SegmentedOption<T extends string> {
	value: T
	label: string
	compactIcon?: LucideIcon
	count?: number
	dotColor?: string
	dotClass?: string
}

interface SegmentedControlProps<T extends string> {
	layoutId?: string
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
	options,
	value,
	onChange,
	onOptionHover,
	size = "sm",
	tone = "neutral",
	fullWidth = false,
	className,
}: SegmentedControlProps<T>) => {
	const locale = useAppLocale()
	const { containerRef, registerItem, indicator } = useActiveTabIndicator(value)

	const activePillClass =
		tone === "emerald" ? "border-primary/35 bg-primary/15" : "border-foreground/15 bg-foreground/10"
	const activeTextClass = tone === "emerald" ? "text-primary" : "text-foreground"

	return (
		<div
			className={cn(
				"max-w-full overflow-hidden rounded-xl border border-border bg-card/85 p-1",
				fullWidth ? "flex w-full" : "inline-flex w-fit",
				className,
			)}
		>
			<div
				ref={containerRef}
				className="relative no-scrollbar flex min-w-0 flex-1 scroll-fade-x items-center gap-0.5 overflow-x-auto"
				role="tablist"
			>
				{indicator && indicator.width > 0 ? (
					<motion.span
						aria-hidden="true"
						initial={false}
						animate={{ x: indicator.left, width: indicator.width }}
						transition={indicator.shouldAnimate ? PILL_TRANSITION : INSTANT_TRANSITION}
						className={cn(
							"pointer-events-none absolute inset-y-0 left-0 rounded-lg border shadow-xs",
							activePillClass,
						)}
					/>
				) : null}

				{options.map((opt) => {
					const isActive = opt.value === value
					const CompactIcon = opt.compactIcon
					const sizeClass = size === "sm" ? "h-8 px-2.5 text-xs md:h-7" : "h-9 px-3 text-xs md:h-8"
					const textClass = isActive
						? activeTextClass
						: "text-muted-foreground hover:text-foreground"

					return (
						<button
							key={opt.value}
							ref={(el) => {
								registerItem(opt.value, el)
							}}
							type="button"
							role="tab"
							aria-selected={isActive}
							title={CompactIcon ? opt.label : undefined}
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
								fullWidth
									? "min-w-fit flex-1 shrink-0 justify-center"
									: "shrink-0 grow justify-center",
								sizeClass,
								CompactIcon && "@max-lg:min-w-9 @max-lg:shrink @max-lg:px-1.5",
								CompactIcon && !isActive && "@max-lg:basis-9",
								textClass,
							)}
						>
							{opt.dotClass ? (
								<span className={cn("relative z-10 h-2 w-2 shrink-0 rounded-full", opt.dotClass)} />
							) : null}
							{!opt.dotClass && opt.dotColor ? (
								<span
									className="relative z-10 h-2 w-2 shrink-0 rounded-full"
									style={{ backgroundColor: opt.dotColor }}
								/>
							) : null}
							{CompactIcon && (
								<CompactIcon
									aria-hidden="true"
									className="relative z-10 size-4 shrink-0 @lg:hidden"
								/>
							)}
							<span
								className={cn(
									"relative z-10",
									CompactIcon && "truncate",
									CompactIcon && !isActive && "@max-lg:sr-only",
								)}
							>
								{opt.label}
							</span>
							{opt.count !== undefined ? (
								<span
									className={cn(
										"relative z-10 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums",
										isActive
											? "bg-foreground/10 text-foreground"
											: "bg-foreground/6 text-muted-foreground",
									)}
								>
									{formatNumber(opt.count, locale)}
								</span>
							) : null}
						</button>
					)
				})}
			</div>
		</div>
	)
}

export default SegmentedControl
