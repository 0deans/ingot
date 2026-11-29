import { Loader2, RotateCcw, Save } from "lucide-react"
import { useTranslation } from "react-i18next"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { Button } from "@/shared/ui/button"

interface UnsavedChangesBarProps {
	show: boolean
	canSubmit: boolean
	isPending: boolean
	isDisabled: boolean
	onDiscard: () => void
}

const UnsavedChangesBar = ({
	show,
	canSubmit,
	isPending,
	isDisabled,
	onDiscard,
}: UnsavedChangesBarProps) => {
	const { t } = useTranslation()

	return (
		<AnimatedCollapse show={show} className="sticky bottom-3 z-20" innerClassName="p-1">
			<div className="ingot-glass-elevated flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-xs">
				<span className="font-medium text-foreground">
					{t("instanceSettings.unsavedChanges")}
				</span>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={isPending}
						onClick={onDiscard}
						className="h-8 rounded-xl text-xs"
					>
						<RotateCcw className="size-3.5" />
						<span>{t("common.discard")}</span>
					</Button>
					<Button
						type="submit"
						size="sm"
						disabled={!canSubmit || isPending || isDisabled}
						className="h-8 rounded-xl text-xs"
					>
						{isPending ? (
							<Loader2 className="size-3.5 animate-spin" />
						) : (
							<Save className="size-3.5" />
						)}
						<span>
							{isPending
								? t("common.saving")
								: t("common.saveChanges")}
						</span>
					</Button>
				</div>
			</div>
		</AnimatedCollapse>
	)
}

export default UnsavedChangesBar
