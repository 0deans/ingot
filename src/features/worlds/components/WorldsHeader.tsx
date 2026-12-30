import { useNavigate, useSearch } from "@tanstack/react-router"
import { RefreshCw, Upload } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useInstances } from "@/features/play/api/instancesApi"
import { useAllWorlds } from "@/features/worlds/api/worldsApi"
import ImportWorldDialog from "@/features/worlds/components/ImportWorldDialog"
import {
	countWorldsByInstance,
	isWorldSortOption,
	type WorldGameModeFilter,
	type WorldSortOption,
} from "@/features/worlds/worldsModel"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

const ALL_INSTANCES_VALUE = "__all__"

const WorldsHeader = () => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const navigate = useNavigate({ from: "/worlds" })
	const search = useSearch({ from: "/worlds" })
	const { data: worlds = [], isFetching, refetch } = useAllWorlds()
	const { data: instances = [] } = useInstances()

	const [importOpen, setImportOpen] = useState(false)

	const searchQuery = search.q ?? ""
	const selectedInstanceId = search.instance ?? null
	const sort: WorldSortOption = search.sort ?? "lastPlayed-desc"
	const mode: WorldGameModeFilter = search.mode ?? "all"

	const countsByInstance = useMemo(() => {
		return countWorldsByInstance(worlds)
	}, [worlds])

	const modeOptions = useMemo<SegmentedOption<WorldGameModeFilter>[]>(() => {
		return [
			{ value: "all", label: t("worlds.modes.all") },
			{ value: "Survival", label: t("worlds.modes.survival") },
			{ value: "Creative", label: t("worlds.modes.creative") },
			{ value: "Hardcore", label: t("worlds.modes.hardcore") },
		]
	}, [t])

	const sortLabels: Record<WorldSortOption, string> = {
		"lastPlayed-desc": t("worlds.sorts.lastPlayedDesc"),
		"lastPlayed-asc": t("worlds.sorts.lastPlayedAsc"),
		"name-asc": t("worlds.sorts.nameAsc"),
		"name-desc": t("worlds.sorts.nameDesc"),
		"size-desc": t("worlds.sorts.sizeDesc"),
		"size-asc": t("worlds.sorts.sizeAsc"),
	}

	const selectedInstance = selectedInstanceId
		? instances.find((item) => {
				return item.id === selectedInstanceId
			})
		: undefined
	const selectedInstanceLabel = selectedInstance
		? t("common.valueWithCount", {
				label: selectedInstance.name,
				count: formatNumber(countsByInstance.get(selectedInstance.id) ?? 0, locale),
			})
		: t("common.valueWithCount", {
				label: t("worlds.allInstances"),
				count: formatNumber(worlds.length, locale),
			})

	const handleSearchChange = useCallback(
		(nextQuery: string) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						q: nextQuery.length > 0 ? nextQuery : undefined,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleInstanceChange = useCallback(
		(value: string | null) => {
			if (value === null) {
				return
			}
			void navigate({
				search: (prev) => {
					return {
						...prev,
						instance: value === ALL_INSTANCES_VALUE ? undefined : value,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleSortChange = useCallback(
		(value: string | null) => {
			if (value === null || !isWorldSortOption(value)) {
				return
			}
			void navigate({
				search: (prev) => {
					return {
						...prev,
						sort: value === "lastPlayed-desc" ? undefined : value,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleModeChange = useCallback(
		(nextMode: WorldGameModeFilter) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						mode: nextMode === "all" ? undefined : nextMode,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleRefresh = useCallback(() => {
		void refetch()
	}, [refetch])

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-48 flex-1">
					<h1 className="text-lg font-semibold tracking-tight text-foreground">
						{t("worlds.title")}
					</h1>
					<p className="mt-0.5 text-xs text-muted-foreground">{t("worlds.subtitle")}</p>
				</div>

				<div className="flex w-full items-center gap-2 sm:w-auto">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={isFetching}
						aria-label={t("worlds.refreshAria")}
						onClick={handleRefresh}
						className="cursor-pointer rounded-xl px-3 text-xs"
					>
						<RefreshCw className={cn("size-3.5 shrink-0", isFetching && "animate-spin")} />
						<span className="hidden sm:inline">{t("worlds.refresh")}</span>
					</Button>
					<Button
						type="button"
						size="sm"
						onClick={() => {
							setImportOpen(true)
						}}
						className="flex-1 cursor-pointer rounded-xl px-3 text-xs sm:flex-none"
					>
						<Upload className="size-3.5 shrink-0" />
						<span>{t("worlds.importWorld")}</span>
					</Button>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<div className="max-w-full min-w-64 flex-1">
					<SearchInput
						value={searchQuery}
						onChange={handleSearchChange}
						placeholder={t("worlds.searchPlaceholder")}
					/>
				</div>

				<Select
					value={selectedInstanceId ?? ALL_INSTANCES_VALUE}
					onValueChange={handleInstanceChange}
				>
					<SelectTrigger
						title={selectedInstanceLabel}
						className="h-9 min-w-40 flex-1 rounded-xl text-xs sm:w-48 sm:flex-none md:h-8"
					>
						<SelectValue className="min-w-0 flex-1 truncate text-left">
							{selectedInstanceLabel}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL_INSTANCES_VALUE}>
							{t("common.valueWithCount", {
								label: t("worlds.allInstances"),
								count: formatNumber(worlds.length, locale),
							})}
						</SelectItem>
						{instances.map((instance) => {
							const count = countsByInstance.get(instance.id) ?? 0
							return (
								<SelectItem key={instance.id} value={instance.id}>
									{t("common.valueWithCount", {
										label: instance.name,
										count: formatNumber(count, locale),
									})}
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>

				<Select value={sort} onValueChange={handleSortChange}>
					<SelectTrigger
						title={sortLabels[sort]}
						className="h-9 min-w-36 flex-1 rounded-xl text-xs sm:w-auto sm:max-w-64 sm:min-w-44 sm:flex-none md:h-8"
					>
						<SelectValue className="min-w-0 flex-1 truncate text-left">
							{sortLabels[sort]}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="lastPlayed-desc">{t("worlds.sorts.lastPlayedDesc")}</SelectItem>
						<SelectItem value="lastPlayed-asc">{t("worlds.sorts.lastPlayedAsc")}</SelectItem>
						<SelectItem value="name-asc">{t("worlds.sorts.nameAsc")}</SelectItem>
						<SelectItem value="name-desc">{t("worlds.sorts.nameDesc")}</SelectItem>
						<SelectItem value="size-desc">{t("worlds.sorts.sizeDesc")}</SelectItem>
						<SelectItem value="size-asc">{t("worlds.sorts.sizeAsc")}</SelectItem>
					</SelectContent>
				</Select>

				<SegmentedControl
					value={mode}
					onChange={handleModeChange}
					options={modeOptions}
					tone="emerald"
					layoutId="worlds-mode-tabs"
					className="flex w-full sm:inline-flex sm:w-fit [&_button]:px-2 [&_button]:text-[11.5px] sm:[&_button]:px-2.5 sm:[&_button]:text-xs"
				/>
			</div>

			<ImportWorldDialog
				open={importOpen}
				defaultInstanceId={selectedInstanceId}
				onOpenChange={setImportOpen}
			/>
		</div>
	)
}

export default WorldsHeader
