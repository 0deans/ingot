import { Loader2, Lock } from "lucide-react"
import { useState } from "react"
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
import { Input } from "@/shared/ui/input"

interface ElyPasswordDialogProps {
	open: boolean
	username: string
	isSubmitting: boolean
	onOpenChange: (open: boolean) => void
	onSubmit: (password: string) => void
}

const ElyPasswordDialog = ({
	open,
	username,
	isSubmitting,
	onOpenChange,
	onSubmit,
}: ElyPasswordDialogProps) => {
	const { t } = useTranslation()

	const [password, setPassword] = useState("")

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen) {
			setPassword("")
		}
		onOpenChange(nextOpen)
	}

	const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (password.length === 0 || isSubmitting) {
			return
		}
		onSubmit(password)
	}

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<Lock className="size-4 shrink-0 text-primary" />
						<span>{t("skins.elyPasswordDialog.title")}</span>
					</DialogTitle>
					<DialogDescription>
						{t("skins.elyPasswordDialog.description", { username })}
					</DialogDescription>
				</DialogHeader>

				<form onSubmit={handleSubmit} className="flex flex-col gap-4">
					<div className="flex flex-col gap-1.5">
						<span className="text-xs font-medium text-foreground">
							{t("skins.elyPasswordDialog.passwordLabel")}
						</span>
						<Input
							type="password"
							autoComplete="current-password"
							value={password}
							onChange={(event) => {
								setPassword(event.target.value)
							}}
							placeholder={t("skins.elyPasswordDialog.passwordPlaceholder")}
							className="h-9 rounded-xl text-xs"
						/>
					</div>

					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={isSubmitting}
							onClick={() => {
								handleOpenChange(false)
							}}
							className="cursor-pointer rounded-xl text-xs"
						>
							{t("common.cancel")}
						</Button>
						<Button
							type="submit"
							size="sm"
							disabled={password.length === 0 || isSubmitting}
							className="cursor-pointer rounded-xl text-xs"
						>
							{isSubmitting ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : null}
							<span>
								{isSubmitting
									? t("skins.elyPasswordDialog.submitting")
									: t("skins.elyPasswordDialog.confirm")}
							</span>
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}

export default ElyPasswordDialog
