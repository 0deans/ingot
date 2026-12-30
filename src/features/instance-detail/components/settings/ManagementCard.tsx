import { Link, useNavigate } from "@tanstack/react-router"
import { Copy, Loader2, PackageOpen, Trash2, Wrench } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig } from "@/bindings"
import { useDeleteInstance, useDuplicateInstance } from "@/features/play/api/instancesApi"
import DeleteInstanceDialog from "@/features/play/components/DeleteInstanceDialog"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedWidth from "@/shared/components/motion/AnimatedWidth"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface ManagementCardProps {
	instance: InstanceConfig
	isRunning: boolean
}

const SWAP_TRANSITION: Transition = { duration: 0.16, ease: SMOOTH_EASE }

const ManagementCard = ({ instance, isRunning }: ManagementCardProps) => {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const duplicateMutation = useDuplicateInstance()
	const deleteMutation = useDeleteInstance()

	const [confirmDelete, setConfirmDelete] = useState(false)

	const handleDuplicate = () => {
		duplicateMutation.mutate(
			{
				instanceId: instance.id,
				name: t("play.contextMenu.copySuffix", { name: instance.name }),
				includeWorlds: true,
			},
			{
				onSuccess: () => {
					toast.success(t("instanceDetail.duplicateSuccess"))
				},
				onError: (err) => {
					toast.error(t("instanceDetail.duplicateError"), {
						description: getApiErrorMessage(err, t("instanceDetail.duplicateError")),
					})
				},
			},
		)
	}

	const handleDelete = () => {
		deleteMutation.mutate(instance.id, {
			onSuccess: () => {
				setConfirmDelete(false)
				void navigate({ to: "/" })
			},
			onError: (err) => {
				toast.error(t("instanceDetail.deleteError"), {
					description: getApiErrorMessage(err, t("instanceDetail.deleteError")),
				})
			},
		})
	}

	return (
		<section className="rounded-2xl border border-border bg-card p-4 @md:p-5">
			<div className="min-w-0">
				<div className="flex min-w-0 items-center gap-2.5">
					<div className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-primary">
						<Wrench className="size-4" />
					</div>
					<h2 className="min-w-0 text-sm font-semibold text-foreground">
						{t("instanceSettings.management.title")}
					</h2>
				</div>
				<p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
					{t("instanceSettings.management.description")}
				</p>
			</div>

			<div className="mt-4 grid grid-cols-1 gap-2 @sm:flex @sm:flex-wrap @sm:items-center">
				<Link
					to="/instances/$instanceId/export"
					params={{ instanceId: instance.id }}
					className="inline-flex h-8 w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border bg-foreground/5 px-3 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-foreground/10 @sm:w-auto"
				>
					<PackageOpen className="size-3.5 shrink-0" />
					<span>{t("instanceSettings.management.exportPack")}</span>
				</Link>

				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={duplicateMutation.isPending}
					aria-busy={duplicateMutation.isPending}
					onClick={handleDuplicate}
					className="h-8 w-full justify-center overflow-hidden rounded-xl text-xs @sm:w-auto"
				>
					<AnimatedWidth>
						<AnimatePresence mode="wait" initial={false}>
							{duplicateMutation.isPending ? (
								<motion.span
									key="duplicating"
									initial={{ opacity: 0, y: 6 }}
									animate={{ opacity: 1, y: 0 }}
									exit={{ opacity: 0, y: -6 }}
									transition={SWAP_TRANSITION}
									className="inline-flex items-center gap-1.5"
								>
									<Loader2 className="size-3.5 animate-spin" />
									<span>{t("instanceDetail.duplicating")}</span>
								</motion.span>
							) : (
								<motion.span
									key="duplicate"
									initial={{ opacity: 0, y: 6 }}
									animate={{ opacity: 1, y: 0 }}
									exit={{ opacity: 0, y: -6 }}
									transition={SWAP_TRANSITION}
									className="inline-flex items-center gap-1.5"
								>
									<Copy className="size-3.5" />
									<span>{t("play.contextMenu.duplicate")}</span>
								</motion.span>
							)}
						</AnimatePresence>
					</AnimatedWidth>
				</Button>

				<Button
					type="button"
					variant="destructive"
					size="sm"
					disabled={isRunning || deleteMutation.isPending}
					onClick={() => {
						setConfirmDelete(true)
					}}
					className="h-8 w-full justify-center rounded-xl text-xs @sm:w-auto"
				>
					<Trash2 className="size-3.5" />
					<span>{t("common.delete")}</span>
				</Button>
			</div>

			<DeleteInstanceDialog
				instance={instance}
				open={confirmDelete}
				isPending={deleteMutation.isPending}
				onOpenChange={setConfirmDelete}
				onConfirm={handleDelete}
			/>
		</section>
	)
}

export default ManagementCard
