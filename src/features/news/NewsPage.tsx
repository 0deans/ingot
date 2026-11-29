import { useNavigate, useSearch } from "@tanstack/react-router"
import { useCallback, useMemo } from "react"
import { useNewsFeed } from "@/features/news/api/newsApi"
import NewsArticleDetailView from "@/features/news/components/NewsArticleDetailView"
import NewsFeedSection from "@/features/news/components/NewsFeedSection"
import NewsHeader from "@/features/news/components/NewsHeader"
import PatchNoteDetailView from "@/features/news/components/PatchNoteDetailView"

const NewsPage = () => {
	const navigate = useNavigate({ from: "/news" })
	const search = useSearch({ from: "/news" })
	const { data: feed } = useNewsFeed(false)

	const selectedPatchNote = useMemo(() => {
		if (!search.details || !feed) {
			return null
		}
		const found = feed.patchNotes.find((note) => {
			return note.contentPath === search.details
		})
		return found ?? null
	}, [feed, search.details])

	const selectedArticle = useMemo(() => {
		if (!search.articleId || !feed) {
			return null
		}
		const found = feed.articles.find((article) => {
			return article.id === search.articleId
		})
		return found ?? null
	}, [feed, search.articleId])

	const handleCloseDetail = useCallback(() => {
		void navigate({
			search: (prev) => {
				return {
					...prev,
					details: undefined,
					articleId: undefined,
				}
			},
		})
	}, [navigate])

	const handleCreateInstance = useCallback(
		(_version: string) => {
			void navigate({ to: "/instances/new" })
		},
		[navigate],
	)

	if (search.details) {
		return (
			<div className="mx-auto w-full max-w-6xl pb-6">
				<PatchNoteDetailView
					contentPath={search.details}
					initialSummary={selectedPatchNote}
					onBack={handleCloseDetail}
					onCreateInstance={handleCreateInstance}
				/>
			</div>
		)
	}

	if (search.articleId) {
		return (
			<div className="mx-auto w-full max-w-6xl pb-6">
				<NewsArticleDetailView
					articleId={search.articleId}
					initialArticle={selectedArticle}
					onBack={handleCloseDetail}
				/>
			</div>
		)
	}

	return (
		<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 pb-6">
			<NewsHeader />
			<NewsFeedSection />
		</div>
	)
}

export default NewsPage
