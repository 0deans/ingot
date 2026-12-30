import { Activity, Download, Gamepad2, Server } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"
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
import { formatProcessPhase } from "@/shared/i18n/domainLabels"
import { cn } from "@/shared/lib/utils"
import { type RunningProcess } from "@/shared/stores/useProcessStore"
import ProcessPopup, { processPopupClassName, type ProcessPopupRow } from "./ProcessPopup"

const formatProcessAccountLabel = (process: RunningProcess): string => {
	if (process.kind !== "server") {
		return process.account
	}
	return process.playersLabel ?? process.account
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

	const rows = processes.map((proc): ProcessPopupRow => {
		const isStopping =
			isStoppingAll || proc.serverStatus === "stopping" || Boolean(stoppingIds?.has(proc.id))
		const subtitleParts = [proc.engine]
		if (proc.serverStatus) {
			subtitleParts.push(t(`servers.status.${proc.serverStatus}`))
			if (proc.serverStatus === "running" && proc.uptime.length > 0) {
				subtitleParts.push(proc.uptime)
			}
		}
		const accountLabel = formatProcessAccountLabel(proc)
		const subtitle =
			subtitleParts.length === 0
				? ""
				: subtitleParts.reduce((acc, part) => {
						return t("common.metaPair", { first: acc, second: part })
					})
		const kindLabel = t(KIND_LABEL_KEY[proc.kind])
		const progress = proc.progress
		const progressPct =
			progress?.percentage !== null && progress?.percentage !== undefined
				? Math.min(100, Math.max(0, Math.round(progress.percentage)))
				: null
		const isLaunchRow = Boolean(proc.launchInstanceId)
		const isInstallRow = Boolean(proc.isPendingInstall)
		const isIndeterminateServerStart = Boolean(progress) && proc.serverStatus === "starting"
		const hideActionButton = isInstallRow || isIndeterminateServerStart
		const progressDetail =
			progress?.detail || (progress?.phase ? formatProcessPhase(progress.phase, t) : "")
		const fullSubtitle =
			subtitle.length > 0 && accountLabel.length > 0
				? t("common.metaPair", { first: subtitle, second: accountLabel })
				: subtitle || accountLabel

		const action: ProcessPopupRow["action"] = hideActionButton
			? undefined
			: {
					id: proc.launchInstanceId ?? proc.id,
					kind: isLaunchRow ? "cancel" : "stop",
					stopping: isStopping,
					disabled: proc.serverStatus === "starting",
					onConfirm: () => {
						onStopProcess(proc.id)
					},
				}
		return {
			id: proc.id,
			icon: <ProcessRowIcon process={proc} kindLabel={kindLabel} />,
			title: proc.name,
			subtitle: fullSubtitle,
			subtitleContent: (
				<>
					{subtitle.length > 0 ? <span>{subtitle}</span> : null}
					{subtitle.length > 0 && accountLabel.length > 0 ? (
						<span aria-hidden="true"> · </span>
					) : null}
					{accountLabel.length > 0 ? <span>{accountLabel}</span> : null}
				</>
			),
			progress: progress ? { detail: progressDetail, percentage: progressPct } : undefined,
			action,
		}
	})
	const anchoredStyle = resolveCenteredTitlebarPopoverStyle(anchorRect, 432)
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
						className={cn("ingot-glass-elevated fixed z-60", processPopupClassName, fallbackClass)}
					>
						<ProcessPopup
							title={t("shell.processes.shortTitle")}
							icon={Activity}
							rows={rows}
							isStoppingAll={isStoppingAll}
							disableStopAll={Boolean(stoppingIds?.size)}
							onClose={onClose}
							onStopAll={onStopAll}
						/>
					</motion.div>
				</div>
			) : null}
		</AnimatePresence>
	)
}

export default ActiveProcessesPopover
