import { AlertTriangle, Loader2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { WorldDimension, WorldSummary } from "@/bindings"
import { useResetWorldDimension } from "@/features/worlds/api/worldsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import { toast } from "@/shared/ui/sonner"

export interface DimensionResetTarget {
	world: WorldSummary
	dimension: WorldDimension
}

interface DimensionResetDialogProps {
	target: DimensionResetTarget | null
	onOpenChange: (open: boolean) => void
}

const DimensionResetDialog = ({ target, onOpenChange }: DimensionResetDialogProps) => {
	const { t } = useTranslation()
	const resetMutation = useResetWorldDimension()

	const dimensionLabel =
		target?.dimension === "nether" ? t("worlds.dimensions.nether") : t("worlds.dimensions.theEnd")

	const handleConfirm = () => {
		if (!target) {
			return
		}
		resetMutation.mutate(
			{
				instanceId: target.world.instanceId,
				folderName: target.world.folderName,
				dimension: target.dimension,
			},
			{
				onSuccess: () => {
					toast.success(t("worlds.resetDialog.success", { dimension: dimensionLabel }))
					onOpenChange(false)
				},
				onError: (err) => {
					toast.error(t("worlds.resetDialog.error"), {
						description: getApiErrorMessage(err, t("worlds.resetDialog.error")),
					})
				},
			},
		)
	}

	return (
		<Dialog open={target !== null} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<AlertTriangle className="size-4 shrink-0 text-amber-400" />
						<span>{t("worlds.resetDialog.title", { dimension: dimensionLabel })}</span>
					</DialogTitle>
					<DialogDescription>
						{target
							? t("worlds.resetDialog.description", {
									dimension: dimensionLabel,
									world: target.world.displayName,
								})
							: ""}
					</DialogDescription>
				</DialogHeader>

				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={resetMutation.isPending}
						onClick={() => {
							onOpenChange(false)
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						variant="destructive"
						size="sm"
						disabled={resetMutation.isPending}
						onClick={handleConfirm}
						className="cursor-pointer rounded-xl text-xs"
					>
						{resetMutation.isPending ? (
							<Loader2 className="size-3.5 shrink-0 animate-spin" />
						) : null}
						<span>
							{resetMutation.isPending
								? t("worlds.resetDialog.resetting")
								: t("worlds.resetDialog.confirm")}
						</span>
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

export default DimensionResetDialog
