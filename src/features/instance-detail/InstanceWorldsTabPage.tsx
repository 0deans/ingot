import { Globe2, Loader2 } from "lucide-react"
import { startTransition, useDeferredValue, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceWorldSummary } from "@/bindings"
import InstanceTabToolbar from "@/features/instance-detail/components/InstanceTabToolbar"
import WorldCard from "@/features/instance-detail/components/worlds/WorldCard"
import { useInstanceWorlds } from "@/features/play/api/instancesApi"
import { useInstanceById, useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import { isVersionAtLeast } from "@/features/play/instanceModel"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { compareLocaleStrings } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import SearchInput from "@/shared/ui/search-input"

interface InstanceWorldsTabPageProps {
	instanceId: string
}

type WorldSortMode = "lastPlayed" | "name"

const InstanceWorldsTabPage = ({ instanceId }: InstanceWorldsTabPageProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const { instance } = useInstanceById(instanceId)
	const isRunning = useIsInstanceRunning(instanceId)
	const { data: worlds, isLoading, isError, error } = useInstanceWorlds(instanceId)

	const [searchQuery, setSearchQuery] = useState("")
	const [sortMode, setSortMode] = useState<WorldSortMode>("lastPlayed")

	const deferredSearchQuery = useDeferredValue(searchQuery)
	const supportsQuickPlayVersion =
		instance !== undefined && isVersionAtLeast(instance.gameVersion, 1, 20)
	const canQuickPlay = supportsQuickPlayVersion && !isRunning

	const filteredWorlds = useMemo(() => {
		const list = worlds ?? []
		const query = deferredSearchQuery.trim().toLowerCase()
		const matched =
			query.length === 0
				? [...list]
				: list.filter((world) => {
						return (
							world.displayName.toLowerCase().includes(query) ||
							world.folderName.toLowerCase().includes(query)
						)
					})

		matched.sort((a, b) => {
			if (sortMode === "name") {
				return compareLocaleStrings(a.displayName, b.displayName, locale)
			}
			const aTime = a.lastPlayed ?? 0
			const bTime = b.lastPlayed ?? 0
			if (bTime !== aTime) {
				return bTime - aTime
			}
			return compareLocaleStrings(a.displayName, b.displayName, locale)
		})
		return matched
	}, [deferredSearchQuery, locale, sortMode, worlds])

	const sortOptions = useMemo<SegmentedOption<WorldSortMode>[]>(() => {
		return [
			{
				value: "lastPlayed",
				label: t("instanceDetail.worlds.sortRecent"),
			},
			{
				value: "name",
				label: t("instanceDetail.worlds.sortName"),
			},
		]
	}, [t])

	let quickPlayDisabledReason: string | undefined
	if (isRunning) {
		quickPlayDisabledReason = t("instanceDetail.worlds.quickPlayRunningHint")
	} else if (!supportsQuickPlayVersion) {
		quickPlayDisabledReason = t("instanceDetail.worlds.quickPlayVersionHint")
	}

	let worldsStateKey = "worlds-list"
	if (isLoading) {
		worldsStateKey = "worlds-loading"
	} else if (isError) {
		worldsStateKey = "worlds-error"
	} else if (filteredWorlds.length === 0) {
		worldsStateKey = "worlds-empty"
	}

	const worldsErrorMessage = error instanceof Error ? error.message : t("common.unknownError")

	const renderWorldsContent = () => {
		if (isLoading) {
			return (
				<div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card p-8 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					<span>{t("instanceDetail.worlds.loading")}</span>
				</div>
			)
		}

		if (isError) {
			return (
				<div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-6 text-xs text-destructive">
					{t("instanceDetail.worlds.loadError", {
						error: worldsErrorMessage,
					})}
				</div>
			)
		}

		if (filteredWorlds.length === 0) {
			return (
				<div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-card p-6 text-center @md:p-10">
					<Globe2 className="size-8 text-muted-foreground/60" />
					<p className="text-sm font-medium text-foreground">
						{t("instanceDetail.worlds.emptyTitle")}
					</p>
					<p className="text-xs text-muted-foreground">
						{t("instanceDetail.worlds.emptyDescription")}
					</p>
				</div>
			)
		}

		return (
			<div className="flex flex-col gap-2.5">
				{filteredWorlds.map((world: InstanceWorldSummary) => {
					return (
						<WorldCard
							key={world.folderName}
							instanceId={instanceId}
							world={world}
							canQuickPlay={canQuickPlay}
							quickPlayDisabledReason={quickPlayDisabledReason}
							isRunning={isRunning}
						/>
					)
				})}
			</div>
		)
	}

	return (
		<div className="flex flex-col gap-3.5">
			<InstanceTabToolbar>
				<div className="flex flex-col gap-2 @xl:flex-row @xl:items-center">
					<SearchInput
						value={searchQuery}
						onChange={setSearchQuery}
						placeholder={t("instanceDetail.worlds.searchPlaceholder")}
						className="max-w-none flex-1"
					/>

					<SegmentedControl
						layoutId="instance-worlds-sort"
						options={sortOptions}
						value={sortMode}
						onChange={(nextSort) => {
							startTransition(() => {
								setSortMode(nextSort)
							})
						}}
						className="w-full max-w-full @xl:w-fit [&>button]:min-w-fit [&>button]:flex-1 [&>button]:justify-center @xl:[&>button]:flex-none"
					/>
				</div>
			</InstanceTabToolbar>

			<ContentStateTransition stateKey={worldsStateKey}>
				{renderWorldsContent()}
			</ContentStateTransition>
		</div>
	)
}

export default InstanceWorldsTabPage
