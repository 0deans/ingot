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
		<AnimatedCollapse
			show={show}
			className="sticky -bottom-4 z-20 -mx-1 -mb-4 w-auto md:-bottom-5 md:-mb-5"
			innerClassName="bg-linear-to-t from-background from-75% to-transparent px-1 pt-3 pb-4 md:pb-5"
		>
			<div className="flex flex-col gap-2.5 rounded-2xl border border-primary/35 bg-[color-mix(in_oklab,var(--background)_88%,var(--primary)_12%)] px-3.5 py-2.5 text-xs shadow-xl @xl:flex-row @xl:items-center @xl:justify-between">
				<span className="min-w-0 font-medium text-foreground">
					{t("instanceSettings.unsavedChanges")}
				</span>
				<div className="flex flex-wrap gap-2 @xl:flex-nowrap">
					<Button
						type="button"
						variant="secondary"
						size="sm"
						disabled={isPending}
						onClick={onDiscard}
						className="h-8 min-w-fit flex-1 rounded-xl border-border bg-secondary px-3 text-xs hover:bg-secondary/80 @xl:flex-none"
					>
						<RotateCcw className="size-3.5" />
						<span>{t("common.discard")}</span>
					</Button>
					<Button
						type="submit"
						size="sm"
						disabled={!canSubmit || isPending || isDisabled}
						className="h-8 min-w-fit flex-1 rounded-xl px-3 text-xs @xl:flex-none"
					>
						{isPending ? (
							<Loader2 className="size-3.5 animate-spin" />
						) : (
							<Save className="size-3.5" />
						)}
						<span>{isPending ? t("common.saving") : t("common.saveChanges")}</span>
					</Button>
				</div>
			</div>
		</AnimatedCollapse>
	)
}

export default UnsavedChangesBar
