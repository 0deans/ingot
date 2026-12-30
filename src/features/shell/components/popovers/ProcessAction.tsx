import { Check, Layers, Loader2, Square, X } from "lucide-react"
import { useIsPresent } from "motion/react"
import { useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "@/shared/lib/utils"

interface ProcessActionProps {
	action: "stop" | "cancel" | "stopAll"
	detail: string
	descriptionId?: string
	stopping: boolean
	disabled?: boolean
	placement?: "row" | "strip"
	onConfirm: () => void
}

const ProcessAction = ({
	action,
	detail,
	descriptionId,
	stopping,
	disabled = false,
	placement = "row",
	onConfirm,
}: ProcessActionProps) => {
	const { t } = useTranslation()
	const present = useIsPresent()

	const trigger = useRef<HTMLButtonElement>(null)
	const dismiss = useRef<HTMLButtonElement>(null)

	const [requested, setRequested] = useState(false)
	const unavailable = disabled || stopping || !present
	const confirming = requested && !unavailable

	useLayoutEffect(() => {
		if (confirming) {
			dismiss.current?.focus({ preventScroll: true })
		}
	}, [confirming])

	const cancel = () => {
		setRequested(false)
		trigger.current?.focus({ preventScroll: true })
	}

	const strip = placement === "strip"
	const bulk = action === "stopAll"
	const launching = action === "cancel"
	const actionLabel = launching ? t("common.cancel") : t(`shell.processes.${action}`)
	const confirmLabel = launching ? t("common.confirm") : actionLabel
	const busyLabel = launching ? t("common.cancelling") : t("shell.processes.stopping")
	const label = stopping ? busyLabel : actionLabel
	const prompts = {
		stop: t("play.contextMenu.stopProcess"),
		cancel: t("play.contextMenu.cancelLaunch"),
		stopAll: t("shell.processes.stopAll"),
	}
	const Icon = launching ? X : Square

	return (
		<>
			<button
				ref={trigger}
				type="button"
				disabled={unavailable}
				tabIndex={confirming ? -1 : 0}
				aria-hidden={confirming}
				aria-label={label}
				aria-describedby={descriptionId}
				title={bulk ? label : t("common.metaPair", { first: label, second: detail })}
				onClick={() => {
					setRequested(true)
				}}
				className={cn(
					"flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg text-rose-700 transition-[color,background-color,opacity] hover:bg-rose-500/25 focus-visible:bg-rose-500/25 disabled:cursor-not-allowed motion-reduce:transition-none dark:text-rose-300",
					bulk
						? "h-7 gap-1.5 px-2 text-[11px] font-medium whitespace-nowrap hover:bg-rose-500/10"
						: "size-8 bg-rose-500/10 after:absolute",
					!bulk && !strip && "after:inset-0",
					strip && "relative rounded-xl border border-rose-500/20 after:-inset-1.5",
					(unavailable || (bulk && confirming)) && "opacity-60",
				)}
			>
				{stopping && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
				{bulk && !stopping && <Layers aria-hidden="true" className="size-3.5" />}
				{bulk && label}
				{!bulk && !stopping && (
					<Icon aria-hidden="true" className={launching ? "size-4" : "size-3 fill-current"} />
				)}
			</button>
			<div
				role="group"
				aria-label={prompts[action]}
				aria-describedby={descriptionId}
				aria-hidden={!confirming}
				inert={!confirming}
				onBlur={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget)) {
						setRequested(false)
					}
				}}
				onKeyDown={(event) => {
					if (event.key === "Escape") {
						event.stopPropagation()
						cancel()
					}
				}}
				className={cn(
					"@container absolute inset-0 z-10 flex items-center justify-center transition-[opacity,backdrop-filter] duration-200 ease-out motion-reduce:transition-none",
					bulk
						? "row-start-2 row-end-4 bg-popover/75"
						: "rounded-[inherit] bg-popover/80 ring-1 ring-rose-400/25 ring-inset",
					strip && "bg-popover",
					confirming
						? "opacity-100 backdrop-blur-[5px]"
						: "pointer-events-none opacity-0 backdrop-blur-none",
				)}
			>
				<div
					className={cn(
						"flex transition-[translate,scale,opacity] duration-200 ease-out motion-reduce:transition-none",
						bulk
							? "w-fit max-w-full flex-col gap-3 px-4"
							: "w-full items-center gap-1.5 px-2 @[23rem]:gap-2.5 @[23rem]:px-2.5",
						strip && "px-3.5",
						confirming ? "translate-y-0 scale-100 opacity-100" : "translate-y-1 scale-95 opacity-0",
					)}
				>
					<div
						className={cn(
							"flex min-w-0 items-center gap-2.5",
							bulk ? "max-w-full" : "flex-1",
							action === "stop" && !strip && "pl-11 @[23rem]:pl-10.5",
						)}
					>
						{action !== "stop" && (
							<span
								className={cn(
									"flex shrink-0 items-center justify-center rounded-lg border border-rose-500/20 bg-rose-500/10 text-rose-700 dark:text-rose-300",
									bulk ? "size-9" : "hidden size-8 @[23rem]:flex",
								)}
							>
								{bulk ? <Layers className="size-4" /> : <X className="size-4" />}
							</span>
						)}
						<div className="min-w-0">
							<p
								title={`${prompts[action]}?`}
								className={cn(
									"truncate font-semibold text-popover-foreground",
									bulk ? "text-sm" : "text-xs leading-3.75 @[23rem]:text-[12.5px]",
								)}
							>
								{action === "stop" && <span className="@[23rem]:hidden">{actionLabel}?</span>}
								<span className={cn(action === "stop" && "hidden @[23rem]:inline")}>
									{prompts[action]}?
								</span>
							</p>
							<p
								aria-hidden={!bulk}
								title={detail}
								className="mt-0.5 truncate text-[11px] text-foreground/70"
							>
								{detail}
							</p>
						</div>
					</div>
					<div className={cn("flex items-center gap-1.5", bulk ? "max-w-full" : "max-w-[52%]")}>
						<button
							ref={dismiss}
							type="button"
							aria-label={t("common.cancel")}
							title={t("common.cancel")}
							onClick={cancel}
							className={cn(
								"flex h-8 cursor-pointer items-center justify-center rounded-lg bg-foreground/8 text-[11px] font-medium text-foreground transition-colors hover:bg-foreground/15 focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none",
								bulk ? "min-w-0 grow px-3" : "w-8 shrink-0",
							)}
						>
							{bulk ? (
								<span className="truncate">{t("common.cancel")}</span>
							) : (
								<X className="size-3.5" />
							)}
						</button>
						<button
							type="button"
							aria-describedby={descriptionId}
							onClick={() => {
								if (confirming) {
									cancel()
									onConfirm()
								}
							}}
							title={confirmLabel}
							className={cn(
								"flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg bg-rose-500/20 text-[11px] font-semibold text-rose-800 transition-colors hover:bg-rose-500/30 dark:text-rose-200",
								bulk
									? "grow justify-center px-2.5"
									: "gap-1 px-1.5 @xs:gap-1.5 @xs:px-2 @[23rem]:px-2.5",
							)}
						>
							{launching ? (
								<Check aria-hidden="true" className="hidden size-3.5 shrink-0 @[23rem]:block" />
							) : (
								<Square aria-hidden="true" className="size-3 shrink-0 fill-current" />
							)}
							<span className="truncate">{confirmLabel}</span>
						</button>
					</div>
				</div>
			</div>
		</>
	)
}

export default ProcessAction
