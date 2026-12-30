import { useNavigate, useSearch } from "@tanstack/react-router"
import { AlertCircle, Newspaper, RefreshCw } from "lucide-react"
import { useCallback, useDeferredValue, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { NewsArticle, PatchNoteSummary } from "@/bindings"
import { useNewsFeed } from "@/features/news/api/newsApi"
import NewsArticleCard from "@/features/news/components/NewsArticleCard"
import NewsSkeletonGrid from "@/features/news/components/NewsSkeletonGrid"
import PatchNoteCard from "@/features/news/components/PatchNoteCard"
import {
	filterNewsArticles,
	filterPatchNotes,
	type NewsFilterCategory,
} from "@/features/news/newsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

const NEWS_PAGE_SIZE = 24

const NewsFeedSection = () => {
	const { t } = useTranslation()
	const navigate = useNavigate({ from: "/news" })
	const search = useSearch({ from: "/news" })
	const { data: feed, isLoading, isError, error, refetch } = useNewsFeed(false)

	const filter: NewsFilterCategory = search.filter ?? "all"
	const searchQuery = search.query ?? ""
	const deferredFilter = useDeferredValue(filter)
	const deferredSearchQuery = useDeferredValue(searchQuery)
	const paginationKey = `${deferredFilter}:${deferredSearchQuery}`

	const [visibleLimits, setVisibleLimits] = useState<{
		key: string
		patchNotes: number
		articles: number
	}>({
		key: paginationKey,
		patchNotes: NEWS_PAGE_SIZE,
		articles: NEWS_PAGE_SIZE,
	})

	const patchNotesLimit =
		visibleLimits.key === paginationKey ? visibleLimits.patchNotes : NEWS_PAGE_SIZE
	const articlesLimit =
		visibleLimits.key === paginationKey ? visibleLimits.articles : NEWS_PAGE_SIZE

	const filteredPatchNotes = useMemo(() => {
		const patchNotes = feed?.patchNotes ?? []
		return filterPatchNotes(patchNotes, deferredFilter, deferredSearchQuery)
	}, [deferredFilter, deferredSearchQuery, feed])

	const filteredArticles = useMemo(() => {
		const articles = feed?.articles ?? []
		return filterNewsArticles(articles, deferredFilter, deferredSearchQuery)
	}, [deferredFilter, deferredSearchQuery, feed])

	const visiblePatchNotes = useMemo(() => {
		return filteredPatchNotes.slice(0, patchNotesLimit)
	}, [filteredPatchNotes, patchNotesLimit])

	const visibleArticles = useMemo(() => {
		return filteredArticles.slice(0, articlesLimit)
	}, [articlesLimit, filteredArticles])

	const handleReadPatchNote = useCallback(
		(note: PatchNoteSummary) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						details: note.contentPath,
						articleId: undefined,
					}
				},
			})
		},
		[navigate],
	)

	const handleReadArticle = useCallback(
		(article: NewsArticle) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						articleId: article.id,
						details: undefined,
					}
				},
			})
		},
		[navigate],
	)

	const handleShowMorePatchNotes = useCallback(() => {
		setVisibleLimits((prev) => {
			const current = prev.key === paginationKey ? prev.patchNotes : NEWS_PAGE_SIZE
			return {
				key: paginationKey,
				patchNotes: current + NEWS_PAGE_SIZE,
				articles: prev.key === paginationKey ? prev.articles : NEWS_PAGE_SIZE,
			}
		})
	}, [paginationKey])

	const handleShowMoreArticles = useCallback(() => {
		setVisibleLimits((prev) => {
			const current = prev.key === paginationKey ? prev.articles : NEWS_PAGE_SIZE
			return {
				key: paginationKey,
				patchNotes: prev.key === paginationKey ? prev.patchNotes : NEWS_PAGE_SIZE,
				articles: current + NEWS_PAGE_SIZE,
			}
		})
	}, [paginationKey])

	const handleRetry = useCallback(() => {
		void refetch()
	}, [refetch])

	const singlePair = visiblePatchNotes.length === 1 && visibleArticles.length === 1
	const hasItems = filteredPatchNotes.length > 0 || filteredArticles.length > 0

	if (isLoading && !feed) {
		return (
			<ContentStateTransition stateKey="news-loading">
				<NewsSkeletonGrid />
			</ContentStateTransition>
		)
	}

	if (isError && !feed) {
		return (
			<ContentStateTransition stateKey="news-error">
				<div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-destructive/12 text-destructive">
						<AlertCircle className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{t("news.loadError")}</p>
						<p className="max-w-md text-xs text-muted-foreground">
							{getApiErrorMessage(error, t("news.loadErrorDescription"))}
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
						<span>{t("news.actions.retry")}</span>
					</Button>
				</div>
			</ContentStateTransition>
		)
	}

	if (!hasItems) {
		return (
			<ContentStateTransition stateKey="news-empty">
				<div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-border bg-card/45 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
						<Newspaper className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{t("news.emptyTitle")}</p>
						<p className="max-w-sm text-xs text-muted-foreground">{t("news.emptyDescription")}</p>
					</div>
				</div>
			</ContentStateTransition>
		)
	}

	return (
		<ContentStateTransition stateKey={`news-list-${deferredFilter}`}>
			<div
				className={cn(
					"grid grid-cols-1 gap-6",
					singlePair && "grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))]",
				)}
			>
				{filteredPatchNotes.length > 0 ? (
					<section className="flex flex-col gap-3">
						<div className="flex items-center gap-2">
							<h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
								{t("news.sections.patchNotes")}
							</h2>
							<span className="rounded-md bg-foreground/6 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground tabular-nums">
								{filteredPatchNotes.length}
							</span>
						</div>
						<div className="grid flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-4">
							{visiblePatchNotes.map((note) => {
								return <PatchNoteCard key={note.id} note={note} onReadNotes={handleReadPatchNote} />
							})}
						</div>
						{filteredPatchNotes.length > visiblePatchNotes.length ? (
							<div className="flex justify-center pt-1">
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={handleShowMorePatchNotes}
									className="cursor-pointer rounded-xl px-4 text-xs"
								>
									{t("news.actions.showMore", {
										count: filteredPatchNotes.length - visiblePatchNotes.length,
									})}
								</Button>
							</div>
						) : null}
					</section>
				) : null}

				{filteredArticles.length > 0 ? (
					<section className="flex flex-col gap-3">
						<div className="flex items-center gap-2">
							<h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
								{t("news.sections.articles")}
							</h2>
							<span className="rounded-md bg-foreground/6 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground tabular-nums">
								{filteredArticles.length}
							</span>
						</div>
						<div className="grid flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-4">
							{visibleArticles.map((article) => {
								return (
									<NewsArticleCard
										key={article.id}
										article={article}
										onReadArticle={handleReadArticle}
									/>
								)
							})}
						</div>
						{filteredArticles.length > visibleArticles.length ? (
							<div className="flex justify-center pt-1">
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={handleShowMoreArticles}
									className="cursor-pointer rounded-xl px-4 text-xs"
								>
									{t("news.actions.showMore", {
										count: filteredArticles.length - visibleArticles.length,
									})}
								</Button>
							</div>
						) : null}
					</section>
				) : null}
			</div>
		</ContentStateTransition>
	)
}

export default NewsFeedSection
