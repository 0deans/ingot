import type { TFunction } from "i18next"
import { Activity, Download, Gamepad2, Loader2, Server, Square, X } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import type { ServerCoreType } from "@/bindings"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import { useServerIcon } from "@/features/servers/api/serversApi"
import ServerIcon from "@/features/servers/components/ServerIcon"
import {
	resolveCenteredTitlebarPopoverStyle,
	type PopoverAnchorRect,
} from "@/features/shell/components/popovers/AccountSwitcherPopover"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"
import { type RunningProcess } from "@/shared/stores/useProcessStore"

const PORT_PLAYERS_REGEX = /^Port :(\d+) \((\d+)\/(\d+) Players\)$/
const PORT_STATUS_REGEX = /^Port :(\d+) \((\d+)\/(\d+)\)$/
const ITEM_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

const formatProcessAccountLabel = (account: string, t: TFunction): string => {
	const playersMatch = PORT_PLAYERS_REGEX.exec(account)
	if (playersMatch?.[1] && playersMatch[2] && playersMatch[3]) {
		return t("shell.processes.serverPortPlayers", {
			port: playersMatch[1],
			online: playersMatch[2],
			max: playersMatch[3],
		})
	}
	const statusMatch = PORT_STATUS_REGEX.exec(account)
	if (statusMatch?.[1] && statusMatch[2] && statusMatch[3]) {
		return t("shell.processes.serverPortStatus", {
			port: statusMatch[1],
			online: statusMatch[2],
			max: statusMatch[3],
		})
	}
	return account
}

interface ActiveProcessesPopoverProps {
	open: boolean
	anchorRect: PopoverAnchorRect | null
	processes: RunningProcess[]
	stoppingIds?: ReadonlySet<string>
	isStoppingAll?: boolean
	onClose: () => void
	onStopProcess: (id: string) => void
	onStopAll: () => void
}

const KIND_TILE_CLASS: Record<RunningProcess["kind"], string> = {
	instance:
		"border-emerald-600/25 bg-emerald-500/12 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
	server:
		"border-sky-600/25 bg-sky-500/12 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300",
	download: "border-primary/25 bg-primary/12 text-primary",
}

const KIND_ICON: Record<RunningProcess["kind"], typeof Gamepad2> = {
	instance: Gamepad2,
	server: Server,
	download: Download,
}

const KIND_LABEL_KEY: Record<
	RunningProcess["kind"],
	"shell.processes.instanceBadge" | "shell.processes.serverBadge" | "shell.processes.downloadBadge"
> = {
	instance: "shell.processes.instanceBadge",
	server: "shell.processes.serverBadge",
	download: "shell.processes.downloadBadge",
}

interface ServerProcessIconProps {
	serverId: string
	core: ServerCoreType
	kindLabel: string
}

const ServerProcessIcon = ({ serverId, core, kindLabel }: ServerProcessIconProps) => {
	const icon = useServerIcon(serverId)
	return (
		<span
			title={kindLabel}
			className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-foreground/6"
		>
			<ServerIcon core={core} src={icon.data} fallbackSize={18} />
			<span className="sr-only">{kindLabel}</span>
		</span>
	)
}

interface ProcessRowIconProps {
	process: RunningProcess
	kindLabel: string
}

const ProcessRowIcon = ({ process, kindLabel }: ProcessRowIconProps) => {
	if (process.kind === "server" && process.serverId && process.serverCore) {
		return (
			<ServerProcessIcon
				serverId={process.serverId}
				core={process.serverCore}
				kindLabel={kindLabel}
			/>
		)
	}
	if (process.kind === "instance" && process.loader) {
		return (
			<span
				title={kindLabel}
				className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-foreground/6"
			>
				<InstanceIcon icon={process.icon} loader={process.loader} size={18} />
				<span className="sr-only">{kindLabel}</span>
			</span>
		)
	}
	const KindIcon = KIND_ICON[process.kind]
	return (
		<span
			title={kindLabel}
			className={cn(
				"flex size-8 shrink-0 items-center justify-center rounded-lg border",
				KIND_TILE_CLASS[process.kind],
			)}
		>
			<KindIcon className="size-4" aria-hidden="true" />
			<span className="sr-only">{kindLabel}</span>
		</span>
	)
}

