import { useNavigate } from "@tanstack/react-router"
import { RefreshCw } from "lucide-react"
import { AnimatePresence, LayoutGroup, motion, type Transition } from "motion/react"
import { type ReactNode, useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig } from "@/bindings"
import { useInstances } from "@/features/play/api/instancesApi"
import BedrockCard from "@/features/play/components/BedrockCard"
import BedrockSection from "@/features/play/components/BedrockSection"
import DeleteInstanceDialog from "@/features/play/components/DeleteInstanceDialog"
import { InstanceCardActionsProvider } from "@/features/play/components/InstanceCardActionsContext"
import InstanceGroup from "@/features/play/components/InstanceGroup"
import PlayEmptyState from "@/features/play/components/PlayEmptyState"
import { PlayFiltersProvider, usePlayFilters } from "@/features/play/components/PlayFiltersContext"
import PlayToolbar from "@/features/play/components/PlayToolbar"
import SyncConflictBanner from "@/features/play/components/SyncConflictBanner"
import {
	extractCustomTags,
	shouldShowBedrockCard,
	useFilteredInstances,
} from "@/features/play/hooks/useFilteredInstances"
import { useSelectedInstance } from "@/features/play/hooks/useInstanceRuntime"
import { usePlayInstanceActions } from "@/features/play/hooks/usePlayInstanceActions"
import { isAndroidApp } from "@/shared/lib/platform"

const EMPTY_INSTANCES: InstanceConfig[] = []
const LIST_FADE_TRANSITION: Transition = { duration: 0.15 }

const PlayPageContent = () => {
	const { t } = useTranslation()
	const routerNavigate = useNavigate()
	const { state: filters, actions: filterActions } = usePlayFilters()
	const { data: instancesData, isLoading } = useInstances()
	const { selectedInstanceId, selectInstance } = useSelectedInstance()
	const { cardActions, syncConflict, deleteDialog } = usePlayInstanceActions()

	const instances = useMemo(() => {
		return instancesData ?? EMPTY_INSTANCES
	}, [instancesData])

	const sections = useFilteredInstances({
		instances,
		query: filters.query,
		engine: filters.engine,
		tag: filters.tag,
		sortBy: filters.sortBy,
		groupBy: filters.groupBy,
	})

	const totalVisible = useMemo(() => {
		return sections.reduce((sum, section) => {
			return sum + section.items.length
		}, 0)
	}, [sections])

	const customTags = useMemo(() => {
		return extractCustomTags(instances)
	}, [instances])

	const isAndroid = isAndroidApp()

	const showBedrockCard = useMemo(() => {
		return !isAndroid && shouldShowBedrockCard(filters.engine, filters.tag, filters.query)
	}, [filters.engine, filters.query, filters.tag, isAndroid])

	const handleNewInstance = useCallback(() => {
		void routerNavigate({ to: "/instances/new" })
	}, [routerNavigate])

	const isBedrockSelected = selectedInstanceId === "bedrock"
	const isEmptyLibrary = instances.length === 0 && !filters.hasActiveFilters
	const showEmptyOnly = totalVisible === 0 && !showBedrockCard

	let listContent: ReactNode
	if (showEmptyOnly) {
		listContent = (
			<PlayEmptyState
				hasActiveFilters={filters.hasActiveFilters}
				onResetFilters={filterActions.resetFilters}
				onNewInstance={handleNewInstance}
			/>
		)
	} else if (isEmptyLibrary) {
		listContent = (
			<motion.div
				key="play-empty-with-bedrock"
				initial={{ opacity: 0 }}
				animate={{ opacity: 1 }}
				exit={{ opacity: 0 }}
				transition={LIST_FADE_TRANSITION}
				className="space-y-4"
			>
				<PlayEmptyState
					hasActiveFilters={false}
					onResetFilters={filterActions.resetFilters}
					onNewInstance={handleNewInstance}
				/>
				<BedrockSection isSelected={isBedrockSelected} onSelect={selectInstance} />
			</motion.div>
		)
	} else {
		listContent = (
			<motion.div
				key="play-sections"
				initial={{ opacity: 0 }}
				animate={{ opacity: 1 }}
				exit={{ opacity: 0 }}
				transition={LIST_FADE_TRANSITION}
				className="space-y-4"
			>
				<InstanceCardActionsProvider actions={cardActions}>
					<AnimatePresence initial={false} mode="popLayout">
						{sections.map((section) => {
							return (
								<InstanceGroup key={section.key} section={section} hideHeader={filters.isFlatGrid}>
									{filters.isFlatGrid && showBedrockCard ? (
										<BedrockCard isSelected={isBedrockSelected} onSelect={selectInstance} />
									) : null}
								</InstanceGroup>
							)
						})}

						{filters.isFlatGrid && sections.length === 0 && showBedrockCard ? (
							<div className="grid grid-cols-1 gap-2.5 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4">
								<BedrockCard isSelected={isBedrockSelected} onSelect={selectInstance} />
							</div>
						) : null}

						{!filters.isFlatGrid && showBedrockCard ? (
							<BedrockSection isSelected={isBedrockSelected} onSelect={selectInstance} />
						) : null}
					</AnimatePresence>
				</InstanceCardActionsProvider>
			</motion.div>
		)
	}

	return (
		<div className="@container space-y-4">
			<PlayToolbar customTags={customTags} onNewInstance={handleNewInstance} />

			<SyncConflictBanner
				open={syncConflict.open}
				conflict={syncConflict.conflict}
				onResolved={syncConflict.onResolved}
				onDismiss={syncConflict.onDismiss}
			/>

			<DeleteInstanceDialog
				instance={deleteDialog.instance}
				open={deleteDialog.open}
				isPending={deleteDialog.isPending}
				onOpenChange={deleteDialog.onOpenChange}
				onConfirm={deleteDialog.onConfirm}
			/>

			{isLoading ? (
				<div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card/50 py-12 text-xs text-muted-foreground">
					<RefreshCw className="size-4 animate-spin" />
					<span>{t("common.loading")}</span>
				</div>
			) : (
				<LayoutGroup>
					<AnimatePresence initial={false} mode="popLayout">
						{listContent}
					</AnimatePresence>
				</LayoutGroup>
			)}
		</div>
	)
}

const PlayPage = () => {
	return (
		<PlayFiltersProvider>
			<PlayPageContent />
		</PlayFiltersProvider>
	)
}

export default PlayPage
