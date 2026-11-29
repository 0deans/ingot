import { useTranslation } from "react-i18next"
import type { WorldSummary } from "@/bindings"
import WorldBackupsPanel from "@/features/instance-detail/components/worlds/WorldBackupsPanel"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"

interface WorldBackupsDialogProps {
	world: WorldSummary | null
	onOpenChange: (open: boolean) => void
}

const WorldBackupsDialog = ({ world, onOpenChange }: WorldBackupsDialogProps) => {
	const { t } = useTranslation()

	return (
		<Dialog open={world !== null} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[80vh] flex-col sm:max-w-lg">
				<DialogHeader className="shrink-0">
					<DialogTitle>{t("worlds.backupsDialog.title")}</DialogTitle>
					<DialogDescription>
						{world ? t("worlds.backupsDialog.description", { world: world.displayName }) : ""}
					</DialogDescription>
				</DialogHeader>

				{world ? (
					<div className="custom-scrollbar -mx-1 min-h-0 flex-1 scroll-fade-y overflow-x-hidden overflow-y-auto px-1 py-2 pr-2">
						<WorldBackupsPanel instanceId={world.instanceId} folderName={world.folderName} />
					</div>
				) : null}
			</DialogContent>
		</Dialog>
	)
}

export default WorldBackupsDialog
