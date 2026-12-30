import { useRouter } from "@tanstack/react-router"
import { Plus } from "lucide-react"
import { useTranslation } from "react-i18next"
import PlayActiveFilterChips from "@/features/play/components/PlayActiveFilterChips"
import { usePlayFilters } from "@/features/play/components/PlayFiltersContext"
import PlayViewPopover from "@/features/play/components/PlayViewPopover"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"

interface PlayToolbarProps {
	customTags?: readonly string[]
	onNewInstance: () => void
}

const PlayToolbar = ({ customTags = [], onNewInstance }: PlayToolbarProps) => {
	const { t } = useTranslation()
	const router = useRouter()
	const { state, actions } = usePlayFilters()

	const preloadNewInstance = () => {
		void router.preloadRoute({ to: "/instances/new" })
	}

	return (
		<div className="rounded-2xl border border-border bg-card p-2 @md:p-2.5">
			<div className="flex items-center gap-2">
				<SearchInput
					value={state.query}
					onChange={actions.setQuery}
					placeholder={t("play.searchPlaceholder")}
					clearLabel={t("play.toolbar.clearSearchAria")}
					inputClassName="h-8 border-border"
				/>
				<PlayViewPopover customTags={customTags} />

				<Button
					type="button"
					variant="default"
					size="sm"
					onClick={onNewInstance}
					onMouseEnter={preloadNewInstance}
					onFocus={preloadNewInstance}
					aria-label={t("play.newInstance")}
					className="h-8 shrink-0 gap-1.5 rounded-xl px-2.5 text-xs font-semibold active:scale-96 @sm:px-3"
				>
					<Plus className="h-3.5 w-3.5" />
					<span className="hidden @sm:inline">{t("play.newInstance")}</span>
				</Button>
			</div>

			<PlayActiveFilterChips customTags={customTags} />
		</div>
	)
}

export default PlayToolbar
