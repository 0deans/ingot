import { useQueryClient } from "@tanstack/react-query"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { RefreshCw } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { ACCOUNT_TYPE_LABEL_KEYS } from "@/features/accounts/accountModel"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import { skinKeys } from "@/features/skins/api/skinsApi"
import {
	isSkinModelFilter,
	isSkinSortOption,
	type SkinModelFilter,
	type SkinSortOption,
	type SkinsTab,
} from "@/features/skins/skinsModel"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

const SORT_TRANSITION: Transition = { duration: 0.2, ease: SMOOTH_EASE }

const SkinsToolbar = () => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const navigate = useNavigate({ from: "/skins" })
	const search = useSearch({
		from: "/skins",
		select: (state) => {
			return {
				tab: state.tab ?? "catalog",
				q: state.q ?? "",
				sort: state.sort ?? "wearers",
				model: state.model ?? "any",
			}
		},
	})
	const { activeAccount } = useActiveAccount()

	const [isRefreshing, setIsRefreshing] = useState(false)
	const [queryInput, setQueryInput] = useState(search.q)
	const [previousUrlQuery, setPreviousUrlQuery] = useState(search.q)

	const tab: SkinsTab = search.tab
	const sort: SkinSortOption = search.sort
	const model: SkinModelFilter = search.model

	if (search.q !== previousUrlQuery) {
		setPreviousUrlQuery(search.q)
		setQueryInput(search.q)
	}

	useEffect(() => {
		const trimmed = queryInput.trim()
		if (trimmed === search.q) {
			return
		}
		const timer = window.setTimeout(() => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						q: trimmed.length > 0 ? trimmed : undefined,
						page: undefined,
					}
				},
				replace: true,
			})
		}, 300)
		return () => {
			window.clearTimeout(timer)
		}
	}, [navigate, queryInput, search.q])

	const tabOptions = useMemo<SegmentedOption<SkinsTab>[]>(() => {
		return [
			{ value: "catalog", label: t("skins.tabs.catalog") },
			{ value: "my-skins", label: t("skins.tabs.mySkins") },
			{ value: "upload", label: t("skins.tabs.upload") },
		]
	}, [t])

	const modelLabels: Record<SkinModelFilter, string> = {
		any: t("skins.modelFilter.any"),
		classic: t("skins.modelFilter.classic"),
		slim: t("skins.modelFilter.slim"),
	}

	const sortLabels: Record<SkinSortOption, string> = {
		wearers: t("skins.sorts.wearers"),
		latest: t("skins.sorts.latest"),
		views: t("skins.sorts.views"),
		cubes: t("skins.sorts.cubes"),
	}

	const subtitle = activeAccount
		? t("skins.subtitleWithAccount", {
				username: activeAccount.username,
				accountType: t(ACCOUNT_TYPE_LABEL_KEYS[activeAccount.type]),
			})
		: t("skins.subtitle")

	const handleTabChange = useCallback(
		(nextTab: SkinsTab) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						tab: nextTab === "catalog" ? undefined : nextTab,
						page: undefined,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleSearchChange = useCallback((nextQuery: string) => {
		setQueryInput(nextQuery)
	}, [])

	const handleModelChange = useCallback(
		(value: string | null) => {
			if (value === null || !isSkinModelFilter(value)) {
				return
			}
			void navigate({
				search: (prev) => {
					return {
						...prev,
						model: value === "any" ? undefined : value,
						page: undefined,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleSortChange = useCallback(
		(value: string | null) => {
			if (value === null || !isSkinSortOption(value)) {
				return
			}
			void navigate({
				search: (prev) => {
					return {
						...prev,
						sort: value === "wearers" ? undefined : value,
						page: undefined,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleRefresh = useCallback(async () => {
		setIsRefreshing(true)
		try {
			await queryClient.invalidateQueries({ queryKey: skinKeys.elyCatalogAll() })
		} finally {
			setIsRefreshing(false)
		}
	}, [queryClient])

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="min-w-48 flex-1">
					<h1 className="text-lg font-semibold tracking-tight text-foreground">
						{t("skins.title")}
					</h1>
					<p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
				</div>

				<SegmentedControl
					value={tab}
					onChange={handleTabChange}
					options={tabOptions}
					tone="emerald"
					layoutId="skins-page-tabs"
					className="w-full overflow-x-auto sm:w-fit"
				/>
			</div>

			<AnimatedCollapse show={tab !== "upload"}>
				<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 p-0.5 @2xl/skins:flex">
					<div className="min-w-0 sm:flex-1">
						<SearchInput
							value={queryInput}
							onChange={handleSearchChange}
							placeholder={t("skins.searchPlaceholder")}
						/>
					</div>

					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={isRefreshing}
						aria-label={t("skins.refreshAria")}
						onClick={() => {
							void handleRefresh()
						}}
						className="h-9 shrink-0 cursor-pointer rounded-xl px-3 text-xs md:h-8 @2xl/skins:order-last"
					>
						<RefreshCw className={cn("size-3.5 shrink-0", isRefreshing && "animate-spin")} />
						<span className="hidden md:inline">{t("skins.refresh")}</span>
					</Button>

					<div className="col-span-2 flex min-w-0 items-center gap-2 @2xl/skins:contents">
						<Select value={model} onValueChange={handleModelChange}>
							<SelectTrigger
								title={modelLabels[model]}
								className={cn(
									"h-9 min-w-0 flex-1 rounded-xl text-xs md:h-8 @2xl/skins:w-40 @2xl/skins:flex-none",
									tab !== "catalog" && "sm:max-w-52 sm:flex-none",
								)}
							>
								<SelectValue className="min-w-0 flex-1 truncate text-left">
									{modelLabels[model]}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="any">{t("skins.modelFilter.any")}</SelectItem>
								<SelectItem value="classic">{t("skins.modelFilter.classic")}</SelectItem>
								<SelectItem value="slim">{t("skins.modelFilter.slim")}</SelectItem>
							</SelectContent>
						</Select>

						<AnimatePresence initial={false}>
							{tab === "catalog" ? (
								<motion.div
									key="skins-sort-slot"
									initial={{ opacity: 0, scale: 0.96 }}
									animate={{ opacity: 1, scale: 1 }}
									exit={{ opacity: 0, scale: 0.96 }}
									transition={SORT_TRANSITION}
									className="min-w-0 flex-1 @2xl/skins:w-48 @2xl/skins:flex-none"
								>
									<Select value={sort} onValueChange={handleSortChange}>
										<SelectTrigger
											title={sortLabels[sort]}
											className="h-9 w-full min-w-0 rounded-xl text-xs md:h-8"
										>
											<SelectValue className="min-w-0 flex-1 truncate text-left">
												{sortLabels[sort]}
											</SelectValue>
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="wearers">{t("skins.sorts.wearers")}</SelectItem>
											<SelectItem value="latest">{t("skins.sorts.latest")}</SelectItem>
											<SelectItem value="views">{t("skins.sorts.views")}</SelectItem>
											<SelectItem value="cubes">{t("skins.sorts.cubes")}</SelectItem>
										</SelectContent>
									</Select>
								</motion.div>
							) : null}
						</AnimatePresence>
					</div>
				</div>
			</AnimatedCollapse>
		</div>
	)
}

export default SkinsToolbar
