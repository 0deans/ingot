import { Calendar, Newspaper } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { memo } from "react"
import type { NewsArticle } from "@/bindings"
import { formatNewsDate } from "@/features/news/newsModel"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { useAppLocale } from "@/shared/i18n/locale"

const CARD_TRANSITION: Transition = { duration: 0.24, ease: SMOOTH_EASE }

interface NewsArticleCardProps {
	article: NewsArticle
	onReadArticle: (article: NewsArticle) => void
}

const NewsArticleCard = ({ article, onReadArticle }: NewsArticleCardProps) => {
	const locale = useAppLocale()
	const formattedDate = formatNewsDate(article.date, locale)

	return (
		<motion.article
			initial={{ opacity: 0, y: 6 }}
			animate={{ opacity: 1, y: 0 }}
			transition={CARD_TRANSITION}
			className="group flex flex-col overflow-hidden rounded-2xl border border-border bg-card/65 transition-colors hover:border-foreground/20 hover:bg-card"
		>
			<button
				type="button"
				onClick={() => {
					onReadArticle(article)
				}}
				className="flex flex-1 cursor-pointer flex-col text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				<div className="relative aspect-video max-h-60 w-full overflow-hidden border-b border-border bg-foreground/4">
					{article.imageUrl ? (
						<img
							src={article.imageUrl}
							alt={article.title}
							loading="lazy"
							className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
						/>
					) : (
						<div className="flex size-full items-center justify-center text-muted-foreground/40">
							<Newspaper className="size-10" />
						</div>
					)}
				</div>

				<div className="flex flex-1 flex-col gap-2.5 p-4">
					<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
						<div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
							<span
								title={article.category}
								className="inline-block max-w-28 shrink-0 truncate rounded-md border border-sky-500/30 bg-sky-500/12 px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap text-sky-400"
							>
								{article.category}
							</span>
							{article.tag ? (
								<span
									title={article.tag}
									className="min-w-0 truncate rounded-md border border-border bg-foreground/4 px-2 py-0.5 text-[10.5px] whitespace-nowrap text-muted-foreground"
								>
									{article.tag}
								</span>
							) : null}
						</div>
						<span className="inline-flex shrink-0 items-center gap-1 text-[11px] whitespace-nowrap text-muted-foreground">
							<Calendar className="size-3 shrink-0" />
							<span>{formattedDate}</span>
						</span>
					</div>

					<h3
						title={article.title}
						className="line-clamp-2 text-[14px] leading-snug font-semibold text-foreground transition-colors group-hover:text-primary"
					>
						{article.title}
					</h3>

					<p className="line-clamp-3 flex-1 text-[12px] leading-relaxed wrap-break-word text-muted-foreground">
						{article.text}
					</p>
				</div>
			</button>
		</motion.article>
	)
}

NewsArticleCard.displayName = "NewsArticleCard"

export default memo(NewsArticleCard)
