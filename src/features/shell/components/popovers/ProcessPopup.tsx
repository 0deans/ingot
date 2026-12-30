import { Activity, Loader2, X, type LucideIcon } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useId, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import ProcessAction from "./ProcessAction"

export const processPopupClassName =
	"w-[min(27rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl p-0 text-base ring-0"

const ITEM_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

interface RowAction {
	id: string
	kind: "stop" | "cancel"
	stopping: boolean
	disabled?: boolean
	onConfirm: () => void
}
export interface ProcessPopupRow {
	id: string
	icon: ReactNode
	title: string
	subtitle: string
	subtitleContent?: ReactNode
	progress?: { detail: string; percentage: number | null }
	action?: RowAction
}
interface ProcessPopupProps {
	title: string
	icon: LucideIcon
	rows: ProcessPopupRow[]
	isStoppingAll: boolean
	disableStopAll: boolean
	onClose: () => void
	onStopAll: () => void
}
const ProcessPopup = ({
	title,
	icon: Icon,
	rows,
	isStoppingAll,
	disableStopAll,
	onClose,
	onStopAll,
}: ProcessPopupProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const prefix = useId()
	const stoppableIds = rows
		.filter((row) => {
			return row.action
		})
		.map((row) => {
			return row.id
		})
	return (
		<div className="@container/popup relative grid grid-cols-1 grid-rows-[auto_auto_auto] bg-popover">
			<div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5 @max-[24rem]/popup:gap-1.5 @max-[24rem]/popup:px-2.5">
				<div className="flex min-w-0 flex-1 items-center gap-2 @max-[20rem]/popup:gap-1">
					<Icon className="size-3.5 shrink-0 text-primary" />
					<span
						title={title}
						className="truncate text-[12.5px] font-semibold text-popover-foreground"
					>
						{title}
					</span>
					<span className="shrink-0 rounded-full bg-foreground/8 px-2 py-0.5 text-[10px] font-medium whitespace-nowrap text-foreground/75 tabular-nums @max-[20rem]/popup:px-1.5">
						{rows.length}
					</span>
				</div>
				<button
					type="button"
					onClick={onClose}
					aria-label={t("shell.processes.dismissAria")}
					className="shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground"
				>
					<X className="size-3.5" />
				</button>
			</div>

			<div className="custom-scrollbar flex max-h-[min(60dvh,22rem)] flex-col gap-1.5 overflow-y-auto p-2">
				<AnimatePresence initial={false}>
					{rows.length === 0 ? (
						<motion.div
							key="empty"
							initial={{ opacity: 0, height: 0 }}
							animate={{ opacity: 1, height: "auto" }}
							exit={{ opacity: 0, height: 0 }}
							transition={ITEM_TRANSITION}
							className="shrink-0 overflow-hidden"
						>
							<div className="flex flex-col items-center justify-center py-8 text-center">
								<Activity className="mb-2 size-6 text-muted-foreground/60" />
								<p className="text-[12.5px] font-medium text-popover-foreground">
									{t("shell.processes.emptyTitle")}
								</p>
								<p className="mt-0.5 text-[11px] text-muted-foreground">
									{t("shell.processes.emptyDescription")}
								</p>
							</div>
						</motion.div>
					) : null}

					{rows.map((row) => {
						const nameId = prefix + encodeURIComponent(row.id)
						const progress = row.progress
						const progressPct = progress?.percentage ?? null
						const progressDetail = progress?.detail ?? ""
						return (
							<motion.div
								key={row.id}
								initial={{ opacity: 0, height: 0, scale: 0.98 }}
								animate={{ opacity: 1, height: "auto", scale: 1 }}
								exit={{ opacity: 0, height: 0, scale: 0.98 }}
								transition={ITEM_TRANSITION}
								className="shrink-0 overflow-hidden"
							>
								<div className="relative isolate flex items-center gap-2.5 overflow-hidden rounded-xl border border-border bg-foreground/4 p-2.5 transition-colors hover:bg-foreground/6">
									<div
										className={cn(
											"shrink-0",
											row.action?.kind === "stop" && "pointer-events-none z-20",
										)}
									>
										{row.icon}
									</div>
									<div className="min-w-0 flex-1">
										<div className="flex items-center justify-between gap-2">
											<p
												id={nameId}
												title={row.title}
												className="min-w-0 truncate text-[12.5px] font-medium text-popover-foreground"
											>
												{row.title}
											</p>
											{progressPct !== null ? (
												<span className="shrink-0 font-mono text-[10.5px] font-medium text-foreground/75 tabular-nums">
													{formatPercent(progressPct / 100, locale, {
														maximumFractionDigits: 0,
													})}
												</span>
											) : null}
										</div>
										{progress ? (
											<div className="mt-1 space-y-1.5">
												<p
													title={progressDetail || undefined}
													className="truncate text-[11px] text-foreground/70"
												>
													{progressDetail}
												</p>
												<div className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
													{progressPct !== null ? (
														<div
															className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
															style={{ width: `${progressPct}%` }}
														/>
													) : (
														<div className="h-full w-2/5 animate-pulse rounded-full bg-primary/70 motion-reduce:animate-none" />
													)}
												</div>
											</div>
										) : (
											<p
												title={row.subtitle || undefined}
												className="mt-0.5 truncate text-[11px] text-foreground/70 tabular-nums"
											>
												{row.subtitleContent ?? row.subtitle}
											</p>
										)}
									</div>
									{!row.action ? (
										<Loader2
											aria-label={progressDetail}
											className="size-4 shrink-0 animate-spin text-primary"
										/>
									) : (
										<ProcessAction
											key={row.action.id}
											action={row.action.kind}
											stopping={row.action.stopping}
											disabled={row.action.disabled}
											detail={row.title}
											descriptionId={nameId}
											onConfirm={row.action.onConfirm}
										/>
									)}
								</div>
							</motion.div>
						)
					})}
				</AnimatePresence>
			</div>
			<AnimatePresence initial={false}>
				{stoppableIds.length > 1 && (
					<motion.div
						key="bulk-action"
						initial={{ height: 0, opacity: 0 }}
						animate={{ height: "auto", opacity: 1 }}
						exit={{ height: 0, opacity: 0 }}
						transition={ITEM_TRANSITION}
						className="overflow-hidden"
					>
						<div className="flex items-center gap-2 px-3 pb-1.5 before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
							<ProcessAction
								key={JSON.stringify(stoppableIds)}
								action="stopAll"
								detail={t("play.launchBar.runningProcessesTitle", {
									count: stoppableIds.length,
								})}
								stopping={isStoppingAll}
								disabled={disableStopAll}
								onConfirm={onStopAll}
							/>
						</div>
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	)
}
export default ProcessPopup
