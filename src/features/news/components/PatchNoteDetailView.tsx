import {
	AlertCircle,
	ArrowLeft,
	Calendar,
	ExternalLink,
	Loader2,
	Plus,
	RefreshCw,
} from "lucide-react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { PatchNoteSummary } from "@/bindings"
import { usePatchNoteDetails } from "@/features/news/api/newsApi"
import {
	formatNewsDate,
	getMinecraftNetArticleUrl,
	isReleasePatchNote,
} from "@/features/news/newsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { useAppLocale } from "@/shared/i18n/locale"
import { sanitizeHtml } from "@/shared/lib/sanitizeHtml"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

interface PatchNoteDetailBodyProps {
	isLoading: boolean
	isError: boolean
	hasDetails: boolean
	error: unknown
	sanitizedBody: string
	onRetry: () => void
}

const PatchNoteDetailBody = ({
	isLoading,
	isError,
	hasDetails,
	error,
	sanitizedBody,
	onRetry,
}: PatchNoteDetailBodyProps) => {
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

	return (
		<div className="rounded-2xl border border-border bg-card p-5 md:p-6">
			<div className="news-prose" dangerouslySetInnerHTML={{ __html: sanitizedBody }} />
		</div>
	)
}

interface PatchNoteDetailViewProps {
	contentPath: string
	initialSummary: PatchNoteSummary | null
	onBack: () => void
	onCreateInstance: (version: string) => void
}

const PatchNoteDetailView = ({
	contentPath,
	initialSummary,
	onBack,
	onCreateInstance,
}: PatchNoteDetailViewProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const { data: details, isLoading, isError, error, refetch } = usePatchNoteDetails(contentPath)

	const rawBodyHtml = details?.bodyHtml ?? null
	const sanitizedBody = useMemo(() => {
		if (!rawBodyHtml) {
			return ""
		}
		return sanitizeHtml(rawBodyHtml)
	}, [rawBodyHtml])

	const title = details?.title ?? initialSummary?.title ?? ""
	const version = details?.version ?? initialSummary?.version ?? ""
	const date = details?.date ?? initialSummary?.date ?? ""
	const imageUrl = details?.imageUrl ?? initialSummary?.imageUrl ?? null
	const patchType = details?.patchType ?? initialSummary?.patchType ?? "release"
	const isRelease = isReleasePatchNote({
		id: "",
		title,
		version,
		patchType,
		date,
		shortText: "",
		imageUrl,
		contentPath,
	})
	const badgeClassName = cn(
		"inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold",
		isRelease
			? "border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
			: "border-amber-500/30 bg-amber-500/12 text-amber-400",
	)
	const externalUrl = getMinecraftNetArticleUrl(title, version)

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

				<div className="flex items-center gap-2">
					{version ? (
						<Button
							type="button"
							size="sm"
							onClick={() => {
								onCreateInstance(version)
							}}
							className="cursor-pointer rounded-xl text-xs"
						>
							<Plus className="size-3.5 shrink-0" />
							<span>{t("news.actions.createInstance")}</span>
						</Button>
					) : null}
					<a
						href={externalUrl}
						target="_blank"
						rel="noreferrer"
						className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-border bg-card/70 px-3 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-foreground/6"
					>
						<span>{t("news.actions.viewOnMinecraftNet")}</span>
						<ExternalLink className="size-3.5 shrink-0" />
					</a>
				</div>
			</div>

			<header className="flex flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-card">
				{imageUrl ? (
					<div className="aspect-21/9 max-h-80 w-full overflow-hidden border-b border-border bg-foreground/4">
						<img src={imageUrl} alt={title} className="size-full object-cover" />
					</div>
				) : null}

				<div className="flex flex-col gap-2 p-5">
					<div className="flex flex-wrap items-center gap-2">
						<span className={badgeClassName}>
							{isRelease ? t("news.categories.release") : t("news.categories.snapshot")}
						</span>
						{version ? (
							<span className="rounded-md border border-border bg-foreground/4 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
								{version}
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
				</div>
			</header>

			<PatchNoteDetailBody
				isLoading={isLoading}
				isError={isError}
				hasDetails={Boolean(details)}
				error={error}
				sanitizedBody={sanitizedBody}
				onRetry={() => {
					void refetch()
				}}
			/>

			{version ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4">
					<div className="min-w-0 flex-1">
						<p className="text-sm font-semibold text-foreground">
							{t("news.detail.readyToPlayTitle", { version })}
						</p>
						<p className="text-xs text-muted-foreground">
							{t("news.detail.readyToPlayDescription")}
						</p>
					</div>
					<Button
						type="button"
						size="sm"
						onClick={() => {
							onCreateInstance(version)
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						<Plus className="size-3.5 shrink-0" />
						<span>{t("news.actions.createInstance")}</span>
					</Button>
				</div>
			) : null}
		</div>
	)
}

export default PatchNoteDetailView
