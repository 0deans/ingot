import { Link } from "@tanstack/react-router"
import { Loader2, Package } from "lucide-react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentItem } from "@/bindings"
import DownloadCount from "@/features/modpacks/components/DownloadCount"
import type { ModpacksRouteSearch } from "@/features/modpacks/search"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import {
	buildContentProjectKey,
	findActiveInstallForProject,
	resolveInstallProgressPct,
	useContentInstallStore,
} from "@/shared/stores/useContentInstallStore"
import { Button } from "@/shared/ui/button"

const dateFormattersByLocale = new Map<string, Intl.DateTimeFormat>()

const formatModifiedDate = (value: string, locale: string): string => {
	let formatter = dateFormattersByLocale.get(locale)
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale)
		dateFormattersByLocale.set(locale, formatter)
	}
	return formatter.format(new Date(value))
}

interface ModpackCardProps {
	item: UnifiedContentItem
	search: ModpacksRouteSearch
	interactive: boolean
	onInstall: (item: UnifiedContentItem) => void
}

const ModpackCard = ({ item, search, interactive, onInstall }: ModpackCardProps) => {
	const { t, i18n } = useTranslation()
	const locale = i18n.resolvedLanguage ?? i18n.language
	const projectKey = buildContentProjectKey(item.source, item.id)

	const activeInstall = useContentInstallStore((state) => {
		return findActiveInstallForProject(state.activeInstalls, projectKey)
	})
	const trackingId = activeInstall?.trackingId
	const progress = useInstanceRuntimeStore((state) => {
		return trackingId ? state.progressByInstance[trackingId] : undefined
	})

	const isInstalling = activeInstall !== undefined
	const progressPct = resolveInstallProgressPct(progress?.percentage)
	let buttonLabel = t("common.install")
	if (isInstalling && progressPct !== null) {
		buttonLabel = t("modpacks.installingPercent", {
			defaultValue: "Installing… {{percent}}%",
			percent: progressPct,
		})
	} else if (isInstalling) {
		buttonLabel = t("modpacks.installing", { defaultValue: "Installing…" })
	}

	return (
		<article className="relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-card/65 p-4">
			<div className="flex items-start gap-3">
				{item.iconUrl ? (
					<img
						src={item.iconUrl}
						alt=""
						width={48}
						height={48}
						loading="lazy"
						decoding="async"
						className="size-12 shrink-0 rounded-xl object-cover"
					/>
				) : (
					<Package className="size-12 shrink-0 rounded-xl bg-foreground/5 p-3" />
				)}
				<div className="min-w-0">
					{interactive ? (
						<Link
							to="/modpacks/$source/$projectId"
							params={{ source: item.source, projectId: item.id }}
							search={search}
							className="font-semibold wrap-break-word text-foreground hover:text-primary"
						>
							{item.title}
						</Link>
					) : (
						<span className="font-semibold wrap-break-word text-foreground">{item.title}</span>
					)}
					<p className="text-xs wrap-break-word text-muted-foreground">
						{item.author} · {item.source}
					</p>
				</div>
			</div>
			<p className="line-clamp-3 flex-1 text-xs text-muted-foreground">{item.description}</p>
			<div className="flex flex-wrap gap-1">
				{item.categories.slice(0, 3).map((category) => {
					return (
						<span key={category} className="rounded-md bg-foreground/5 px-1.5 py-0.5 text-[10px]">
							{category}
						</span>
					)
				})}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<DownloadCount count={item.downloads} />
					{item.dateModified ? <span>{formatModifiedDate(item.dateModified, locale)}</span> : null}
				</div>
				<Button
					type="button"
					size="sm"
					variant={isInstalling ? "secondary" : "default"}
					disabled={!interactive}
					onClick={() => {
						onInstall(item)
					}}
					className="cursor-pointer rounded-xl text-xs font-medium tabular-nums"
				>
					{isInstalling ? (
						<Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-primary" />
					) : null}
					<span>{buttonLabel}</span>
				</Button>
			</div>
			{isInstalling ? (
				<div
					aria-hidden="true"
					className="absolute inset-x-0 bottom-0 h-1 overflow-hidden bg-foreground/10"
				>
					{progressPct !== null ? (
						<div
							className="h-full bg-primary transition-[width] duration-200 ease-out"
							style={{ width: `${progressPct}%` }}
						/>
					) : (
						<div className="h-full w-2/5 animate-pulse bg-primary/75 motion-reduce:animate-none" />
					)}
				</div>
			) : null}
		</article>
	)
}

ModpackCard.displayName = "ModpackCard"

export default memo(ModpackCard)
