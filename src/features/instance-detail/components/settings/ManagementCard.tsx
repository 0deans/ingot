import { Link, useNavigate } from "@tanstack/react-router"
import { Copy, Loader2, PackageOpen, Trash2 } from "lucide-react"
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
			<h2 className="text-sm font-semibold text-foreground">
				{t("instanceSettings.management.title")}
			</h2>
			<p className="mt-0.5 text-xs text-muted-foreground">
				{t("instanceSettings.management.description")}
			</p>

			<div className="mt-4 flex flex-wrap items-center gap-2">
				<Link
					to="/instances/$instanceId/export"
					params={{ instanceId: instance.id }}
					className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-foreground/5 px-3 text-xs font-medium text-foreground transition-colors hover:bg-foreground/10"
				>
					<PackageOpen className="size-3.5" />
					<span>{t("instanceSettings.management.exportPack")}</span>
				</Link>

				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={duplicateMutation.isPending}
					aria-busy={duplicateMutation.isPending}
					onClick={handleDuplicate}
					className="h-8 justify-center overflow-hidden rounded-xl text-xs"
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
					className="h-8 rounded-xl text-xs"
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
