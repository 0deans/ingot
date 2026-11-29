import { Link, type LinkProps } from "@tanstack/react-router"
import { type LucideIcon } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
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
	layoutId: string
	items: readonly RouteNavTabItem[]
	className?: string
}

const RouteNavTabs = ({ ariaLabel, layoutId, items, className }: RouteNavTabsProps) => {
	return (
		<motion.nav
			layoutScroll
			aria-label={ariaLabel}
			className={cn(
				"no-scrollbar inline-flex w-fit max-w-full scroll-fade-x items-center gap-0.5 overflow-x-auto rounded-xl border border-border bg-sidebar/80 p-1",
				className,
			)}
		>
			{items.map((item) => {
				const Icon = item.icon

				return (
					<Link
						key={item.key}
						draggable={false}
						{...item.link}
						className={cn(
							"relative flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors select-none md:h-7 md:px-2.5",
							item.isActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
						)}
					>
						{item.isActive ? (
							<motion.span
								layoutId={layoutId}
								transition={PILL_TRANSITION}
								className="pointer-events-none absolute inset-0 rounded-lg border border-primary/30 bg-primary/15 shadow-xs"
							/>
						) : null}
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
								{item.count}
							</span>
						) : null}
					</Link>
				)
			})}
		</motion.nav>
	)
}

export default RouteNavTabs
