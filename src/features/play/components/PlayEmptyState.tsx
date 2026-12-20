import { Search } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { Button } from "@/shared/ui/button"

interface PlayEmptyStateProps {
	hasActiveFilters: boolean
	onResetFilters: () => void
	onNewInstance: () => void
	onImportInstance?: () => void
}

const SECTION_TRANSITION: Transition = { duration: 0.18, ease: SMOOTH_EASE }

const PlayEmptyState = ({
	hasActiveFilters,
	onResetFilters,
	onNewInstance,
	onImportInstance,
}: PlayEmptyStateProps) => {
	const { t } = useTranslation()

	return (
		<motion.div
			key="play-empty"
			layout="position"
			initial={{ opacity: 0, scale: 0.98 }}
			animate={{ opacity: 1, scale: 1 }}
			exit={{ opacity: 0, scale: 0.98 }}
			transition={SECTION_TRANSITION}
			className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card/40 py-12 text-center"
		>
			<Search className="h-5 w-5 text-muted-foreground" />
			<p className="text-xs font-semibold text-foreground">
				{hasActiveFilters ? t("play.noMatchesTitle") : t("play.empty.title")}
			</p>
			<p className="text-[11px] text-muted-foreground">
				{hasActiveFilters ? t("play.noMatchesDescription") : t("play.empty.subtitle")}
			</p>
			{hasActiveFilters ? (
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={onResetFilters}
					className="mt-1 h-8 rounded-xl text-xs"
				>
					{t("play.resetFilters")}
				</Button>
			) : (
				<div className="mt-2 flex flex-wrap items-center justify-center gap-2">
					<Button
						type="button"
						size="sm"
						onClick={onNewInstance}
						className="h-8 rounded-xl px-3.5 text-xs"
					>
						{t("play.empty.createAction")}
					</Button>
					{onImportInstance ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={onImportInstance}
							className="h-8 rounded-xl px-3.5 text-xs"
						>
							{t("play.empty.importAction")}
						</Button>
					) : null}
				</div>
			)}
		</motion.div>
	)
}

export default PlayEmptyState
