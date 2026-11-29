import { useRouter } from "@tanstack/react-router"
import { Plus, Search, X } from "lucide-react"
import type { ChangeEvent } from "react"
import { useTranslation } from "react-i18next"
import PlayActiveFilterChips from "@/features/play/components/PlayActiveFilterChips"
import { usePlayFilters } from "@/features/play/components/PlayFiltersContext"
import PlayViewPopover from "@/features/play/components/PlayViewPopover"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"

interface PlayToolbarProps {
	customTags?: readonly string[]
	onNewInstance: () => void
}

const PlayToolbar = ({ customTags = [], onNewInstance }: PlayToolbarProps) => {
	const { t } = useTranslation()
	const router = useRouter()
	const { state, actions } = usePlayFilters()

	const handleQueryInputChange = (e: ChangeEvent<HTMLInputElement>) => {
		actions.setQuery(e.target.value)
	}

	const handleClearQuery = () => {
		actions.setQuery("")
	}

	const preloadNewInstance = () => {
		void router.preloadRoute({ to: "/instances/new" })
	}

	return (
		<div className="rounded-2xl border border-border bg-card/65 p-2 backdrop-blur-md @md:p-2.5">
			<div className="flex items-center gap-2">
				<div className="relative min-w-0 flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						type="text"
						value={state.query}
						onChange={handleQueryInputChange}
						placeholder={t("play.searchPlaceholder")}
						className="h-8 rounded-xl border-border bg-background/80 pr-7 pl-8 text-xs md:text-xs"
					/>
					{state.hasQuery ? (
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label={t("play.toolbar.clearSearchAria")}
							onClick={handleClearQuery}
							className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
						>
							<X className="h-3.5 w-3.5" />
						</Button>
					) : null}
				</div>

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
