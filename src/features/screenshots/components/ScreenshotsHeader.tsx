import { useNavigate, useSearch } from "@tanstack/react-router"
import { FolderOpen, RefreshCw } from "lucide-react"
import { useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { useInstances } from "@/features/play/api/instancesApi"
import {
	useAllScreenshots,
	useOpenScreenshotsFolder,
} from "@/features/screenshots/api/screenshotsApi"
import {
	buildScreenshotSourceOptions,
	isScreenshotSortOption,
	type ScreenshotSortOption,
} from "@/features/screenshots/screenshotsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { toast } from "@/shared/ui/sonner"

const ALL_SOURCES_VALUE = "__all__"

const ScreenshotsHeader = () => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const navigate = useNavigate({ from: "/screenshots" })
	const search = useSearch({ from: "/screenshots" })
	const { data: screenshots = [], isFetching, refetch } = useAllScreenshots()
	const { data: instances = [] } = useInstances()
	const openFolderMutation = useOpenScreenshotsFolder()
	const isAndroid = isAndroidApp()

	const searchQuery = search.q ?? ""
	const selectedInstanceId = search.instance ?? null
	const sort: ScreenshotSortOption = search.sort ?? "date-desc"

	const sourceOptions = useMemo(() => {
		return buildScreenshotSourceOptions(screenshots, instances)
	}, [instances, screenshots])

	const sortLabels: Record<ScreenshotSortOption, string> = {
		"date-desc": t("screenshots.sorts.dateDesc"),
		"date-asc": t("screenshots.sorts.dateAsc"),
		"name-asc": t("screenshots.sorts.nameAsc"),
		"name-desc": t("screenshots.sorts.nameDesc"),
		"size-desc": t("screenshots.sorts.sizeDesc"),
		"size-asc": t("screenshots.sorts.sizeAsc"),
	}

	let selectedSourceLabel = t("common.valueWithCount", {
		label: t("screenshots.allSources"),
		count: formatNumber(screenshots.length, locale),
	})
	if (selectedInstanceId !== null) {
		const matchedSource = sourceOptions.find((option) => {
			return option.id === selectedInstanceId
		})
		if (matchedSource) {
			selectedSourceLabel = t("common.valueWithCount", {
				label: matchedSource.name,
				count: formatNumber(matchedSource.count, locale),
			})
		}
	}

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
						instance: value === ALL_SOURCES_VALUE ? undefined : value,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleSortChange = useCallback(
		(value: string | null) => {
			if (value === null || !isScreenshotSortOption(value)) {
				return
			}
			void navigate({
				search: (prev) => {
					return {
						...prev,
						sort: value === "date-desc" ? undefined : value,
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

	const handleOpenFolder = useCallback(() => {
		openFolderMutation.mutate(selectedInstanceId, {
			onError: (err) => {
				toast.error(t("screenshots.actions.openFolderError"), {
					description: getApiErrorMessage(err, t("screenshots.actions.openFolderError")),
				})
			},
		})
	}, [openFolderMutation, selectedInstanceId, t])

	return (
		<div className="@container flex flex-col gap-3">
			<div className="flex flex-col gap-1">
				<div className="flex items-center justify-between gap-2">
					<h1 className="min-w-0 truncate text-lg font-semibold tracking-tight text-foreground">
						{t("screenshots.title")}
					</h1>

					<div className="flex shrink-0 items-center gap-2">
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={isFetching}
							aria-label={t("screenshots.refreshAria")}
							title={t("screenshots.refresh")}
							onClick={handleRefresh}
							className="cursor-pointer rounded-xl px-3 text-xs"
						>
							<RefreshCw className={cn("size-3.5 shrink-0", isFetching && "animate-spin")} />
							<span className="hidden sm:inline">{t("screenshots.refresh")}</span>
						</Button>
						{!isAndroid && selectedInstanceId !== null ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={handleOpenFolder}
								className="cursor-pointer rounded-xl px-3 text-xs"
							>
								<FolderOpen className="size-3.5 shrink-0" />
								<span>{t("screenshots.openFolder")}</span>
							</Button>
						) : null}
					</div>
				</div>
				<p className="text-xs text-muted-foreground">{t("screenshots.subtitle")}</p>
			</div>

			<div className="grid grid-cols-[1.1fr_1fr] items-center gap-2 @2xl:grid-cols-[1fr_13rem_12rem]">
				<div className="col-span-2 min-w-0 @2xl:col-span-1">
					<SearchInput
						value={searchQuery}
						onChange={handleSearchChange}
						placeholder={t("screenshots.searchPlaceholder")}
					/>
				</div>

				<Select
					value={selectedInstanceId ?? ALL_SOURCES_VALUE}
					onValueChange={handleInstanceChange}
				>
					<SelectTrigger
						title={selectedSourceLabel}
						className="h-9 w-full min-w-0 rounded-xl text-xs md:h-8"
					>
						<SelectValue className="min-w-0 flex-1 truncate text-left">
							{selectedSourceLabel}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL_SOURCES_VALUE}>
							{t("common.valueWithCount", {
								label: t("screenshots.allSources"),
								count: formatNumber(screenshots.length, locale),
							})}
						</SelectItem>
						{sourceOptions.map((option) => {
							return (
								<SelectItem key={option.id} value={option.id}>
									{t("common.valueWithCount", {
										label: option.name,
										count: formatNumber(option.count, locale),
									})}
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>

				<Select value={sort} onValueChange={handleSortChange}>
					<SelectTrigger
						title={sortLabels[sort]}
						className="h-9 w-full min-w-0 rounded-xl text-xs md:h-8"
					>
						<SelectValue className="min-w-0 flex-1 truncate text-left">
							{sortLabels[sort]}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="date-desc">{t("screenshots.sorts.dateDesc")}</SelectItem>
						<SelectItem value="date-asc">{t("screenshots.sorts.dateAsc")}</SelectItem>
						<SelectItem value="name-asc">{t("screenshots.sorts.nameAsc")}</SelectItem>
						<SelectItem value="name-desc">{t("screenshots.sorts.nameDesc")}</SelectItem>
						<SelectItem value="size-desc">{t("screenshots.sorts.sizeDesc")}</SelectItem>
						<SelectItem value="size-asc">{t("screenshots.sorts.sizeAsc")}</SelectItem>
					</SelectContent>
				</Select>
			</div>
		</div>
	)
}

export default ScreenshotsHeader
