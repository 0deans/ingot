import { useQueryClient } from "@tanstack/react-query"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { RefreshCw } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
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
import SegmentedControl, {
	type SegmentedOption,
} from "@/shared/components/motion/SegmentedControl"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/shared/ui/select"

const SORT_TRANSITION: Transition = { duration: 0.2, ease: SMOOTH_EASE }

const SkinsToolbar = () => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const navigate = useNavigate({ from: "/skins" })
	const search = useSearch({ from: "/skins" })
	const { activeAccount } = useActiveAccount()

	const [isRefreshing, setIsRefreshing] = useState(false)

	const tab: SkinsTab = search.tab ?? "catalog"
	const searchQuery = search.q ?? ""
	const sort: SkinSortOption = search.sort ?? "wearers"
	const model: SkinModelFilter = search.model ?? "any"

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
				accountType: activeAccount.type,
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

	const handleSearchChange = useCallback(
		(nextQuery: string) => {
			void navigate({
				search: (prev) => {
					return {
						...prev,
						q: nextQuery.length > 0 ? nextQuery : undefined,
						page: undefined,
					}
				},
				replace: true,
			})
		},
		[navigate],
	)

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
			await queryClient.invalidateQueries({ queryKey: skinKeys.all })
		} finally {
			setIsRefreshing(false)
		}
	}, [queryClient])

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="min-w-0 flex-1">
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
					className="w-full overflow-x-auto sm:w-fit [&>button]:flex-1 [&>button]:justify-center sm:[&>button]:flex-none"
				/>
			</div>

			<AnimatedCollapse show={tab !== "upload"}>
				<div className="flex flex-col gap-2 p-0.5 sm:flex-row sm:items-center">
					<div className="min-w-0 flex-1">
						<SearchInput
							value={searchQuery}
							onChange={handleSearchChange}
							placeholder={t("skins.searchPlaceholder")}
						/>
					</div>

					<div className="flex items-center">
						<Select value={model} onValueChange={handleModelChange}>
							<SelectTrigger className="h-9 min-w-0 flex-1 rounded-xl text-xs sm:w-40 sm:flex-none md:h-8">
								<SelectValue>{modelLabels[model]}</SelectValue>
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
									initial={{ width: 0, opacity: 0 }}
									animate={{ width: 168, opacity: 1 }}
									exit={{ width: 0, opacity: 0 }}
									transition={SORT_TRANSITION}
									className="shrink-0 overflow-hidden"
								>
									<div className="pl-2">
										<Select value={sort} onValueChange={handleSortChange}>
											<SelectTrigger className="h-9 w-full min-w-0 rounded-xl text-xs md:h-8">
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
									</div>
								</motion.div>
							) : null}
						</AnimatePresence>

						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={isRefreshing}
							aria-label={t("skins.refreshAria")}
							onClick={() => {
								void handleRefresh()
							}}
							className="ml-2 h-9 shrink-0 cursor-pointer rounded-xl px-3 text-xs md:h-8"
						>
							<RefreshCw className={cn("size-3.5 shrink-0", isRefreshing && "animate-spin")} />
							<span className="hidden md:inline">{t("skins.refresh")}</span>
						</Button>
					</div>
				</div>
			</AnimatedCollapse>
		</div>
	)
}

export default SkinsToolbar
