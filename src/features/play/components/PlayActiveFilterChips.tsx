import { Cpu } from "lucide-react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { usePlayFilters } from "@/features/play/components/PlayFiltersContext"
import {
	ActiveFilterChip,
	buildEngineOptions,
	buildTagOptions,
	TagSwatch,
} from "@/features/play/components/PlayToolbarPrimitives"

interface PlayActiveFilterChipsProps {
	customTags: readonly string[]
}

const PlayActiveFilterChips = ({ customTags }: PlayActiveFilterChipsProps) => {
	const { t } = useTranslation()
	const { state, actions } = usePlayFilters()

	const engineOptions = useMemo(() => {
		return buildEngineOptions(t)
	}, [t])

	const tagOptions = useMemo(() => {
		return buildTagOptions(t, customTags)
	}, [customTags, t])

	if (!state.isEngineFiltered && !state.isTagFiltered) {
		return null
	}

	const selectedEngineOption = engineOptions.find((option) => {
		return option.value === state.engine
	})
	const engineLabel = selectedEngineOption?.label ?? state.engine

	const selectedTagOption = tagOptions.find((option) => {
		return option.value === state.tag
	})
	const tagLabel = selectedTagOption?.label ?? state.tag

	return (
		<div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
			{state.isEngineFiltered ? (
				<ActiveFilterChip
					ariaLabel={t("play.toolbar.clearEngineAria")}
					onClear={() => {
						actions.setEngine("all")
					}}
				>
					<Cpu className="size-3 shrink-0 text-primary" />
					<span className="truncate">{engineLabel}</span>
				</ActiveFilterChip>
			) : null}

			{state.isTagFiltered ? (
				<ActiveFilterChip
					ariaLabel={t("play.toolbar.clearTagAria")}
					onClear={() => {
						actions.setTag("all")
					}}
				>
					<TagSwatch option={selectedTagOption} />
					<span className="truncate">{tagLabel}</span>
				</ActiveFilterChip>
			) : null}
		</div>
	)
}

export default PlayActiveFilterChips
