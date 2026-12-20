import { Link } from "@tanstack/react-router"
import { Package } from "lucide-react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentItem } from "@/bindings"
import DownloadCount from "@/features/modpacks/components/DownloadCount"
import type { ModpacksRouteSearch } from "@/features/modpacks/search"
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

	return (
		<article className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4">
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
					disabled={!interactive}
					onClick={() => {
						onInstall(item)
					}}
					className="rounded-lg text-xs"
				>
					{t("common.install")}
				</Button>
			</div>
		</article>
	)
}

ModpackCard.displayName = "ModpackCard"

export default memo(ModpackCard)
