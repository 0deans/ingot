import { Loader2, Trash2 } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig } from "@/bindings"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import AnimatedWidth from "@/shared/components/motion/AnimatedWidth"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"

interface DeleteInstanceDialogProps {
	instance: InstanceConfig | null
	open: boolean
	isPending: boolean
	onOpenChange: (open: boolean) => void
	onConfirm: () => void
}

const SWAP_TRANSITION: Transition = { duration: 0.16, ease: SMOOTH_EASE }

const DeleteInstanceDialog = ({
	instance,
	open,
	isPending,
	onOpenChange,
	onConfirm,
}: DeleteInstanceDialogProps) => {
	const { t } = useTranslation()

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen && isPending) {
			return
		}
		onOpenChange(nextOpen)
	}

	const loaderLabel = instance ? formatLoaderLabel(instance.loader, t) : ""

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent
				showCloseButton={!isPending}
				className="ingot-glass-elevated grid-cols-1 gap-4 overflow-x-hidden rounded-2xl border border-border/80 p-4 text-foreground shadow-2xl sm:max-w-md sm:gap-5 sm:p-5"
			>
				<DialogHeader className="min-w-0 flex-row items-start gap-3 pr-7 text-left sm:gap-3.5">
					<div className="flex size-10 shrink-0 items-center justify-center rounded-2xl border border-rose-500/25 bg-rose-500/12 text-rose-500 sm:size-11">
						<Trash2 className="size-5" />
					</div>
					<div className="min-w-0 flex-1 space-y-1">
						<DialogTitle className="text-base font-semibold tracking-tight text-foreground">
							{t("play.deleteModal.title")}
						</DialogTitle>
						<DialogDescription className="text-xs leading-relaxed wrap-break-word text-muted-foreground">
							{t("play.deleteModal.description")}
						</DialogDescription>
					</div>
				</DialogHeader>

				{instance ? (
					<div className="flex min-w-0 items-center gap-3 rounded-xl border border-border/80 bg-background/55 px-3 py-2.5 sm:px-3.5">
						<div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-foreground/5">
							<InstanceIcon icon={instance.icon} loader={instance.loader} size={22} />
						</div>
						<div className="min-w-0 flex-1">
							<p className="truncate text-xs font-semibold text-foreground">{instance.name}</p>
							<p className="truncate text-[11px] text-muted-foreground">
								{t("common.metaPair", { first: loaderLabel, second: instance.gameVersion })}
							</p>
						</div>
					</div>
				) : null}

				<div className="flex min-w-0 flex-col-reverse gap-2 sm:flex-row sm:justify-end">
					<Button
						type="button"
						variant="outline"
						disabled={isPending}
						onClick={() => {
							onOpenChange(false)
						}}
						className="h-9 rounded-xl px-4 text-xs font-medium"
					>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						variant="destructive"
						disabled={isPending}
						aria-busy={isPending}
						onClick={onConfirm}
						className="h-9 justify-center overflow-hidden rounded-xl bg-rose-500 px-4 text-xs font-semibold text-white hover:bg-rose-500/90"
					>
						<AnimatedWidth>
							<AnimatePresence mode="wait" initial={false}>
								{isPending ? (
									<motion.span
										key="deleting"
										initial={{ opacity: 0, y: 6 }}
										animate={{ opacity: 1, y: 0 }}
										exit={{ opacity: 0, y: -6 }}
										transition={SWAP_TRANSITION}
										className="inline-flex items-center gap-1.5"
									>
										<Loader2 className="size-3.5 animate-spin" />
										<span>{t("play.deleteModal.deleting")}</span>
									</motion.span>
								) : (
									<motion.span
										key="delete"
										initial={{ opacity: 0, y: 6 }}
										animate={{ opacity: 1, y: 0 }}
										exit={{ opacity: 0, y: -6 }}
										transition={SWAP_TRANSITION}
										className="inline-flex items-center gap-1.5"
									>
										<Trash2 className="size-3.5" />
										<span>{t("play.deleteModal.confirmAction")}</span>
									</motion.span>
								)}
							</AnimatePresence>
						</AnimatedWidth>
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	)
}

export default DeleteInstanceDialog
