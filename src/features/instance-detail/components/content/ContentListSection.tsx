import { useVirtualizer } from "@tanstack/react-virtual"
import { Loader2, Package } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import ContentItemRow from "@/features/instance-detail/components/content/ContentItemRow"
import {
	getCategoryEmptyCopy,
	VIRTUALIZATION_THRESHOLD,
} from "@/features/instance-detail/components/content/contentModel"
import { useInstanceContentContext } from "@/features/instance-detail/components/content/InstanceContentContext"
import { useListScrollMargin } from "@/features/instance-detail/components/content/useListScrollMargin"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { useMainScrollContainer } from "@/shared/contexts/MainScrollContainerContext"
import { Button } from "@/shared/ui/button"

const ContentListEmptyState = () => {
	const { t } = useTranslation()
	const { scope, list, filters } = useInstanceContentContext()

	const categoryCopy = getCategoryEmptyCopy(t, scope.category)
	const isFilteredEmpty = list.totalItemCount > 0
	const emptyTitle = isFilteredEmpty
		? t("instanceDetail.content.emptyFilteredTitle", {
				category: categoryCopy.label.toLowerCase(),
			})
		: categoryCopy.title
	const emptyDescription = isFilteredEmpty
		? t(
				"instanceDetail.content.emptyFilteredDescription")
		: categoryCopy.description

	return (
		<div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-card p-10 text-center">
			<Package className="size-8 text-muted-foreground/60" />
			<p className="text-sm font-medium text-foreground">{emptyTitle}</p>
			<p className="text-xs text-muted-foreground">{emptyDescription}</p>
			{isFilteredEmpty ? (
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={filters.resetFilters}
					className="mt-1 h-8 rounded-xl px-3.5 text-xs"
				>
					{t("instanceDetail.content.resetFilters")}
				</Button>
			) : null}
		</div>
	)
}

interface ContentListItemsProps {
	headerStackEl: HTMLDivElement | null
}

const ContentListItems = ({ headerStackEl }: ContentListItemsProps) => {
	const scrollContainerEl = useMainScrollContainer()
	const { list, selection } = useInstanceContentContext()

	const [listContainerEl, setListContainerEl] = useState<HTMLDivElement | null>(null)

	const { filteredItems } = list
	const shouldVirtualize = filteredItems.length > VIRTUALIZATION_THRESHOLD
	const useVirtualizedList = shouldVirtualize && scrollContainerEl !== null
	const hasSelection = selection.selectedFiles.size > 0

	const scrollMargin = useListScrollMargin({
		enabled: useVirtualizedList,
		listContainerEl,
		scrollContainerEl,
		headerStackEl,
		remeasureTrigger: hasSelection,
	})

	const rowVirtualizer = useVirtualizer({
		count: useVirtualizedList ? filteredItems.length : 0,
		getScrollElement: () => {
			return scrollContainerEl
		},
		getItemKey: (index) => {
			return filteredItems[index]?.item.fileName ?? index
		},
		estimateSize: () => {
			return 96
		},
		overscan: 8,
		scrollMargin,
	})

	if (shouldVirtualize && !useVirtualizedList) {
		return <div ref={setListContainerEl} className="min-h-64" />
	}

	if (useVirtualizedList) {
		const virtualRows = rowVirtualizer.getVirtualItems()
		return (
			<div ref={setListContainerEl}>
				<div
					style={{
						height: `${rowVirtualizer.getTotalSize()}px`,
						width: "100%",
						position: "relative",
					}}
				>
					{virtualRows.map((virtualRow) => {
						const prepared = filteredItems[virtualRow.index]
						if (!prepared) {
							return null
						}
						return (
							<div
								key={virtualRow.key}
								data-index={virtualRow.index}
								ref={rowVirtualizer.measureElement}
								style={{
									position: "absolute",
									top: 0,
									left: 0,
									width: "100%",
									transform: `translateY(${virtualRow.start - scrollMargin}px)`,
								}}
								className="pb-2"
							>
								<ContentItemRow prepared={prepared} />
							</div>
						)
					})}
				</div>
			</div>
		)
	}

	return (
		<div ref={setListContainerEl} className="flex flex-col gap-2">
			{filteredItems.map((prepared) => {
				return <ContentItemRow key={prepared.item.fileName} prepared={prepared} />
			})}
		</div>
	)
}

interface ContentListBodyProps {
	headerStackEl: HTMLDivElement | null
}

const ContentListBody = ({ headerStackEl }: ContentListBodyProps) => {
	const { t } = useTranslation()
	const { list } = useInstanceContentContext()

	if (list.isLoading) {
		return (
			<div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card p-8 text-xs text-muted-foreground">
				<Loader2 className="size-4 animate-spin" />
				<span>{t("instanceDetail.content.loading")}</span>
			</div>
		)
	}

	if (list.isError) {
		const message =
			list.error instanceof Error ? list.error.message : t("common.unknownError")
		return (
			<div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-6 text-xs text-destructive">
				{t("instanceDetail.content.loadError", {
					error: message,
				})}
			</div>
		)
	}

	if (list.filteredItems.length === 0) {
		return <ContentListEmptyState />
	}

	return <ContentListItems headerStackEl={headerStackEl} />
}

interface ContentListSectionProps {
	headerStackEl: HTMLDivElement | null
}

const ContentListSection = ({ headerStackEl }: ContentListSectionProps) => {
	const { scope, list } = useInstanceContentContext()

	let contentStateKey = "list"
	if (list.isLoading) {
		contentStateKey = "loading"
	} else if (list.isError) {
		contentStateKey = "error"
	} else if (list.filteredItems.length === 0) {
		contentStateKey = list.totalItemCount === 0 ? `empty-${scope.category}` : "empty-filtered"
	}

	return (
		<div className="pt-3.5">
			<ContentStateTransition stateKey={contentStateKey}>
				<ContentListBody headerStackEl={headerStackEl} />
			</ContentStateTransition>
		</div>
	)
}

export default ContentListSection
