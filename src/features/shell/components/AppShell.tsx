import { Outlet, useRouterState } from "@tanstack/react-router"
import { AnimatePresence } from "motion/react"
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import DockedLaunchBar from "@/features/play/components/DockedLaunchBar"
import LeftoverServersDialog from "@/features/servers/components/LeftoverServersDialog"
import DesktopSidebar from "@/features/shell/components/desktop/DesktopSidebar"
import SidebarErrorFallback from "@/features/shell/components/desktop/SidebarErrorFallback"
import WindowsTitlebar from "@/features/shell/components/desktop/WindowsTitlebar"
import MobileBottomBar from "@/features/shell/components/mobile/MobileBottomBar"
import MobileTopBar from "@/features/shell/components/mobile/MobileTopBar"
import ShellOverlays from "@/features/shell/components/ShellOverlays"
import { useBreakpoint } from "@/features/shell/hooks/useBreakpoint"
import { getPageTransitionKey } from "@/features/shell/navigation"
import ErrorBoundary from "@/shared/components/errors/ErrorBoundary"
import ErrorFallbackView from "@/shared/components/errors/ErrorFallbackView"
import PageTransition from "@/shared/components/motion/PageTransition"
import SafeTitlebar from "@/shared/components/window/SafeTitlebar"
import { MainScrollContainerProvider } from "@/shared/contexts/MainScrollContainerContext"
import { useScrollRestoration } from "@/shared/hooks/useScrollRestoration"
import { cn } from "@/shared/lib/utils"
import { useLauncherPrefsStore } from "@/shared/stores/useLauncherPrefsStore"

const OnboardingFlow = lazy(() => {
	return import("@/features/onboarding/components/OnboardingFlow")
})

const renderSidebarFallback = ({ reset }: { reset: () => void }) => {
	return <SidebarErrorFallback onRetry={reset} />
}

const renderMainFallback = ({ error, reset }: { error: unknown; reset: () => void }) => {
	return <ErrorFallbackView error={error} reset={reset} />
}

