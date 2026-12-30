import { getRouteApi } from "@tanstack/react-router"
import { AlertCircle, PackageSearch } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentItem } from "@/bindings"
import { useContentSearch } from "@/features/modpacks/api/contentApi"
import ModpackCard from "@/features/modpacks/components/ModpackCard"
import ModpacksLoading from "@/features/modpacks/components/ModpacksLoading"
import VersionInstallDrawer from "@/features/modpacks/components/VersionInstallDrawer"
import { MODPACKS_PAGE_SIZE } from "@/features/modpacks/contentSearchParams"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Button } from "@/shared/ui/button"

const modpacksRoute = getRouteApi("/modpacks/")

const ModpacksResults = () => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const navigate = modpacksRoute.useNavigate()
	const search = modpacksRoute.useSearch()
	const results = useContentSearch(search)

	const [selectedItem, setSelectedItem] = useState<UnifiedContentItem | null>(null)

	const page = search.page ?? 1
	const items = results.data?.items ?? []
	const hasActiveFilters = Boolean(
		search.q?.trim() ||
		(search.source && search.source !== "all") ||
		search.version ||
		search.loader,
	)

	if (results.isPending) {
		return (
			<ContentStateTransition stateKey="modpacks-loading">
				<ModpacksLoading variant="catalog" />
			</ContentStateTransition>
		)
	}

	if (results.isError && !results.data) {
		return (
			<ContentStateTransition stateKey="modpacks-error">
				<div
					role="alert"
					className="flex flex-col items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-8 text-center"
				>
					<AlertCircle className="size-5 text-destructive" />
					<p className="text-sm">{getApiErrorMessage(results.error, t("modpacks.loadError"))}</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							void results.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			</ContentStateTransition>
		)
	}

	if (items.length === 0) {
		return (
			<ContentStateTransition stateKey="modpacks-empty">
				<div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-card/45 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
						<PackageSearch className="size-5" />
					</div>
					<p className="text-sm font-semibold text-foreground">{t("modpacks.noResults")}</p>
					{hasActiveFilters ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => {
								void navigate({
									search: {
										category: search.category,
										instance: search.instance,
									},
								})
							}}
							className="cursor-pointer rounded-xl px-3.5 text-xs"
						>
							{t("modpacks.clearFilters")}
						</Button>
					) : null}
				</div>
			</ContentStateTransition>
		)
	}

	return (
		<ContentStateTransition stateKey="modpacks-results">
			<div className="flex flex-col gap-4">
				<AnimatedCollapse show={results.isError}>
					<p role="alert" className="text-xs text-destructive">
						{getApiErrorMessage(results.error, t("modpacks.loadError"))}{" "}
						<Button
							variant="link"
							size="sm"
							disabled={!results.isError}
							onClick={() => {
								void results.refetch()
							}}
						>
							{t("common.retry")}
						</Button>
					</p>
				</AnimatedCollapse>
				<div
					aria-busy={results.isFetching}
					className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3"
				>
					{items.map((item) => {
						return (
							<ModpackCard
								key={`${item.source}:${item.id}`}
								item={item}
								search={search}
								interactive={!results.isPlaceholderData}
								onInstall={setSelectedItem}
							/>
						)
					})}
				</div>
				<div className="flex flex-wrap items-center justify-center gap-3">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={page <= 1 || results.isPlaceholderData}
						onClick={() => {
							void navigate({
								search: (previous) => {
									return { ...previous, page: page - 1 }
								},
							})
						}}
					>
						{t("common.previous")}
					</Button>
					<span className="text-xs">{formatNumber(page, locale)}</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={
							!results.data ||
							page * MODPACKS_PAGE_SIZE >= results.data.totalHits ||
							results.isPlaceholderData
						}
						onClick={() => {
							void navigate({
								search: (previous) => {
									return { ...previous, page: page + 1 }
								},
							})
						}}
					>
						{t("common.next")}
					</Button>
				</div>
				{selectedItem ? (
					<VersionInstallDrawer
						item={selectedItem}
						targetInstanceId={search.instance}
						onClose={() => {
							setSelectedItem(null)
						}}
					/>
				) : null}
			</div>
		</ContentStateTransition>
	)
}

export default ModpacksResults
