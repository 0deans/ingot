import { AlertCircle, ArrowLeft, Calendar, ExternalLink, Loader2, RefreshCw } from "lucide-react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { NewsArticle } from "@/bindings"
import { useArticleDetails } from "@/features/news/api/newsApi"
import { formatNewsDate } from "@/features/news/newsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { useAppLocale } from "@/shared/i18n/locale"
import { sanitizeHtml } from "@/shared/lib/sanitizeHtml"
import { Button } from "@/shared/ui/button"

interface NewsArticleDetailBodyProps {
	isLoading: boolean
	isError: boolean
	hasDetails: boolean
	error: unknown
	sanitizedBody: string
	summaryText: string
	readMoreUrl: string
	onRetry: () => void
}

const NewsArticleDetailBody = ({
	isLoading,
	isError,
	hasDetails,
	error,
	sanitizedBody,
	summaryText,
	readMoreUrl,
	onRetry,
}: NewsArticleDetailBodyProps) => {
	const { t } = useTranslation()

	if (isLoading && !hasDetails) {
		return (
			<div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card/65 p-10 text-xs text-muted-foreground">
				<Loader2 className="size-4 animate-spin text-primary" />
				<span>{t("news.detail.loading")}</span>
			</div>
		)
	}

	if (isError && !hasDetails) {
		return (
			<div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-8 text-center">
				<AlertCircle className="size-6 text-destructive" />
				<div className="space-y-1">
					<p className="text-sm font-semibold text-foreground">{t("news.detail.loadError")}</p>
					<p className="text-xs text-muted-foreground">
						{getApiErrorMessage(error, t("news.detail.loadError"))}
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={onRetry}
					className="cursor-pointer rounded-xl text-xs"
				>
					<RefreshCw className="size-3.5 shrink-0" />
					<span>{t("news.actions.retry")}</span>
				</Button>
			</div>
		)
	}

	if (sanitizedBody.length > 0) {
		return (
			<div className="rounded-2xl border border-border bg-card p-5 md:p-6">
				<div className="news-prose" dangerouslySetInnerHTML={{ __html: sanitizedBody }} />
			</div>
		)
	}

	return (
		<div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5">
			{summaryText ? (
				<p className="text-sm leading-relaxed text-foreground/90">{summaryText}</p>
			) : null}
			<p className="text-xs text-muted-foreground">{t("news.detail.noFullBody")}</p>
			{readMoreUrl ? (
				<div>
					<a
						href={readMoreUrl}
						target="_blank"
						rel="noreferrer"
						className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3 text-xs font-semibold whitespace-nowrap text-primary-foreground transition-opacity hover:opacity-90"
					>
						<span>{t("news.actions.viewOnMinecraftNet")}</span>
						<ExternalLink className="size-3.5 shrink-0" />
					</a>
				</div>
			) : null}
		</div>
	)
}

interface NewsArticleDetailViewProps {
	articleId: string
	initialArticle: NewsArticle | null
	onBack: () => void
}

const NewsArticleDetailView = ({
	articleId,
	initialArticle,
	onBack,
}: NewsArticleDetailViewProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const { data: details, isLoading, isError, error, refetch } = useArticleDetails(articleId)

	const rawBodyHtml = details?.bodyHtml ?? null
	const sanitizedBody = useMemo(() => {
		if (!rawBodyHtml) {
			return ""
		}
		return sanitizeHtml(rawBodyHtml)
	}, [rawBodyHtml])

	const title = details?.title ?? initialArticle?.title ?? ""
	const category = details?.category ?? initialArticle?.category ?? ""
	const tag = details?.tag ?? initialArticle?.tag ?? null
	const date = details?.date ?? initialArticle?.date ?? ""
	const summaryText = details?.text ?? initialArticle?.text ?? ""
	const imageUrl = details?.imageUrl ?? initialArticle?.imageUrl ?? null
	const readMoreUrl = details?.readMoreUrl ?? initialArticle?.readMoreUrl ?? ""

	return (
		<div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					onClick={onBack}
					className="cursor-pointer rounded-xl px-2.5 text-xs"
				>
					<ArrowLeft className="size-3.5 shrink-0" />
					<span>{t("news.backToUpdates")}</span>
				</Button>

				{readMoreUrl ? (
					<a
						href={readMoreUrl}
						target="_blank"
						rel="noreferrer"
						className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-border bg-card/70 px-3 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-foreground/6"
					>
						<span>{t("news.actions.viewOnMinecraftNet")}</span>
						<ExternalLink className="size-3.5 shrink-0" />
					</a>
				) : null}
			</div>

			<header className="flex flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-card">
				{imageUrl ? (
					<div className="aspect-21/9 max-h-80 w-full overflow-hidden border-b border-border bg-foreground/4">
						<img src={imageUrl} alt={title} className="size-full object-cover" />
					</div>
				) : null}

				<div className="flex flex-col gap-2 p-5">
					<div className="flex flex-wrap items-center gap-2">
						{category ? (
							<span className="inline-flex items-center rounded-md border border-sky-500/30 bg-sky-500/12 px-2 py-0.5 text-[11px] font-semibold text-sky-400">
								{category}
							</span>
						) : null}
						{tag ? (
							<span className="rounded-md border border-border bg-foreground/4 px-2 py-0.5 text-[11px] text-muted-foreground">
								{tag}
							</span>
						) : null}
						{date ? (
							<span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
								<Calendar className="size-3.5 shrink-0" />
								<span>{formatNewsDate(date, locale)}</span>
							</span>
						) : null}
					</div>

					{title ? (
						<h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>
					) : null}
					{summaryText && sanitizedBody.length > 0 ? (
						<p className="text-xs leading-relaxed text-muted-foreground">{summaryText}</p>
					) : null}
				</div>
			</header>

			<NewsArticleDetailBody
				isLoading={isLoading}
				isError={isError}
				hasDetails={Boolean(details)}
				error={error}
				sanitizedBody={sanitizedBody}
				summaryText={summaryText}
				readMoreUrl={readMoreUrl}
				onRetry={() => {
					void refetch()
				}}
			/>
		</div>
	)
}

export default NewsArticleDetailView
