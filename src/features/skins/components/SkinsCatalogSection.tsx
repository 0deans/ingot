import { useNavigate, useSearch } from "@tanstack/react-router"
import { AlertCircle, ChevronLeft, ChevronRight, Loader2, RefreshCw, Shirt } from "lucide-react"
import { useCallback, useDeferredValue, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import { useElySkins } from "@/features/skins/api/skinsApi"
import SkinCard from "@/features/skins/components/SkinCard"
import {
	buildMySkinsList,
	mapElyItemToDisplay,
	mapModelFilterToBackendParam,
	mapSortToBackendParam,
	sortElySkinsPage,
	type SkinDisplayItem,
	type SkinModelFilter,
	type SkinSortOption,
	type SkinsTab,
} from "@/features/skins/skinsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { Button } from "@/shared/ui/button"

interface SkinsCatalogSectionProps {
	selectedSkinKey: string | null
	onSelectSkin: (skin: SkinDisplayItem) => void
}

const SkinsCatalogSection = ({ selectedSkinKey, onSelectSkin }: SkinsCatalogSectionProps) => {
	const { t } = useTranslation()
	const navigate = useNavigate({ from: "/skins" })
	const search = useSearch({
		from: "/skins",
		select: (state) => {
			return {
				tab: state.tab ?? "catalog",
				q: state.q ?? "",
				sort: state.sort ?? "wearers",
				model: state.model ?? "any",
				page: state.page ?? 1,
			}
		},
	})
	const { activeAccount } = useActiveAccount()

	const tab: SkinsTab = search.tab
	const searchQuery = search.q
	const sort: SkinSortOption = search.sort
	const model: SkinModelFilter = search.model
	const page = search.page

	const deferredQuery = useDeferredValue(searchQuery)

	const catalogParams = useMemo(() => {
		const trimmed = deferredQuery.trim()
		return {
			page,
			query: trimmed.length > 0 ? trimmed : null,
			sort: mapSortToBackendParam(sort),
			model: mapModelFilterToBackendParam(model),
			uploader: null,
		}
	}, [deferredQuery, model, page, sort])

	const myElyParams = useMemo(() => {
		return {
			page: 1,
			query: null,
			sort: "time",
			model: null,
			uploader: activeAccount?.type === "Ely.by" ? activeAccount.username : null,
		}
	}, [activeAccount])

	const catalogQuery = useElySkins(catalogParams, tab === "catalog")
	const myElyQuery = useElySkins(
		myElyParams,
		tab === "my-skins" && activeAccount?.type === "Ely.by",
	)

	const items = useMemo<SkinDisplayItem[]>(() => {
		if (tab === "my-skins") {
			const uploads = myElyQuery.data?.items ?? []
			return buildMySkinsList(activeAccount, uploads, model, deferredQuery)
		}
		const rawItems = catalogQuery.data?.items ?? []
		const sorted = sortElySkinsPage(rawItems, sort)
		return sorted.map((entry) => {
			return mapElyItemToDisplay(entry)
		})
	}, [
		activeAccount,
		catalogQuery.data?.items,
		deferredQuery,
		model,
		myElyQuery.data?.items,
		sort,
		tab,
	])

	const handlePageChange = useCallback(
		(nextPage: number) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						page: nextPage <= 1 ? undefined : nextPage,
					}
				},
			})
		},
		[navigate],
	)

	const isLoading = tab === "catalog" ? catalogQuery.isLoading : myElyQuery.isLoading
	const isPlaceholderData =
		tab === "catalog" ? catalogQuery.isPlaceholderData : myElyQuery.isPlaceholderData
	const isError = tab === "catalog" ? catalogQuery.isError : myElyQuery.isError
	const error = tab === "catalog" ? catalogQuery.error : myElyQuery.error
	const lastPage = tab === "catalog" ? (catalogQuery.data?.lastPage ?? 1) : 1

	if (isLoading && items.length === 0) {
		return (
			<ContentStateTransition stateKey={`skins-loading-${tab}`}>
				<div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card/65 p-12 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin text-primary" />
					<span>{t("skins.loading")}</span>
				</div>
			</ContentStateTransition>
		)
	}

	if (isError && items.length === 0) {
		return (
			<ContentStateTransition stateKey={`skins-error-${tab}`}>
				<div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-destructive/12 text-destructive">
						<AlertCircle className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{t("skins.loadError")}</p>
						<p className="max-w-md text-xs text-muted-foreground">
							{getApiErrorMessage(error, t("skins.loadErrorDescription"))}
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							if (tab === "catalog") {
								void catalogQuery.refetch()
							} else {
								void myElyQuery.refetch()
							}
						}}
						className="cursor-pointer rounded-xl px-3.5 text-xs"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("skins.retry")}</span>
					</Button>
				</div>
			</ContentStateTransition>
		)
	}

	if (items.length === 0) {
		const emptyTitle =
			tab === "my-skins" ? t("skins.emptyMySkinsTitle") : t("skins.emptyCatalogTitle")
		const emptyDesc =
			tab === "my-skins" ? t("skins.emptyMySkinsDescription") : t("skins.emptyCatalogDescription")

		return (
			<ContentStateTransition stateKey={`skins-empty-${tab}`}>
				<div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-border bg-card/45 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
						<Shirt className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{emptyTitle}</p>
						<p className="max-w-sm text-xs text-muted-foreground">{emptyDesc}</p>
					</div>
				</div>
			</ContentStateTransition>
		)
	}

	return (
		<ContentStateTransition stateKey="skins-list">
			<div className="flex flex-col gap-4">
				<div
					className={
						isPlaceholderData
							? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,155px),1fr))] gap-3 opacity-60 transition-opacity"
							: "grid grid-cols-[repeat(auto-fill,minmax(min(100%,155px),1fr))] gap-3 transition-opacity"
					}
				>
					{items.map((skin) => {
						return (
							<SkinCard
								key={skin.key}
								skin={skin}
								isSelected={selectedSkinKey === skin.key}
								onSelect={onSelectSkin}
							/>
						)
					})}
				</div>

				{tab === "catalog" && lastPage > 1 ? (
					<div className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-card/65 px-3 py-2">
						<Button
							type="button"
							variant="outline"
							size="xs"
							disabled={page <= 1}
							onClick={() => {
								handlePageChange(page - 1)
							}}
							className="cursor-pointer rounded-xl px-2.5 text-xs"
						>
							<ChevronLeft className="size-3.5 shrink-0" />
							<span>{t("skins.pagination.previous")}</span>
						</Button>

						<span className="text-xs font-medium text-muted-foreground tabular-nums">
							{t("skins.pagination.pageOf", { page, total: lastPage })}
						</span>

						<Button
							type="button"
							variant="outline"
							size="xs"
							disabled={page >= lastPage}
							onClick={() => {
								handlePageChange(page + 1)
							}}
							className="cursor-pointer rounded-xl px-2.5 text-xs"
						>
							<span>{t("skins.pagination.next")}</span>
							<ChevronRight className="size-3.5 shrink-0" />
						</Button>
					</div>
				) : null}
			</div>
		</ContentStateTransition>
	)
}

export default SkinsCatalogSection
