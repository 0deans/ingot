import { Link } from "@tanstack/react-router"
import { ArrowLeft, Compass } from "lucide-react"
import { useTranslation } from "react-i18next"

const NotFoundView = () => {
	const { t } = useTranslation()

	return (
		<div className="flex min-h-full w-full flex-1 flex-col items-center justify-center py-4 text-center select-none sm:p-6">
			<div className="ingot-glass flex w-full max-w-md flex-col items-center rounded-2xl p-5 sm:p-6">
				<div className="flex size-11 items-center justify-center rounded-2xl border border-amber-500/25 bg-amber-500/15 text-amber-500">
					<Compass className="size-5" />
				</div>

				<span className="mt-4 max-w-full rounded-lg bg-black/5 px-2.5 py-0.5 font-mono text-[11px] leading-snug font-semibold text-muted-foreground dark:bg-white/6">
					{t("errors.notFound.badge")}
				</span>

				<h1 className="mt-2.5 text-base font-semibold text-foreground">
					{t("errors.notFound.title")}
				</h1>

				<p className="mt-1.5 text-xs leading-relaxed text-balance text-muted-foreground">
					{t("errors.notFound.description")}
				</p>

				<Link
					to="/"
					title={t("errors.notFound.returnToPlay")}
					className="mt-5 inline-flex h-8 max-w-full shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-semibold whitespace-nowrap text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
				>
					<ArrowLeft className="size-3.5 shrink-0" />
					<span className="truncate">{t("errors.notFound.returnToPlay")}</span>
				</Link>
			</div>
		</div>
	)
}

export default NotFoundView
