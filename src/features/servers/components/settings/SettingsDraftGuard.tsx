import { useBlocker } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"

interface SettingsDraftGuardProps {
	dirty: boolean
	saving: boolean
}

const SettingsDraftGuard = ({ dirty, saving }: SettingsDraftGuardProps) => {
	const { t } = useTranslation()
	const blocker = useBlocker({
		shouldBlockFn: () => {
			return dirty
		},
		withResolver: true,
		enableBeforeUnload: dirty,
	})

	if (blocker.status !== "blocked") {
		return null
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					blocker.reset()
				}
			}}
		>
			<DialogContent showCloseButton={false} className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("servers.settings.unsavedTitle")}</DialogTitle>
					<DialogDescription>{t("servers.settings.unsavedDescription")}</DialogDescription>
				</DialogHeader>

				<DialogFooter>
					<Button variant="outline" onClick={blocker.reset}>
						{t("servers.settings.keepEditing")}
					</Button>
					<Button variant="destructive" disabled={saving} onClick={blocker.proceed}>
						{t("servers.settings.discardAndLeave")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

export default SettingsDraftGuard
