import { ChevronLeft, ChevronRight, ChevronsUpDown, Settings, User } from "lucide-react"
import { motion, useReducedMotion, type Transition } from "motion/react"
import { memo, useCallback, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import { AccountAvatar } from "@/features/accounts/AccountAvatar"
import { ACCOUNT_TYPE_LABEL_KEYS } from "@/features/accounts/accountModel"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import SidebarNavItem from "@/features/shell/components/desktop/SidebarNavItem"
import { useShellRunningProcesses } from "@/features/shell/hooks/useShellRunningProcesses"
import {
	NAV_GROUP_LABEL_KEYS,
	NAV_GROUP_ORDER,
	getSidebarNavItems,
	isNavItemActive,
	type AppRoutePath,
	type NavGroupId,
	type NavItem,
} from "@/features/shell/navigation"
import {
	isAnchoredOverlayOpen,
	useShellOverlayStore,
} from "@/features/shell/stores/useShellOverlayStore"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"
import { useLauncherPrefsStore, type NavVariant } from "@/shared/stores/useLauncherPrefsStore"

interface DesktopSidebarProps {
	variant: Exclude<NavVariant, "capsule">
	currentPath: string
	layoutKey: string
}

const SIDEBAR_TRANSITION: Transition = { duration: 0.24, ease: SMOOTH_EASE }
const PILL_TRANSITION: Transition = { type: "spring", stiffness: 720, damping: 42, mass: 0.7 }

const DesktopSidebar = ({ variant, currentPath, layoutKey }: DesktopSidebarProps) => {
	const { t } = useTranslation()
	const reducedMotion = useReducedMotion()
	const { railExpanded, showDeveloperPages, toggleRailExpanded } = useLauncherPrefsStore(
		useShallow((s) => {
			return {
				railExpanded: s.railExpanded,
				showDeveloperPages: s.showDeveloperPages,
				toggleRailExpanded: s.toggleRailExpanded,
			}
		}),
	)
	const { activeAccount } = useActiveAccount()
	const { runningProcesses } = useShellRunningProcesses()
	let runningInstanceCount = 0
	let runningServerCount = 0
	for (const process of runningProcesses) {
		if (process.kind === "server") {
			runningServerCount += 1
		} else {
			runningInstanceCount += 1
		}
	}
	const { activeOverlay, toggleAnchored } = useShellOverlayStore(
		useShallow((s) => {
			return {
				activeOverlay: s.activeOverlay,
				toggleAnchored: s.toggleAnchored,
			}
		}),
	)

	const navRef = useRef<HTMLElement>(null)
	const navItemsRef = useRef(new Map<AppRoutePath, HTMLAnchorElement>())
	const highlightedPathRef = useRef<AppRoutePath | null | undefined>(undefined)

	const [hoveredPath, setHoveredPath] = useState<AppRoutePath | null>(null)
	const [pillTop, setPillTop] = useState<number | null>(null)

	const registerItem = useCallback((path: AppRoutePath, element: HTMLAnchorElement | null) => {
		if (element) {
			navItemsRef.current.set(path, element)
		} else {
			navItemsRef.current.delete(path)
		}
	}, [])

	const accountOpen = isAnchoredOverlayOpen(activeOverlay, "account", layoutKey)
	const items = getSidebarNavItems(showDeveloperPages)
	const isIconOnly = variant === "rail" && !railExpanded
	const isSequoia = variant === "sequoia"
	const targetWidth = isIconOnly ? 64 : 224

	const sectionsByGroup = NAV_GROUP_ORDER.map((groupId): { id: NavGroupId; items: NavItem[] } => {
		const groupItems = items.filter((item) => {
			return item.group === groupId
		})

		return {
			id: groupId,
			items: groupItems,
		}
	})
	const groupedSections = sectionsByGroup.filter((section) => {
		return section.items.length > 0
	})

	const baseContainerClass =
		"flex shrink-0 flex-col overflow-hidden border transition-[border-radius,border-color,background-color,padding] duration-200"
	const sequoiaContainerClass = cn(
		baseContainerClass,
		"rounded-2xl border-sidebar-border bg-sidebar p-2",
	)
	const dockedContainerClass = cn(
		baseContainerClass,
		"rounded-none border-transparent border-r-sidebar-border bg-sidebar/80 backdrop-blur-xl",
		isIconOnly ? "p-2" : "p-2.5",
	)
	const containerClass = isSequoia ? sequoiaContainerClass : dockedContainerClass

	const isSettingsActive = isNavItemActive(currentPath, "/settings")
	const activeItem = items.find((item) => {
		return isNavItemActive(currentPath, item.path)
	})
	const activePath = isSettingsActive ? "/settings" : activeItem?.path
	const hoveredItemIsVisible =
		hoveredPath === "/settings" ||
		items.some((item) => {
			return item.path === hoveredPath
		})
	const highlightedPath = hoveredItemIsVisible ? hoveredPath : activePath

	const measurePill = useCallback((path: AppRoutePath | null | undefined) => {
		const nav = navRef.current
		const target = path ? navItemsRef.current.get(path) : undefined
		if (!nav || !target) {
			setPillTop((prev) => {
				return prev === null ? prev : null
			})
			return
		}
		const nextTop = target.offsetTop
		setPillTop((prev) => {
			return prev === nextTop ? prev : nextTop
		})
	}, [])

	useLayoutEffect(() => {
		highlightedPathRef.current = highlightedPath
		measurePill(highlightedPath)
	}, [highlightedPath, isIconOnly, measurePill, showDeveloperPages])

	useLayoutEffect(() => {
		const nav = navRef.current
		if (!nav || typeof ResizeObserver === "undefined") {
			return
		}
		const observer = new ResizeObserver(() => {
			measurePill(highlightedPathRef.current)
		})
		observer.observe(nav)
		return () => {
			observer.disconnect()
		}
	}, [measurePill])

	const outerTargetWidth = isSequoia ? targetWidth + 10 : targetWidth
	const signInLabel = t("accounts.empty.signIn")
	const accountTitle = activeAccount
		? t("shell.accountWithType", {
				username: activeAccount.username,
				accountType: t(ACCOUNT_TYPE_LABEL_KEYS[activeAccount.type]),
			})
		: signInLabel

	return (
		<motion.div
			initial={{ width: 0, opacity: 0 }}
			animate={{ width: outerTargetWidth, opacity: 1 }}
			exit={{ width: 0, opacity: 0 }}
			transition={SIDEBAR_TRANSITION}
			className="flex shrink-0"
		>
			<motion.aside
				aria-label={t("shell.primarySidebarAria")}
				initial={false}
				animate={{
					width: targetWidth,
					marginTop: isSequoia ? 10 : 0,
					marginBottom: isSequoia ? 10 : 0,
					marginLeft: isSequoia ? 10 : 0,
				}}
				transition={SIDEBAR_TRANSITION}
				className={containerClass}
			>
				{variant === "rail" ? (
					<div
						className={cn(
							"mb-2 flex items-center gap-2",
							isIconOnly ? "justify-center" : "justify-between px-1.5",
						)}
					>
						{!isIconOnly ? (
							<span className="min-w-0 flex-1 truncate text-[10.5px] font-semibold tracking-wider whitespace-nowrap text-muted-foreground uppercase">
								{t("nav.groups.navigation")}
							</span>
						) : null}
						<button
							type="button"
							onClick={toggleRailExpanded}
							aria-label={
								railExpanded ? t("shell.collapseSidebarAria") : t("shell.expandSidebarAria")
							}
							title={railExpanded ? t("shell.collapseSidebar") : t("shell.expandSidebar")}
							className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-sidebar-border bg-foreground/4 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
						>
							{railExpanded ? (
								<ChevronLeft className="size-3.5" />
							) : (
								<ChevronRight className="size-3.5" />
							)}
						</button>
					</div>
				) : null}

				<nav
					ref={navRef}
					onPointerLeave={() => {
						setHoveredPath(null)
					}}
					className="scroll-fade-y-sm relative no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-2"
				>
					{pillTop !== null && (
						<motion.span
							aria-hidden="true"
							initial={false}
							animate={{ y: pillTop }}
							transition={reducedMotion ? INSTANT_TRANSITION : PILL_TRANSITION}
							className="pointer-events-none absolute inset-x-0 top-0 h-9 rounded-xl border border-foreground/12 bg-foreground/10 shadow-xs"
						/>
					)}
					{groupedSections.map((section) => {
						return (
							<div key={section.id} className="flex flex-col gap-0.5">
								{!isIconOnly ? (
									<div className="min-w-0 truncate px-2.5 pt-1 pb-1 text-[10px] font-semibold tracking-wider whitespace-nowrap text-muted-foreground uppercase">
										{t(NAV_GROUP_LABEL_KEYS[section.id])}
									</div>
								) : (
									<div className="mx-auto my-1 h-px w-6 bg-sidebar-border first:hidden" />
								)}

								{section.items.map((item) => {
									const showPlayRunningCount = item.path === "/" && runningInstanceCount > 0
									const showServerRunningCount = item.path === "/servers" && runningServerCount > 0
									const showRunningCount = showPlayRunningCount || showServerRunningCount
									let badgeText = item.badgeKey ? t(item.badgeKey) : undefined
									if (showPlayRunningCount) {
										badgeText = String(runningInstanceCount)
									} else if (showServerRunningCount) {
										badgeText = String(runningServerCount)
									}

									return (
										<SidebarNavItem
											key={item.path}
											path={item.path}
											label={t(item.labelKey)}
											icon={item.icon}
											isActive={activePath === item.path}
											hasPill={highlightedPath === item.path}
											isIconOnly={isIconOnly}
											onHover={setHoveredPath}
											registerItem={registerItem}
											badgeText={badgeText}
											badgeHighlight={showRunningCount}
											showCompactDot={showRunningCount}
										/>
									)
								})}
							</div>
						)
					})}

					<div className="mt-auto border-t border-sidebar-border pt-2">
						<SidebarNavItem
							path="/settings"
							label={t("nav.items.settings.label")}
							icon={Settings}
							isActive={isSettingsActive}
							hasPill={highlightedPath === "/settings"}
							isIconOnly={isIconOnly}
							onHover={setHoveredPath}
							registerItem={registerItem}
						/>
					</div>
				</nav>

				<div className="mt-1 flex flex-col pt-1">
					<button
						type="button"
						aria-expanded={accountOpen}
						aria-haspopup="dialog"
						onClick={(event) => {
							toggleAnchored("account", layoutKey, event.currentTarget)
						}}
						title={isIconOnly ? accountTitle : undefined}
						className={cn(
							"flex cursor-pointer items-center rounded-xl border border-sidebar-border bg-foreground/4 transition-colors hover:bg-foreground/8",
							isIconOnly ? "justify-center p-1.5" : "gap-2.5 px-2 py-1.5 text-left",
						)}
					>
						{activeAccount ? (
							<AccountAvatar
								account={activeAccount}
								className="size-7 rounded-lg text-[11px] shadow-inner"
							/>
						) : (
							<div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/10 text-muted-foreground">
								<User className="size-3.5" />
							</div>
						)}
						{!isIconOnly ? (
							<>
								<div className="min-w-0 flex-1 overflow-hidden">
									<p className="truncate text-[12px] font-medium whitespace-nowrap text-sidebar-foreground">
										{activeAccount ? activeAccount.username : signInLabel}
									</p>
									{activeAccount ? (
										<p className="truncate text-[10px] whitespace-nowrap text-muted-foreground">
											{t(ACCOUNT_TYPE_LABEL_KEYS[activeAccount.type])}
										</p>
									) : null}
								</div>
								<ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
							</>
						) : null}
					</button>
				</div>
			</motion.aside>
		</motion.div>
	)
}

DesktopSidebar.displayName = "DesktopSidebar"

export default memo(DesktopSidebar)