const AppShell = () => {
	const { t } = useTranslation()
	const pathname = useRouterState({
		select: (state) => {
			return state.location.pathname
		},
	})
	const isMobile = useBreakpoint() === "mobile"

	const { navVariant, railExpanded, onboardingCompleted } = useLauncherPrefsStore(
		useShallow((s) => {
			return {
				navVariant: s.navVariant,
				railExpanded: s.railExpanded,
				onboardingCompleted: s.onboardingCompleted,
			}
		}),
	)

	const mainRef = useRef<HTMLElement | null>(null)
	const titlebarWrapperRef = useRef<HTMLDivElement | null>(null)

	const [mainEl, setMainEl] = useState<HTMLElement | null>(null)

	const handleMainRef = useCallback((node: HTMLElement | null) => {
		mainRef.current = node
		setMainEl(node)
	}, [])

	const pageTransitionKey = getPageTransitionKey(pathname)
	useScrollRestoration(mainRef, pathname)

	useEffect(() => {
		const el = titlebarWrapperRef.current
		if (!el) {
			return
		}
		let lastHeight = -1
		const updateTitlebarHeight = () => {
			const nextHeight = Math.max(0, Math.round(el.getBoundingClientRect().height))
			if (nextHeight === lastHeight) {
				return
			}
			lastHeight = nextHeight
			document.documentElement.style.setProperty("--ingot-titlebar-height", `${nextHeight}px`)
		}
		updateTitlebarHeight()
		if (typeof ResizeObserver === "undefined") {
			return () => {
				document.documentElement.style.setProperty("--ingot-titlebar-height", "0px")
			}
		}
		const observer = new ResizeObserver(updateTitlebarHeight)
		observer.observe(el)
		return () => {
			observer.disconnect()
			document.documentElement.style.setProperty("--ingot-titlebar-height", "0px")
		}
	}, [isMobile])

	const currentLayoutKey = `${navVariant}:${railExpanded ? "1" : "0"}:${isMobile ? "1" : "0"}`
	const showDesktopSidebar = !isMobile && navVariant !== "capsule"
	const isSequoiaDesktop = showDesktopSidebar && navVariant === "sequoia"

	const baseColumnClass =
		"flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border transition-[margin,border-radius,border-color,background-color] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
	const sequoiaColumnClass = cn(baseColumnClass, "m-2.5 rounded-2xl border-border bg-card")
	const standardColumnClass = cn(baseColumnClass, "rounded-none border-transparent bg-transparent")
	const contentColumnClass = isSequoiaDesktop ? sequoiaColumnClass : standardColumnClass

	return (
		<div className="relative flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
			<div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
				<div ref={titlebarWrapperRef} className="shrink-0">
					{isMobile ? (
						<ErrorBoundary
							resetKey={currentLayoutKey}
							fallback={<SafeTitlebar statusLabel={t("shell.recoveryStatus")} />}
						>
							<MobileTopBar currentPath={pathname} layoutKey={currentLayoutKey} />
						</ErrorBoundary>
					) : (
						<ErrorBoundary
							resetKey={currentLayoutKey}
							fallback={<SafeTitlebar statusLabel={t("shell.titlebarFallback")} />}
						>
							<WindowsTitlebar currentPath={pathname} layoutKey={currentLayoutKey} />
						</ErrorBoundary>
					)}
				</div>

				<div className="flex min-h-0 flex-1 overflow-hidden">
					<ErrorBoundary resetKey={currentLayoutKey} fallback={renderSidebarFallback}>
						<AnimatePresence initial={false}>
							{showDesktopSidebar ? (
								<DesktopSidebar
									key="desktop-sidebar"
									variant={navVariant}
									currentPath={pathname}
									layoutKey={currentLayoutKey}
								/>
							) : null}
						</AnimatePresence>
					</ErrorBoundary>

					<div className={contentColumnClass}>
						<main
							ref={handleMainRef}
							className={cn(
								"custom-scrollbar flex min-h-0 min-w-0 flex-1 flex-col overflow-x-clip overflow-y-auto px-3.5 py-4 [overflow-anchor:none] md:px-4 md:py-5",
								!isMobile && "scrollbar-gutter-stable",
							)}
						>
							<MainScrollContainerProvider value={mainEl}>
								<ErrorBoundary resetKey={pageTransitionKey} fallback={renderMainFallback}>
									<PageTransition routeKey={pageTransitionKey}>
										<Outlet />
									</PageTransition>
								</ErrorBoundary>
							</MainScrollContainerProvider>
						</main>

						{!isMobile ? (
							<ErrorBoundary resetKey={currentLayoutKey} fallback={null}>
								<AnimatePresence initial={false}>
									{pathname === "/" ? <DockedLaunchBar key="docked-launch-bar" /> : null}
								</AnimatePresence>
							</ErrorBoundary>
						) : null}
					</div>
				</div>

				{isMobile ? (
					<ErrorBoundary resetKey={pathname} fallback={null}>
						<MobileBottomBar currentPath={pathname} />
					</ErrorBoundary>
				) : null}
			</div>

			<ErrorBoundary resetKey={currentLayoutKey} fallback={null}>
				<ShellOverlays currentPath={pathname} layoutKey={currentLayoutKey} isMobile={isMobile} />
			</ErrorBoundary>
			<ErrorBoundary fallback={null}>
				<LeftoverServersDialog />
			</ErrorBoundary>

			<ErrorBoundary resetKey={onboardingCompleted ? "done" : "open"} fallback={null}>
				<AnimatePresence>
					{!onboardingCompleted ? (
						<Suspense key="onboarding-flow" fallback={null}>
							<OnboardingFlow isMobile={isMobile} />
						</Suspense>
					) : null}
				</AnimatePresence>
			</ErrorBoundary>
		</div>
	)
}

export default AppShell
