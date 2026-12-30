import { MoreHorizontal } from "lucide-react"
import { motion } from "motion/react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import MobileLaunchStrip from "@/features/play/components/MobileLaunchStrip"
import MobileBottomNavItem, {
	MOBILE_TAB_PILL_TRANSITION,
} from "@/features/shell/components/mobile/MobileBottomNavItem"
import {
	PRIMARY_MOBILE_PATHS,
	getVisibleNavItems,
	isNavItemActive,
	type NavItem,
} from "@/features/shell/navigation"
import { useShellOverlayStore } from "@/features/shell/stores/useShellOverlayStore"
import { cn } from "@/shared/lib/utils"
import { useLauncherPrefsStore } from "@/shared/stores/useLauncherPrefsStore"

interface MobileBottomBarProps {
	currentPath: string
}

const MobileBottomBar = ({ currentPath }: MobileBottomBarProps) => {
	const { t } = useTranslation()
	const showDeveloperPages = useLauncherPrefsStore((s) => {
		return s.showDeveloperPages
	})
	const { moreOpen, toggleMore } = useShellOverlayStore(
		useShallow((s) => {
			return {
				moreOpen: s.activeOverlay.kind === "mobileMore",
				toggleMore: s.toggleMore,
			}
		}),
	)

	const primaryItems = useMemo(() => {
		const visibleItems = getVisibleNavItems(showDeveloperPages)
		const matchedItems = PRIMARY_MOBILE_PATHS.map((path) => {
			return visibleItems.find((item) => {
				return item.path === path
			})
		})
		return matchedItems.filter((item): item is NavItem => {
			return item !== undefined
		})
	}, [showDeveloperPages])

	const isPrimaryActive = PRIMARY_MOBILE_PATHS.some((path) => {
		return isNavItemActive(currentPath, path)
	})
	const isMoreActive = moreOpen || !isPrimaryActive

	const moreLabel = t("common.more")

	return (
		<div className="relative z-30 shrink-0 border-t border-border bg-sidebar/90 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_20px_-8px_rgba(0,0,0,0.45)] backdrop-blur-2xl">
			{currentPath === "/" ? <MobileLaunchStrip /> : null}

			<nav
				aria-label={t("shell.mobileNavigationAria")}
				className="grid grid-cols-5 gap-1 px-2 py-1.5"
			>
				{primaryItems.map((item) => {
					const isActive = isNavItemActive(currentPath, item.path) && !moreOpen
					return <MobileBottomNavItem key={item.path} item={item} isActive={isActive} />
				})}

				<button
					type="button"
					title={moreLabel}
					onClick={toggleMore}
					aria-expanded={moreOpen}
					className={cn(
						"relative flex min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 overflow-hidden rounded-xl px-0.5 py-1.5 text-[10px] font-medium",
						isMoreActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
					)}
				>
					{isMoreActive ? (
						<motion.span
							layoutId="mobile-tab-pill"
							transition={MOBILE_TAB_PILL_TRANSITION}
							className="absolute inset-0 rounded-xl bg-foreground/10"
						/>
					) : null}
					<MoreHorizontal className="relative z-10 size-4 shrink-0" />
					<span title={moreLabel} className="relative z-10 max-w-full truncate">
						{moreLabel}
					</span>
				</button>
			</nav>
		</div>
	)
}

export default MobileBottomBar