const ActiveProcessesPopover = ({
	open,
	anchorRect,
	processes,
	stoppingIds,
	isStoppingAll = false,
	onClose,
	onStopProcess,
	onStopAll,
}: ActiveProcessesPopoverProps) => {
	const { t } = useTranslation()

	useEffect(() => {
		if (!open) {
			return
		}
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				onClose()
			}
		}
		window.addEventListener("keydown", handleKeyDown)
		return () => {
			window.removeEventListener("keydown", handleKeyDown)
		}
	}, [open, onClose])

	const stoppableCount = processes.filter((proc) => {
		return !proc.isPendingInstall && !(proc.progress && proc.serverStatus === "starting")
	}).length
	const anchoredStyle = resolveCenteredTitlebarPopoverStyle(anchorRect, 384)
	const fallbackClass = anchoredStyle ? "" : "top-11 right-4"

	return (
		<AnimatePresence>
			{open ? (
				<div className="dialog-below-titlebar fixed inset-x-0 bottom-0 z-60">
					<motion.button
						type="button"
						aria-label={t("shell.processes.closeAria")}
						onClick={onClose}
						initial={{ opacity: 0 }}
						animate={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: 0.16 }}
						className="dialog-below-titlebar fixed inset-x-0 bottom-0 cursor-default bg-black/25"
					/>
					<motion.div
						role="dialog"
						aria-label={t("shell.processes.title")}
						style={anchoredStyle}
						initial={{ opacity: 0, y: -8, scale: 0.97 }}
						animate={{ opacity: 1, y: 0, scale: 1 }}
						exit={{ opacity: 0, y: -8, scale: 0.97 }}
						transition={{ duration: 0.16, ease: "easeOut" }}
						className={cn(
							"ingot-glass-elevated fixed z-60 flex w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl",
							fallbackClass,
						)}
					>
						<div className="flex items-center justify-between gap-2.5 border-b border-border px-3 py-2.5 sm:px-3.5">
							<div className="flex min-w-0 items-center gap-2">
								<Activity className="size-3.5 shrink-0 text-primary" />
								<span className="truncate text-[12.5px] font-semibold text-popover-foreground">
									{t("shell.processes.title")}
								</span>
								<span className="shrink-0 rounded-full bg-foreground/8 px-1.5 py-0.5 text-[10px] font-medium text-foreground/75">
									{processes.length}
								</span>
							</div>
							<div className="flex shrink-0 items-center gap-1.5">
								{stoppableCount > 1 ? (
									<button
										type="button"
										disabled={isStoppingAll || (stoppingIds !== undefined && stoppingIds.size > 0)}
										onClick={onStopAll}
										className="flex cursor-pointer items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-rose-600 transition-colors hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-60 dark:text-rose-300"
									>
										{isStoppingAll ? (
											<>
												<Loader2 className="size-3 animate-spin" />
												<span>{t("shell.processes.stopping")}</span>
											</>
										) : (
											t("shell.processes.stopAll")
										)}
									</button>
								) : null}
								<button
									type="button"
									onClick={onClose}
									aria-label={t("shell.processes.dismissAria")}
									className="shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground"
								>
									<X className="size-3.5" />
								</button>
							</div>
						</div>

						<div className="custom-scrollbar flex max-h-[min(60dvh,22rem)] flex-col gap-1.5 overflow-y-auto p-2">
							<AnimatePresence initial={false}>
								{processes.length === 0 ? (
									<motion.div
										key="empty"
										initial={{ opacity: 0, height: 0 }}
										animate={{ opacity: 1, height: "auto" }}
										exit={{ opacity: 0, height: 0 }}
										transition={ITEM_TRANSITION}
										className="overflow-hidden"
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
								{processes.map((proc) => {
									const isStopping =
										isStoppingAll ||
										proc.serverStatus === "stopping" ||
										Boolean(stoppingIds?.has(proc.id))
									const subtitleParts = [proc.engine]
									if (proc.serverStatus) {
										subtitleParts.push(t(`servers.status.${proc.serverStatus}`))
										if (proc.serverStatus === "running" && proc.uptime.length > 0) {
											subtitleParts.push(proc.uptime)
										}
									}
									const accountLabel = proc.account
										? formatProcessAccountLabel(proc.account, t)
										: ""
									const kindLabel = t(KIND_LABEL_KEY[proc.kind])
									const progress = proc.progress
									const progressPct =
										progress?.percentage !== null && progress?.percentage !== undefined
											? Math.min(100, Math.max(0, Math.round(progress.percentage)))
											: null
									const isLaunchRow = Boolean(proc.launchInstanceId)
									const isInstallRow = Boolean(proc.isPendingInstall)
									const isIndeterminateServerStart =
										Boolean(progress) && proc.serverStatus === "starting"
									const hideActionButton = isInstallRow || isIndeterminateServerStart
									const actionLabel = isLaunchRow
										? t("common.cancel", { defaultValue: "Cancel" })
										: t("shell.processes.stop")
									const stoppingLabel = isLaunchRow
										? t("common.cancelling", { defaultValue: "Cancelling…" })
										: t("shell.processes.stopping")
									const progressDetail = progress?.detail || progress?.phase || ""
									return (
										<motion.div
											key={proc.id}
											initial={{ opacity: 0, height: 0, scale: 0.98 }}
											animate={{ opacity: 1, height: "auto", scale: 1 }}
											exit={{ opacity: 0, height: 0, scale: 0.98 }}
											transition={ITEM_TRANSITION}
											className="overflow-hidden"
										>
											<div className="flex items-center gap-2.5 rounded-xl border border-border bg-foreground/4 p-2.5 transition-colors hover:bg-foreground/6">
												<ProcessRowIcon process={proc} kindLabel={kindLabel} />
												<div className="min-w-0 flex-1">
													<div className="flex items-center justify-between gap-2">
														<p
															title={proc.name}
															className="min-w-0 truncate text-[12.5px] font-medium text-popover-foreground"
														>
															{proc.name}
														</p>
														{progressPct !== null ? (
															<span className="shrink-0 font-mono text-[10.5px] font-medium text-foreground/75 tabular-nums">
																{progressPct}%
															</span>
														) : null}
													</div>
													{progress ? (
														<div className="mt-1 space-y-1.5">
															<p className="truncate text-[11px] text-foreground/70">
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
														<div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-foreground/70">
															<span className="truncate">{subtitleParts.join(" · ")}</span>
															{accountLabel.length > 0 ? (
																<>
																	<span aria-hidden="true">·</span>
																	<span className="truncate">{accountLabel}</span>
																</>
															) : null}
														</div>
													)}
												</div>
												{hideActionButton ? (
													<Loader2
														aria-label={progressDetail}
														className="size-4 shrink-0 animate-spin text-primary"
													/>
												) : (
													<button
														type="button"
														disabled={isStopping || proc.serverStatus === "starting"}
														onClick={() => {
															onStopProcess(proc.id)
														}}
														className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-rose-600/25 bg-rose-500/12 px-2 py-1 text-[11px] font-medium whitespace-nowrap text-rose-700 transition-colors hover:bg-rose-500/22 disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-500/25 dark:text-rose-300"
													>
														{isStopping ? (
															<>
																<Loader2 className="size-2.5 animate-spin" />
																<span>{stoppingLabel}</span>
															</>
														) : (
															<>
																<Square className="size-2.5 fill-current" />
																<span>{actionLabel}</span>
															</>
														)}
													</button>
												)}
											</div>
										</motion.div>
									)
								})}
							</AnimatePresence>
						</div>
					</motion.div>
				</div>
			) : null}
		</AnimatePresence>
	)
}

export default ActiveProcessesPopover
