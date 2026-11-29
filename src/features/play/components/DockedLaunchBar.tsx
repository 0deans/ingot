import { Link } from "@tanstack/react-router"
import { Loader2, Play, SlidersHorizontal, Terminal, X } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import LaunchBarIdentity from "@/features/play/components/launch-bar/LaunchBarIdentity"
import LaunchBarQuickPlayPopover from "@/features/play/components/launch-bar/LaunchBarQuickPlayPopover"
import LaunchBarStopControl from "@/features/play/components/launch-bar/LaunchBarStopControl"
import { useSelectedLaunchTarget } from "@/features/play/hooks/useSelectedLaunchTarget"
import { isVersionAtLeast } from "@/features/play/instanceModel"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"
import { useLauncherPrefsStore } from "@/shared/stores/useLauncherPrefsStore"
import { Button } from "@/shared/ui/button"

const BAR_CONTAINER_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }
const LAYOUT_TRANSITION: Transition = { layout: { duration: 0.22, ease: SMOOTH_EASE } }
const PROGRESS_TRANSITION: Transition = { duration: 0.2, ease: "easeOut" }
const LAUNCH_TEXT_TRANSITION: Transition = { duration: 0.12, ease: "easeOut" }

const DockedLaunchBar = () => {
	const { t } = useTranslation()
	const ramGb = useLauncherPrefsStore((s) => {
		return s.ramGb
	})
	const { activeAccount } = useActiveAccount()
	const { target, actions } = useSelectedLaunchTarget()

	if (target === null) {
		return null
	}

	const username = activeAccount?.username ?? "Player"
	const isJava = target.kind === "java"
	const runningInstances = isJava ? target.runningInstances : []
	const progress = isJava ? target.progress : null
	const isRunning = runningInstances.length > 0
	const isLaunching = progress !== null
	const progressPct =
		progress?.percentage !== null && progress?.percentage !== undefined
			? Math.min(100, Math.max(0, Math.round(progress.percentage)))
			: null
	const supportsQuickPlay = isJava && isVersionAtLeast(target.instance.gameVersion, 1, 20)
	const showQuickPlay = supportsQuickPlay && !isLaunching
	const launchLabel = isRunning
		? t("play.launchBar.launchAnother")
		: t("play.launchBar.launchInstance")

	const handleLaunchDefault = () => {
		actions.launch()
	}

	return (
		<motion.footer
			key="desktop-launch-bar"
			initial={{ opacity: 0, height: 0, overflow: "hidden" }}
			animate={{ opacity: 1, height: "auto", transitionEnd: { overflow: "visible" } }}
			exit={{ opacity: 0, height: 0, overflow: "hidden" }}
			transition={BAR_CONTAINER_TRANSITION}
			className="@container relative z-10 shrink-0 border-t border-border bg-sidebar/85 backdrop-blur-2xl"
		>
			{isLaunching ? (
				<div className="absolute inset-x-0 top-0 h-0.5 bg-foreground/10">
					<motion.div
						initial={false}
						animate={{ width: `${progressPct ?? 30}%` }}
						transition={PROGRESS_TRANSITION}
						className="h-full bg-primary"
					/>
				</div>
			) : null}

			<motion.div
				layout
				transition={LAYOUT_TRANSITION}
				className={cn(
					"flex min-h-17 flex-col items-stretch gap-2.5 px-3.5 py-2.5 @md:px-5",
					isRunning
						? "@2xl:flex-row @2xl:items-center @2xl:justify-between @2xl:gap-4 @2xl:py-3"
						: "@md:flex-row @md:items-center @md:justify-between @md:gap-4 @md:py-3",
				)}
			>
				<LaunchBarIdentity target={target} username={username} ramGb={ramGb} />

				<motion.div
					layout
					transition={LAYOUT_TRANSITION}
					className={cn(
						"flex shrink-0 items-center gap-2",
						isRunning ? "w-full @2xl:w-auto" : "w-full @md:w-auto",
					)}
				>
					{isJava ? (
						<div className="hidden shrink-0 items-center gap-1.5 @lg:flex">
							{isRunning || isLaunching ? (
								<Link
									to="/instances/$instanceId/logs"
									params={{ instanceId: target.instance.id }}
									title={t("play.contextMenu.viewLogs")}
									aria-label={t("play.contextMenu.viewLogs")}
									className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-border bg-foreground/5 px-3 text-xs font-medium text-foreground transition-colors hover:bg-foreground/10"
								>
									<Terminal className="size-3.5 text-primary" />
									<span className="hidden @3xl:inline">
										{t("instanceDetail.tabs.logs")}
									</span>
								</Link>
							) : null}
							<Link
								to="/instances/$instanceId/mods"
								params={{ instanceId: target.instance.id }}
								title={t("play.contextMenu.manage")}
								aria-label={t("play.contextMenu.manage")}
								className="inline-flex size-10 items-center justify-center rounded-xl border border-border bg-foreground/5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
							>
								<SlidersHorizontal className="size-4" />
							</Link>
						</div>
					) : null}

					<LaunchBarStopControl
						instanceName={isJava ? target.instance.name : ""}
						runningInstances={runningInstances}
						onStop={actions.stop}
						onStopProcess={actions.stopProcess}
					/>

					<motion.div
						layout
						transition={LAYOUT_TRANSITION}
						className={cn(
							"flex flex-1 shrink-0",
							isRunning ? "@2xl:flex-initial" : "@md:flex-initial",
						)}
					>
						<div className="inline-flex w-full shrink-0 items-stretch">
							<Button
								type="button"
								variant={isLaunching ? "ghost" : "default"}
								onClick={isLaunching ? actions.cancelLaunch : handleLaunchDefault}
								className={cn(
									"h-10 min-w-28 flex-1 shrink-0 justify-center gap-2 rounded-l-xl px-3.5 text-xs font-bold transition-all duration-200 active:scale-95 @md:px-5",
									showQuickPlay ? "rounded-r-none" : "rounded-r-xl",
									isLaunching
										? "border border-border bg-foreground/6 text-foreground/90 shadow-none hover:border-amber-500/35 hover:bg-amber-500/12 hover:text-amber-600 dark:hover:bg-amber-500/15 dark:hover:text-amber-300"
										: "shadow-lg shadow-primary/20",
								)}
							>
								<AnimatePresence initial={false} mode="popLayout">
									{isLaunching ? (
										<motion.span
											key="cancel-content"
											initial={{ opacity: 0, y: 4 }}
											animate={{ opacity: 1, y: 0 }}
											exit={{ opacity: 0, y: -4 }}
											transition={LAUNCH_TEXT_TRANSITION}
											className="inline-flex items-center gap-2"
										>
											<Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500 dark:text-amber-400" />
											<span>{t("common.cancel")}</span>
											<X className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
										</motion.span>
									) : (
										<motion.span
											key="launch-content"
											initial={{ opacity: 0, y: 4 }}
											animate={{ opacity: 1, y: 0 }}
											exit={{ opacity: 0, y: -4 }}
											transition={LAUNCH_TEXT_TRANSITION}
											className="inline-flex items-center gap-2"
										>
											<Play className="h-4 w-4 fill-current" />
											<span>{launchLabel}</span>
										</motion.span>
									)}
								</AnimatePresence>
							</Button>
							{isJava ? (
								<LaunchBarQuickPlayPopover
									instanceId={target.instance.id}
									show={showQuickPlay}
									onLaunch={actions.launch}
								/>
							) : null}
						</div>
					</motion.div>
				</motion.div>
			</motion.div>
		</motion.footer>
	)
}

export default DockedLaunchBar
