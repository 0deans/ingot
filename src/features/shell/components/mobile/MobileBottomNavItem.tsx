import { Link } from "@tanstack/react-router"
import { motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import { type NavItem } from "@/features/shell/navigation"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"

interface MobileBottomNavItemProps {
	item: NavItem
	isActive: boolean
}

export const MOBILE_TAB_PILL_TRANSITION: Transition = { duration: 0.24, ease: SMOOTH_EASE }

const MobileBottomNavItem = ({ item, isActive }: MobileBottomNavItemProps) => {
	const { t } = useTranslation()
	const Icon = item.icon
	const fullLabel = t(item.labelKey)
	const shortLabel = t(item.shortLabelKey)

	return (
		<Link
			to={item.path}
			title={fullLabel}
			className={cn(
				"relative flex min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-xl px-0.5 py-1.5 text-[10px] font-medium",
				isActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
			)}
		>
			{isActive ? (
				<motion.span
					layoutId="mobile-tab-pill"
					transition={MOBILE_TAB_PILL_TRANSITION}
					className="absolute inset-0 rounded-xl bg-foreground/10"
				/>
			) : null}
			<Icon className="relative z-10 size-4 shrink-0" />
			<span title={fullLabel} className="relative z-10 max-w-full truncate">
				{shortLabel}
			</span>
		</Link>
	)
}

export default MobileBottomNavItem
