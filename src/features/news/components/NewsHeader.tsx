import { useNavigate, useSearch } from "@tanstack/react-router"
import { RefreshCw } from "lucide-react"
import { useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { useNewsFeed, useRefreshNewsFeed } from "@/features/news/api/newsApi"
import {
	isReleasePatchNote,
	isSnapshotPatchNote,
	type NewsFilterCategory,
} from "@/features/news/newsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import { toast } from "@/shared/ui/sonner"

const NewsHeader = () => {
	const { t } = useTranslation()
	const navigate = useNavigate({ from: "/news" })
	const search = useSearch({ from: "/news" })
	const { data: feed } = useNewsFeed(false)
	const refreshMutation = useRefreshNewsFeed()

	const filter: NewsFilterCategory = search.filter ?? "all"
	const searchQuery = search.query ?? ""

	const counts = useMemo(() => {
		const patchNotes = feed?.patchNotes ?? []
		const articles = feed?.articles ?? []
		const releases = patchNotes.filter((note) => {
			return isReleasePatchNote(note)
		}).length
		const snapshots = patchNotes.filter((note) => {
			return isSnapshotPatchNote(note)
		}).length

		return {
			all: patchNotes.length + articles.length,
			releases,
			snapshots,
			blogs: articles.length,
		}
	}, [feed])

	const filterOptions = useMemo<SegmentedOption<NewsFilterCategory>[]>(() => {
		return [
			{ value: "all", label: t("news.filters.all"), count: counts.all },
			{ value: "releases", label: t("news.filters.releases"), count: counts.releases },
			{ value: "snapshots", label: t("news.filters.snapshots"), count: counts.snapshots },
			{ value: "blogs", label: t("news.filters.blogs"), count: counts.blogs },
		]
	}, [counts.all, counts.blogs, counts.releases, counts.snapshots, t])

	const handleFilterChange = useCallback(
		(nextFilter: NewsFilterCategory) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						filter: nextFilter === "all" ? undefined : nextFilter,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleSearchChange = useCallback(
		(nextQuery: string) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						query: nextQuery.length > 0 ? nextQuery : undefined,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleRefresh = useCallback(() => {
		refreshMutation.mutate(undefined, {
			onSuccess: () => {
				toast.success(t("news.refreshSuccess"))
			},
			onError: (err) => {
				toast.error(t("news.refreshError"), {
					description: getApiErrorMessage(err, t("news.refreshError")),
				})
			},
		})
	}, [refreshMutation, t])

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-col gap-1">
				<div className="flex items-center justify-between gap-2">
					<h1 className="min-w-0 truncate text-lg font-semibold tracking-tight text-foreground">
						{t("news.title")}
					</h1>

					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={refreshMutation.isPending}
						aria-label={t("news.refreshAria")}
						title={t("news.refresh")}
						onClick={handleRefresh}
						className="shrink-0 cursor-pointer rounded-xl px-3 text-xs"
					>
						<RefreshCw
							className={cn("size-3.5 shrink-0", refreshMutation.isPending && "animate-spin")}
						/>
						<span className="hidden sm:inline">{t("news.refresh")}</span>
					</Button>
				</div>
				<p className="text-xs text-muted-foreground">{t("news.subtitle")}</p>
			</div>

			<div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
				<div className="w-full lg:max-w-sm">
					<SearchInput
						value={searchQuery}
						onChange={handleSearchChange}
						placeholder={t("news.searchPlaceholder")}
					/>
				</div>

				<SegmentedControl
					value={filter}
					onChange={handleFilterChange}
					options={filterOptions}
					tone="emerald"
					layoutId="news-filter-tabs"
					className="w-fit max-w-full [&_button]:px-2 [&_button]:text-[11px] sm:[&_button]:px-2.5 sm:[&_button]:text-xs"
				/>
			</div>
		</div>
	)
}

export default NewsHeader
