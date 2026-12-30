import { Gamepad2, Square } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { RunningInstanceSummary } from "@/bindings"
import ProcessAction from "@/features/shell/components/popovers/ProcessAction"
import ProcessPopup, {
	processPopupClassName,
	type ProcessPopupRow,
} from "@/features/shell/components/popovers/ProcessPopup"
import { formatNumber, formatTime } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover"

interface MobileStopControlProps {
	instanceName: string
	processes: readonly RunningInstanceSummary[]
	stopping: boolean
	onStop: (pid: number) => void
	onStopAll: () => void
}

const processKey = ({ pid, startedAt }: RunningInstanceSummary) => {
	return `${pid}-${startedAt}`
}

const MobileStopControl = ({
	instanceName,
	processes,
	stopping,
	onStop,
	onStopAll,
}: MobileStopControlProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const [open, setOpen] = useState(false)
	const first = processes[0]
	if (!first) {
		return null
	}
	if (processes.length === 1) {
		return (
			<ProcessAction
				key={processKey(first)}
				placement="strip"
				action="stop"
				detail={instanceName}
				stopping={stopping}
				onConfirm={() => {
					onStop(first.pid)
				}}
			/>
		)
	}
	const count = processes.length
	const close = () => {
		setOpen(false)
	}
	const rows = processes.map((proc, index): ProcessPopupRow => {
		const startMs = proc.startedAt < 1_000_000_000_000 ? proc.startedAt * 1000 : proc.startedAt
		const id = processKey(proc)
		return {
			id,
			title: t("common.pidLabel", { pid: proc.pid }),
			subtitle: formatTime(startMs, locale, { timeStyle: "medium" }),
			icon: (
				<span
					aria-hidden="true"
					className="grid size-8 place-items-center rounded-lg bg-primary/15 text-xs font-semibold text-primary tabular-nums"
				>
					#{formatNumber(index + 1, locale)}
				</span>
			),
			action: {
				id,
				kind: "stop",
				stopping: false,
				disabled: stopping,
				onConfirm: () => {
					close()
					onStop(proc.pid)
				},
			},
		}
	})
	const manageLabel = t("play.launchBar.manageProcessesAria")
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				aria-label={manageLabel}
				title={manageLabel}
				className="relative inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-rose-500/20 bg-rose-500/10 px-2 text-xs font-semibold text-rose-700 tabular-nums outline-none after:absolute after:-inset-1.5 hover:bg-rose-500/20 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-rose-500/20 motion-safe:transition-colors dark:text-rose-300"
			>
				<Square aria-hidden="true" className="size-3 fill-current" />
				{formatNumber(count, locale)}
			</PopoverTrigger>
			<PopoverContent
				side="top"
				align="end"
				sideOffset={10}
				aria-label={instanceName}
				className={processPopupClassName}
			>
				<ProcessPopup
					title={instanceName}
					icon={Gamepad2}
					rows={rows}
					isStoppingAll={stopping}
					disableStopAll={stopping}
					onClose={close}
					onStopAll={() => {
						close()
						onStopAll()
					}}
				/>
			</PopoverContent>
		</Popover>
	)
}
export default MobileStopControl
