import { Link } from "@tanstack/react-router"
import { Loader2, Package } from "lucide-react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentItem } from "@/bindings"
import DownloadCount from "@/features/modpacks/components/DownloadCount"
import type { ModpacksRouteSearch } from "@/features/modpacks/search"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { formatContentSource } from "@/shared/i18n/domainLabels"
import { formatDate, formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import {
	buildContentProjectKey,
	findActiveInstallForProject,
	resolveInstallProgressPct,
	useContentInstallStore,
} from "@/shared/stores/useContentInstallStore"
import { Button } from "@/shared/ui/button"

interface ModpackCardProps {
	item: UnifiedContentItem
	search: ModpacksRouteSearch
	interactive: boolean
	onInstall: (item: UnifiedContentItem) => void
}

const ModpackCard = ({ item, search, interactive, onInstall }: ModpackCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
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
			percent: formatPercent(progressPct / 100, locale, { maximumFractionDigits: 0 }),
		})
	} else if (isInstalling) {
		buttonLabel = t("modpacks.installing")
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
				<div className="min-w-0 flex-1">
					{interactive ? (
						<Link
							to="/modpacks/$source/$projectId"
							params={{ source: item.source, projectId: item.id }}
							search={search}
							title={item.title}
							className="line-clamp-2 text-sm leading-snug font-semibold wrap-break-word text-foreground hover:text-primary"
						>
							{item.title}
						</Link>
					) : (
						<span
							title={item.title}
							className="line-clamp-2 text-sm leading-snug font-semibold wrap-break-word text-foreground"
						>
							{item.title}
						</span>
					)}
					<p className="mt-1 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
						{item.author ? (
							<>
								<span title={item.author} className="min-w-0 truncate">
									{item.author}
								</span>
								<span aria-hidden="true" className="shrink-0">
									·
								</span>
							</>
						) : null}
						<span className="shrink-0 whitespace-nowrap">
							{formatContentSource(item.source, t)}
						</span>
					</p>
				</div>
			</div>
			<p className="line-clamp-3 flex-1 text-xs wrap-break-word text-muted-foreground">
				{item.description}
			</p>
			<div className="flex flex-wrap gap-1">
				{item.categories.slice(0, 3).map((category) => {
					return (
						<span
							key={category}
							title={category}
							className="max-w-full truncate rounded-md bg-foreground/5 px-1.5 py-0.5 text-[10px]"
						>
							{category}
						</span>
					)
				})}
			</div>
			<div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
				<div className="flex min-w-0 flex-col gap-0.5">
					<DownloadCount count={item.downloads} />
					{item.dateModified ? (
						<span className="truncate">{formatDate(item.dateModified, locale)}</span>
					) : null}
				</div>
				<Button
					type="button"
					size="sm"
					variant={isInstalling ? "secondary" : "default"}
					disabled={!interactive}
					onClick={() => {
						onInstall(item)
					}}
					className="shrink-0 cursor-pointer rounded-xl text-xs font-medium whitespace-nowrap tabular-nums"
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
