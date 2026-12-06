import { useTranslation } from "react-i18next"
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

interface RemoveAddonDialogProps {
	name: string
	pending: boolean
	canChange: boolean
	error: Error | null
	close: () => void
	confirm: () => void
}

const RemoveAddonDialog = ({
	name,
	pending,
	canChange,
	error,
	close,
	confirm,
}: RemoveAddonDialogProps) => {
	const { t } = useTranslation()

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !pending) {
					close()
				}
			}}
		>
			<DialogContent
				className="max-h-[calc(100dvh-var(--ingot-titlebar-height,0px)-2rem)]"
				showCloseButton={false}
			>
				<DialogHeader>
					<DialogTitle className="leading-snug wrap-anywhere">
						{t("servers.addons.removeTitle", { defaultValue: "Remove {{name}}?", name })}
					</DialogTitle>
					<DialogDescription>
						{t("servers.addons.removeDescription", {
							defaultValue: "This removes the installed files from this server.",
						})}
					</DialogDescription>
				</DialogHeader>

				{error && (
					<p role="alert" className="text-sm wrap-anywhere text-destructive">
						{getApiErrorMessage(
							error,
							t("servers.addons.removeFailed", {
								defaultValue: "The add-on could not be removed.",
							}),
						)}
					</p>
				)}

				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						disabled={pending}
						onClick={close}
						className="min-h-11 pointer-fine:min-h-0"
					>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						variant="destructive"
						disabled={pending || !canChange}
						onClick={confirm}
						className="min-h-11 pointer-fine:min-h-0"
					>
						{pending ? t("common.loading") : t("servers.addons.remove", { defaultValue: "Remove" })}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

export default RemoveAddonDialog
