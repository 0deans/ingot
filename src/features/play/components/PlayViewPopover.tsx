import {
	ArrowDownAZ,
	Calendar,
	Clock,
	Cpu,
	Folder,
	LayoutGrid,
	RotateCcw,
	SlidersHorizontal,
	Tag,
	Timer,
	type LucideIcon,
} from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { usePlayFilters } from "@/features/play/components/PlayFiltersContext"
import {
	buildEngineOptions,
	buildTagOptions,
	FilterOptionButton,
	PopoverSection,
	TagSwatch,
} from "@/features/play/components/PlayToolbarPrimitives"
import type { GroupByOption, SortByOption } from "@/features/play/types"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover"

interface PlayViewPopoverProps {
	customTags: readonly string[]
}

const PlayViewPopover = ({ customTags }: PlayViewPopoverProps) => {
	const { t } = useTranslation()
	const { state, actions } = usePlayFilters()
	const isAndroid = isAndroidApp()

	const [open, setOpen] = useState(false)

	const groupByOptions: { value: GroupByOption; label: string; icon: LucideIcon }[] =
		useMemo(() => {
			const options: { value: GroupByOption; label: string; icon: LucideIcon }[] = [
				{ value: "group", label: t("play.groupBy.group"), icon: Folder },
				{ value: "none", label: t("play.groupBy.all"), icon: LayoutGrid },
				{ value: "tag", label: t("play.groupBy.tag"), icon: Tag },
				{ value: "engine", label: t("play.groupBy.engine"), icon: Cpu },
			]
			if (!isAndroid) {
				return options
			}
			return options.filter((option) => {
				return option.value !== "engine"
			})
		}, [isAndroid, t])

	const sortByOptions: { value: SortByOption; label: string; icon: LucideIcon }[] = useMemo(() => {
		return [
			{ value: "lastPlayed", label: t("play.sortBy.lastPlayed"), icon: Clock },
			{ value: "name", label: t("play.sortBy.name"), icon: ArrowDownAZ },
			{ value: "playtime", label: t("play.sortBy.playtime"), icon: Timer },
			{ value: "createdAt", label: t("play.sortBy.createdAt"), icon: Calendar },
		]
	}, [t])

	const engineOptions = useMemo(() => {
		return buildEngineOptions(t)
	}, [t])

	const tagOptions = useMemo(() => {
		return buildTagOptions(t, customTags)
	}, [customTags, t])

	const handleReset = () => {
		actions.resetFilters()
		setOpen(false)
	}

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-overlay-trigger="play-filters"
						aria-label={t("play.toolbar.filtersAndViewAria")}
						className={cn(
							"h-8 shrink-0 gap-1.5 rounded-xl border-border bg-background/80 px-2.5 text-xs font-medium text-foreground/85 hover:bg-foreground/8 dark:border-border dark:bg-background/80 dark:hover:bg-foreground/10",
							state.activeFilterCount > 0 &&
								"border-primary/40 bg-primary/10 text-primary hover:bg-primary/15 dark:border-primary/40 dark:bg-primary/10 dark:hover:bg-primary/15",
						)}
					>
						<SlidersHorizontal className="size-3.5 shrink-0" />
						<span className="hidden @md:inline">{t("play.toolbar.viewButton")}</span>
						{state.activeFilterCount > 0 ? (
							<span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/20 px-1 font-mono text-[10px] font-semibold text-primary">
								{state.activeFilterCount}
							</span>
						) : null}
					</Button>
				}
			/>
			<PopoverContent
				align="center"
				sideOffset={8}
				className="w-88 max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-popover/95 p-3 shadow-xl backdrop-blur-xl"
			>
				<div className="space-y-3">
					<PopoverSection label={t("play.toolbar.sortLabel")} bordered={false}>
						<div className="grid grid-cols-2 gap-1.5">
							{sortByOptions.map((option) => {
								const Icon = option.icon
								const isActive = state.sortBy === option.value
								return (
									<FilterOptionButton
										key={option.value}
										isActive={isActive}
										title={option.label}
										onClick={() => {
											actions.setSortBy(option.value)
										}}
									>
										<Icon
											className={cn(
												"size-3.5 shrink-0",
												isActive ? "text-primary" : "text-muted-foreground",
											)}
										/>
										<span className="truncate">{option.label}</span>
									</FilterOptionButton>
								)
							})}
						</div>
					</PopoverSection>

					<PopoverSection label={t("play.toolbar.groupLabel")}>
						<div className="grid grid-cols-2 gap-1.5">
							{groupByOptions.map((option) => {
								const Icon = option.icon
								const isActive = state.groupBy === option.value
								return (
									<FilterOptionButton
										key={option.value}
										isActive={isActive}
										title={option.label}
										onClick={() => {
											actions.setGroupBy(option.value)
										}}
									>
										<Icon
											className={cn(
												"size-3.5 shrink-0",
												isActive ? "text-primary" : "text-muted-foreground",
											)}
										/>
										<span className="truncate">{option.label}</span>
									</FilterOptionButton>
								)
							})}
						</div>
					</PopoverSection>

					<PopoverSection
						label={t("play.toolbar.tagLabel")}
						onReset={
							state.isTagFiltered
								? () => {
										actions.setTag("all")
									}
								: undefined
						}
					>
						<div className="flex flex-wrap gap-1.5">
							{tagOptions.map((option) => {
								return (
									<FilterOptionButton
										key={option.value}
										isActive={state.tag === option.value}
										title={option.label}
										className="inline-flex h-7 max-w-full shrink-0 px-2 whitespace-nowrap"
										onClick={() => {
											actions.setTag(option.value)
										}}
									>
										<TagSwatch option={option} />
										<span className="min-w-0 truncate">{option.label}</span>
									</FilterOptionButton>
								)
							})}
						</div>
					</PopoverSection>

					{!isAndroid ? (
						<PopoverSection
							label={t("play.toolbar.engineLabel")}
							onReset={
								state.isEngineFiltered
									? () => {
											actions.setEngine("all")
										}
									: undefined
							}
						>
							<div className="grid grid-cols-2 gap-1.5">
								{engineOptions.map((option) => {
									return (
										<FilterOptionButton
											key={option.value}
											isActive={state.engine === option.value}
											title={option.label}
											className="justify-center"
											onClick={() => {
												actions.setEngine(option.value)
											}}
										>
											<span className="truncate">{option.label}</span>
										</FilterOptionButton>
									)
								})}
							</div>
						</PopoverSection>
					) : null}

					{state.hasActiveFilters ? (
						<div className="border-t border-border/70 pt-2">
							<Button
								type="button"
								variant="outline"
								size="xs"
								onClick={handleReset}
								className="h-7 w-full gap-1.5 rounded-lg text-xs"
							>
								<RotateCcw className="size-3" />
								<span>{t("play.resetFilters")}</span>
							</Button>
						</div>
					) : null}
				</div>
			</PopoverContent>
		</Popover>
	)
}

export default PlayViewPopover
