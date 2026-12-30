import { Calendar } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import type { PatchNoteSummary } from "@/bindings"
import { formatNewsDate, isReleasePatchNote } from "@/features/news/newsModel"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"

const CARD_TRANSITION: Transition = { duration: 0.24, ease: SMOOTH_EASE }

interface PatchNoteCardProps {
	note: PatchNoteSummary
	onReadNotes: (note: PatchNoteSummary) => void
}

const PatchNoteCard = ({ note, onReadNotes }: PatchNoteCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const isRelease = isReleasePatchNote(note)
	const badgeClassName = cn(
		"inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap",
		isRelease
			? "border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
			: "border-amber-500/30 bg-amber-500/12 text-amber-400",
	)
	const badgeLabel = isRelease ? t("news.categories.release") : t("news.categories.snapshot")
	const formattedDate = formatNewsDate(note.date, locale)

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
					onReadNotes(note)
				}}
				className="flex flex-1 cursor-pointer flex-col text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				{note.imageUrl ? (
					<div className="relative aspect-video max-h-60 w-full overflow-hidden border-b border-border bg-foreground/4">
						<img
							src={note.imageUrl}
							alt={note.title}
							loading="lazy"
							className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
						/>
					</div>
				) : null}

				<div className="flex flex-1 flex-col gap-2.5 p-4">
					<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
						<div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
							<span className={badgeClassName}>{badgeLabel}</span>
							<span
								title={note.version}
								className="min-w-0 truncate rounded-md border border-border bg-foreground/4 px-2 py-0.5 font-mono text-[10.5px] whitespace-nowrap text-muted-foreground"
							>
								{note.version}
							</span>
						</div>
						<span className="inline-flex shrink-0 items-center gap-1 text-[11px] whitespace-nowrap text-muted-foreground">
							<Calendar className="size-3 shrink-0" />
							<span>{formattedDate}</span>
						</span>
					</div>

					<h3
						title={note.title}
						className="line-clamp-2 text-[14px] leading-snug font-semibold text-foreground transition-colors group-hover:text-primary"
					>
						{note.title}
					</h3>

					{note.shortText ? (
						<p className="line-clamp-3 flex-1 text-[12px] leading-relaxed wrap-break-word text-muted-foreground">
							{note.shortText}
						</p>
					) : (
						<div className="flex-1" />
					)}
				</div>
			</button>
		</motion.article>
	)
}

PatchNoteCard.displayName = "PatchNoteCard"

export default memo(PatchNoteCard)
