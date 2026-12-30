import { ChevronUp, Square } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { RunningInstanceSummary } from "@/bindings"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover"

interface LaunchBarStopControlProps {
	instanceName: string
	runningInstances: readonly RunningInstanceSummary[]
	onStop: () => void
	onStopProcess: (pid: number) => void
}

const ACTION_TRANSITION: Transition = { duration: 0.18, ease: SMOOTH_EASE }

const LaunchBarStopControl = ({
	instanceName,
	runningInstances,
	onStop,
	onStopProcess,
}: LaunchBarStopControlProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const [processesOpen, setProcessesOpen] = useState(false)

	const runningCount = runningInstances.length
	const isRunning = runningCount > 0
	const stopLabel =
		runningCount > 1 ? t("play.launchBar.stopAll", { count: runningCount }) : t("common.stop")

	return (
		<AnimatePresence initial={false} mode="popLayout">
			{isRunning ? (
				runningCount === 1 ? (
					<motion.div
						key="stop-single"
						layout
						initial={{ opacity: 0, scale: 0.94 }}
						animate={{ opacity: 1, scale: 1 }}
						exit={{ opacity: 0, scale: 0.94 }}
						transition={ACTION_TRANSITION}
						className="flex flex-1 shrink-0 @3xl:flex-initial"
					>
						<Button
							type="button"
							variant="ghost"
							onClick={onStop}
							className="h-10 w-full shrink-0 justify-center gap-2 rounded-xl border border-border bg-foreground/6 px-3.5 text-xs font-bold text-foreground/90 transition-colors hover:border-rose-500/35 hover:bg-rose-500/12 hover:text-rose-500 active:scale-95 @3xl:px-4 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
						>
							<Square className="h-3.5 w-3.5 fill-current text-rose-500 dark:text-rose-400" />
							<span>{stopLabel}</span>
						</Button>
					</motion.div>
				) : (
					<motion.div
						key="stop-multi"
						layout
						initial={{ opacity: 0, scale: 0.94 }}
						animate={{ opacity: 1, scale: 1 }}
						exit={{ opacity: 0, scale: 0.94 }}
						transition={ACTION_TRANSITION}
						className="inline-flex flex-1 shrink-0 items-stretch @3xl:flex-initial"
					>
						<Button
							type="button"
							variant="ghost"
							onClick={onStop}
							className="h-10 flex-1 shrink-0 justify-center gap-2 rounded-l-xl rounded-r-none border border-border bg-foreground/6 px-3.5 text-xs font-bold text-foreground/90 transition-colors hover:border-rose-500/35 hover:bg-rose-500/12 hover:text-rose-500 active:scale-95 @3xl:flex-initial @3xl:px-4 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
						>
							<Square className="h-3.5 w-3.5 fill-current text-rose-500 dark:text-rose-400" />
							<span>{stopLabel}</span>
						</Button>
						<Popover open={processesOpen} onOpenChange={setProcessesOpen}>
							<PopoverTrigger
								render={
									<Button
										type="button"
										variant="ghost"
										aria-label={t("play.launchBar.manageProcessesAria")}
										className="h-10 shrink-0 rounded-l-none rounded-r-xl border border-l-0 border-border bg-foreground/6 px-2.5 text-muted-foreground transition-colors hover:bg-foreground/12 hover:text-foreground active:scale-95 aria-expanded:bg-foreground/12 aria-expanded:text-foreground dark:hover:bg-foreground/12"
									>
										<ChevronUp
											className={cn("h-4 w-4 transition-transform", processesOpen && "rotate-180")}
										/>
									</Button>
								}
							/>
							<PopoverContent
								side="top"
								align="end"
								sideOffset={10}
								className="w-80 max-w-[calc(100vw-2rem)] p-2.5"
							>
								<div className="space-y-1.5">
									<p className="px-1 font-mono text-[10px] font-medium text-muted-foreground uppercase">
										{t("play.launchBar.runningProcessesTitle", { count: runningCount })}
									</p>
									<div className="custom-scrollbar max-h-52 space-y-1 overflow-y-auto">
										{runningInstances.map((proc, index) => {
											const numberedLabel = t("common.itemNumbered", {
												name: instanceName,
												index: formatNumber(index + 1, locale),
											})
											return (
												<div
													key={proc.pid}
													className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-foreground/4 px-2.5 py-1.5 text-xs"
												>
													<div className="flex min-w-0 items-center gap-2">
														<span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary" />
														<span
															title={numberedLabel}
															className="truncate font-medium text-foreground"
														>
															{numberedLabel}
														</span>
														<span className="shrink-0 font-mono text-[10px] whitespace-nowrap text-muted-foreground tabular-nums">
															{t("common.pidLabel", { pid: proc.pid })}
														</span>
													</div>
													<Button
														type="button"
														variant="ghost"
														size="xs"
														onClick={() => {
															onStopProcess(proc.pid)
														}}
														className="h-6 shrink-0 gap-1 rounded-md border border-border bg-background/70 px-2 text-[10px] font-semibold text-foreground/85 transition-colors hover:border-rose-500/35 hover:bg-rose-500/12 hover:text-rose-500 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
													>
														<Square className="size-2.5 fill-current text-rose-500 dark:text-rose-400" />
														<span>{t("common.stop")}</span>
													</Button>
												</div>
											)
										})}
									</div>
								</div>
							</PopoverContent>
						</Popover>
					</motion.div>
				)
			) : null}
		</AnimatePresence>
	)
}

export default LaunchBarStopControl
