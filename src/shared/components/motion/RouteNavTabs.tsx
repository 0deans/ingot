import { Link, type LinkProps } from "@tanstack/react-router"
import { type LucideIcon } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { useActiveTabIndicator } from "@/shared/components/motion/useActiveTabIndicator"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"

const PILL_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

export interface RouteNavTabItem {
	key: string
	label: string
	icon?: LucideIcon
	count?: number
	isActive: boolean
	link: LinkProps
}

interface RouteNavTabsProps {
	ariaLabel: string
	layoutId?: string
	items: readonly RouteNavTabItem[]
	className?: string
}

const RouteNavTabs = ({ ariaLabel, items, className }: RouteNavTabsProps) => {
	const locale = useAppLocale()
	const activeItem = items.find((item) => {
		return item.isActive
	})
	const activeKey = activeItem?.key ?? ""
	const { containerRef, registerItem, indicator } = useActiveTabIndicator<HTMLElement>(activeKey)

	return (
		<nav
			ref={containerRef}
			aria-label={ariaLabel}
			className={cn(
				"relative no-scrollbar inline-flex w-fit max-w-full scroll-fade-x items-center gap-0.5 overflow-x-auto rounded-xl border border-border bg-sidebar/80 p-1",
				className,
			)}
		>
			{indicator && indicator.width > 0 ? (
				<motion.span
					aria-hidden="true"
					initial={false}
					animate={{ x: indicator.left, width: indicator.width }}
					transition={indicator.shouldAnimate ? PILL_TRANSITION : INSTANT_TRANSITION}
					className="pointer-events-none absolute inset-y-1 left-0 rounded-lg border border-primary/30 bg-primary/15 shadow-xs"
				/>
			) : null}

			{items.map((item) => {
				const Icon = item.icon

				return (
					<Link
						key={item.key}
						ref={(el) => {
							registerItem(item.key, el)
						}}
						draggable={false}
						{...item.link}
						className={cn(
							"relative flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors select-none md:h-7 md:px-2.5",
							item.isActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
						)}
					>
						{Icon ? <Icon className="relative z-10 size-3.5 shrink-0" /> : null}
						<span className="relative z-10">{item.label}</span>
						{item.count !== undefined ? (
							<span
								className={cn(
									"relative z-10 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums",
									item.isActive
										? "bg-primary/20 text-primary"
										: "bg-foreground/8 text-muted-foreground",
								)}
							>
								{formatNumber(item.count, locale)}
							</span>
						) : null}
					</Link>
				)
			})}
		</nav>
	)
}

export default RouteNavTabs
