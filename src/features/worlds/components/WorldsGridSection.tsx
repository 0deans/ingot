import { useNavigate, useSearch } from "@tanstack/react-router"
import { AlertCircle, Globe2, Loader2, RefreshCw } from "lucide-react"
import { useCallback, useDeferredValue, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { WorldDimension, WorldSummary } from "@/bindings"
import { useInstances, useRunningInstances } from "@/features/play/api/instancesApi"
import { isVersionAtLeast } from "@/features/play/instanceModel"
import { useAllWorlds } from "@/features/worlds/api/worldsApi"
import DimensionResetDialog, {
	type DimensionResetTarget,
} from "@/features/worlds/components/DimensionResetDialog"
import WorldBackupsDialog from "@/features/worlds/components/WorldBackupsDialog"
import WorldCard from "@/features/worlds/components/WorldCard"
import {
	filterWorlds,
	sortWorlds,
	type WorldGameModeFilter,
	type WorldSortOption,
} from "@/features/worlds/worldsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { Button } from "@/shared/ui/button"

const WorldsGridSection = () => {
	const { t } = useTranslation()
	const navigate = useNavigate({ from: "/worlds" })
	const search = useSearch({ from: "/worlds" })
	const { data: worlds, isLoading, isError, error, refetch } = useAllWorlds()
	const { data: instances = [] } = useInstances()
	const { data: runningInstances = [] } = useRunningInstances()

	const [backupsWorld, setBackupsWorld] = useState<WorldSummary | null>(null)
	const [resetTarget, setResetTarget] = useState<DimensionResetTarget | null>(null)

	const searchQuery = search.q ?? ""
	const instanceId = search.instance ?? null
	const sort: WorldSortOption = search.sort ?? "lastPlayed-desc"
	const mode: WorldGameModeFilter = search.mode ?? "all"

	const deferredQuery = useDeferredValue(searchQuery)
	const deferredMode = useDeferredValue(mode)

	const instancesById = useMemo(() => {
		const map = new Map<string, { colorTag: string | null; gameVersion: string }>()
		for (const instance of instances) {
			map.set(instance.id, {
				colorTag: instance.colorTag ?? null,
				gameVersion: instance.gameVersion,
			})
		}
		return map
	}, [instances])

	const runningInstanceIds = useMemo(() => {
		const ids = runningInstances.map((item) => {
			return item.instanceId
		})
		return new Set(ids)
	}, [runningInstances])

	const visibleWorlds = useMemo(() => {
		const list = worlds ?? []
		const filtered = filterWorlds(list, {
			instanceId,
			mode: deferredMode,
			query: deferredQuery,
		})
		return sortWorlds(filtered, sort)
	}, [deferredMode, deferredQuery, instanceId, sort, worlds])

	const handleViewBackups = useCallback((world: WorldSummary) => {
		setBackupsWorld(world)
	}, [])

	const handleResetDimension = useCallback((world: WorldSummary, dimension: WorldDimension) => {
		setResetTarget({ world, dimension })
	}, [])

	const handleRetry = useCallback(() => {
		void refetch()
	}, [refetch])

	const handleClearFilters = useCallback(() => {
		void navigate({
			search: (prev) => {
				return {
					...prev,
					q: undefined,
					instance: undefined,
					mode: undefined,
				}
			},
			replace: true,
		})
	}, [navigate])

	const hasActiveFilters = searchQuery.trim().length > 0 || instanceId !== null || mode !== "all"

	if (isLoading && !worlds) {
		return (
			<ContentStateTransition stateKey="worlds-loading">
				<div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card/65 p-12 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin text-primary" />
					<span>{t("instanceDetail.worlds.loading")}</span>
				</div>
			</ContentStateTransition>
		)
	}

	if (isError && !worlds) {
		return (
			<ContentStateTransition stateKey="worlds-error">
				<div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-destructive/12 text-destructive">
						<AlertCircle className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{t("worlds.loadError")}</p>
						<p className="max-w-md text-xs text-muted-foreground">
							{getApiErrorMessage(error, t("worlds.loadErrorDescription"))}
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={handleRetry}
						className="cursor-pointer rounded-xl px-3.5 text-xs"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("worlds.retry")}</span>
					</Button>
				</div>
			</ContentStateTransition>
		)
	}

	if (visibleWorlds.length === 0) {
		return (
			<ContentStateTransition stateKey="worlds-empty">
				<div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-border bg-card/45 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
						<Globe2 className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{t("worlds.emptyTitle")}</p>
						<p className="max-w-sm text-xs text-muted-foreground">
							{hasActiveFilters
								? t("worlds.emptyFilteredDescription")
								: t("worlds.emptyDescription")}
						</p>
					</div>
					{hasActiveFilters ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={handleClearFilters}
							className="mt-1 cursor-pointer rounded-xl px-3.5 text-xs"
						>
							{t("modpacks.clearFilters")}
						</Button>
					) : null}
				</div>
			</ContentStateTransition>
		)
	}

	return (
		<>
			<ContentStateTransition stateKey={`worlds-list-${deferredMode}-${instanceId ?? "all"}`}>
				<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
					{visibleWorlds.map((world) => {
						const instanceMeta = instancesById.get(world.instanceId)
						const isRunning = runningInstanceIds.has(world.instanceId)
						const canQuickPlay = instanceMeta
							? isVersionAtLeast(instanceMeta.gameVersion, 1, 20)
							: false

						return (
							<WorldCard
								key={`${world.instanceId}:${world.folderName}`}
								world={world}
								instanceColorTag={instanceMeta?.colorTag ?? null}
								isRunning={isRunning}
								canQuickPlay={canQuickPlay}
								onViewBackups={handleViewBackups}
								onResetDimension={handleResetDimension}
							/>
						)
					})}
				</div>
			</ContentStateTransition>

			<WorldBackupsDialog
				world={backupsWorld}
				onOpenChange={(open) => {
					if (!open) {
						setBackupsWorld(null)
					}
				}}
			/>

			<DimensionResetDialog
				target={resetTarget}
				onOpenChange={(open) => {
					if (!open) {
						setResetTarget(null)
					}
				}}
			/>
		</>
	)
}

export default WorldsGridSection
