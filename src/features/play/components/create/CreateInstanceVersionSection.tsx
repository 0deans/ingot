import { Check, Loader2 } from "lucide-react"
import { useDeferredValue, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { HorizonRelease, ModLoaderType } from "@/bindings"
import {
	useGameVersions,
	useHorizonReleases,
	useLoaderVersions,
} from "@/features/play/api/versionsApi"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import {
	MOD_LOADERS,
	formatHorizonReleaseLabel,
	getLoaderLabel,
} from "@/features/play/instanceModel"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import SearchableSelect, { type SearchableSelectOption } from "@/shared/ui/searchable-select"
import { Switch } from "@/shared/ui/switch"

const VERSION_LIMIT = 60

interface CreateVersionItem {
	id: string
	label: string
	type: string
}

const formatVersionTypeLabel = (type: string): string => {
	if (type === "isPrerelease") {
		return "Pre-release"
	}
	if (type === "snapshot") {
		return "Snapshot"
	}
	if (type === "old_beta") {
		return "Beta"
	}
	if (type === "old_alpha") {
		return "Alpha"
	}
	return type
}

const resolveDefaultVersion = (
	loader: ModLoaderType,
	gameVersions: readonly { id: string; type: string }[],
	horizonReleases: readonly HorizonRelease[],
): string => {
	if (loader === "horizon") {
		const stable = horizonReleases.find((release) => {
			return release.channel === "stable"
		})
		return stable?.tag ?? horizonReleases[0]?.tag ?? ""
	}
	const stable = gameVersions.find((entry) => {
		return entry.type === "release"
	})
	return stable?.id ?? gameVersions[0]?.id ?? ""
}

const resolveEffectiveLoaderVersion = (
	needsLoaderVersion: boolean,
	isLoadingLoaderVersions: boolean,
	loaderVersions: readonly string[],
	selectedLoaderVersion: string,
): string => {
	if (!needsLoaderVersion || isLoadingLoaderVersions || loaderVersions.length === 0) {
		return ""
	}
	if (loaderVersions.includes(selectedLoaderVersion)) {
		return selectedLoaderVersion
	}
	return loaderVersions[0]
}

const ANDROID_SUPPORTED_LOADERS: ReadonlySet<ModLoaderType> = new Set([
	"horizon",
	"vanilla",
	"fabric",
	"quilt",
])

interface CreateInstanceVersionSectionProps {
	loader: ModLoaderType
	gameVersion: string
	loaderVersion: string
	gameVersionError: string | null
	onLoaderChange: (loader: ModLoaderType) => void
	onGameVersionChange: (versionId: string) => void
	onLoaderVersionChange: (version: string) => void
}

const CreateInstanceVersionSection = ({
	loader,
	gameVersion,
	loaderVersion,
	gameVersionError,
	onLoaderChange,
	onGameVersionChange,
	onLoaderVersionChange,
}: CreateInstanceVersionSectionProps) => {
	const { t } = useTranslation()
	const availableLoaders = isAndroidApp()
		? MOD_LOADERS.filter((item) => {
				return ANDROID_SUPPORTED_LOADERS.has(item.id)
			})
		: MOD_LOADERS
	const needsLoaderVersion = loader !== "vanilla" && loader !== "horizon"
	const { data: gameVersions = [], isLoading: isLoadingGameVersions } = useGameVersions()
	const {
		data: horizonReleases = [],
		error: horizonError,
		refetch: retryHorizon,
		isLoading: isLoadingHorizonReleases,
	} = useHorizonReleases(loader === "horizon")
	const { data: loaderVersions = [], isLoading: isLoadingLoaderVersions } = useLoaderVersions(
		needsLoaderVersion ? gameVersion : "",
		loader,
	)

	const [showSnapshots, setShowSnapshots] = useState(false)
	const [showHorizonNightlies, setShowHorizonNightlies] = useState(true)
	const [showAllVersions, setShowAllVersions] = useState(false)
	const [versionSearch, setVersionSearch] = useState("")
	const deferredVersionSearch = useDeferredValue(versionSearch)

	const allVersions = useMemo<CreateVersionItem[]>(() => {
		if (loader === "horizon") {
			const mapped = horizonReleases.map((release) => {
				return {
					id: release.tag,
					label: formatHorizonReleaseLabel(release),
					type: release.channel !== "stable" ? "isPrerelease" : "release",
				}
			})
			return mapped.filter((item) => {
				return showHorizonNightlies || item.type === "release"
			})
		}

		const matching = gameVersions.filter((entry) => {
			return showSnapshots || entry.type === "release"
		})
		return matching.map((entry) => {
			return { id: entry.id, label: entry.id, type: entry.type }
		})
	}, [gameVersions, horizonReleases, loader, showSnapshots, showHorizonNightlies])

	const defaultVersion = useMemo(() => {
		return resolveDefaultVersion(loader, gameVersions, horizonReleases)
	}, [gameVersions, horizonReleases, loader])

	const filteredVersions = useMemo(() => {
		const query = deferredVersionSearch.trim().toLowerCase()
		if (query.length === 0) {
			return allVersions
		}
		return allVersions.filter((item) => {
			return item.id.toLowerCase().includes(query) || item.label.toLowerCase().includes(query)
		})
	}, [allVersions, deferredVersionSearch])

	const loaderVersionOptions = useMemo<SearchableSelectOption[]>(() => {
		return loaderVersions.map((ver) => {
			return { value: ver, label: ver }
		})
	}, [loaderVersions])

	const effectiveLoaderVersion = resolveEffectiveLoaderVersion(
		needsLoaderVersion,
		isLoadingLoaderVersions,
		loaderVersions,
		loaderVersion,
	)

	useEffect(() => {
		if (allVersions.length === 0) {
			if (gameVersion && loader === "horizon" && !isLoadingHorizonReleases) {
				onGameVersionChange("")
			}
			return
		}
		const stillValidForLoader = allVersions.some((item) => {
			return item.id === gameVersion
		})
		if (gameVersion.length === 0 || !stillValidForLoader) {
			onGameVersionChange(defaultVersion)
		}
	}, [
		allVersions,
		defaultVersion,
		gameVersion,
		loader,
		isLoadingHorizonReleases,
		onGameVersionChange,
	])

	useEffect(() => {
		if (effectiveLoaderVersion !== loaderVersion) {
			onLoaderVersionChange(effectiveLoaderVersion)
		}
	}, [effectiveLoaderVersion, loaderVersion, onLoaderVersionChange])

	const isVersionsLoading = loader === "horizon" ? isLoadingHorizonReleases : isLoadingGameVersions
	const displayedVersions =
		showAllVersions || filteredVersions.length <= VERSION_LIMIT
			? filteredVersions
			: filteredVersions.slice(0, VERSION_LIMIT)

	return (
		<>
			<div className="flex flex-col gap-2">
				<span className="text-xs font-medium text-foreground">
					{t("instances.create.loaderLabel")}
				</span>
				<div
					className={cn(
						"grid grid-cols-1 gap-2",
						availableLoaders.length > 1 && "@xs:grid-cols-2 @sm:grid-cols-3",
					)}
				>
					{availableLoaders.map((item) => {
						const isSelected = loader === item.id
						return (
							<button
								key={item.id}
								type="button"
								onClick={() => {
									setShowAllVersions(false)
									onLoaderChange(item.id)
								}}
								className={cn(
									"flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
									isSelected
										? "border-primary bg-primary/10 text-foreground"
										: "border-border bg-background/40 text-muted-foreground hover:border-border/80 hover:bg-muted/40 hover:text-foreground",
								)}
							>
								<LoaderIcon loader={item.id} size={20} />
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-1.5">
										<span className="truncate text-sm font-medium">{item.label}</span>
										{item.badge ? (
											<span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
												{item.badge}
											</span>
										) : null}
									</div>
								</div>
								{isSelected ? <Check className="size-4 shrink-0 text-primary" /> : null}
							</button>
						)
					})}
				</div>
			</div>

			<div className="flex flex-col gap-2">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="text-xs font-medium text-foreground">
						{loader === "horizon"
							? t("instances.create.horizonVersionLabel")
							: t("instances.create.gameVersionLabel")}
					</span>
					<label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
						<Switch
							checked={loader === "horizon" ? showHorizonNightlies : showSnapshots}
							onCheckedChange={(checked) => {
								if (loader === "horizon") {
									setShowHorizonNightlies(checked)
								} else {
									setShowSnapshots(checked)
								}
								setShowAllVersions(false)
							}}
						/>
						<span>
							{loader === "horizon"
								? t("instances.create.showPrereleases")
								: t("instances.create.showSnapshots")}
						</span>
					</label>
				</div>

				<SearchInput
					value={versionSearch}
					onChange={(next) => {
						setVersionSearch(next)
						setShowAllVersions(false)
					}}
					placeholder={t("instances.create.searchVersions")}
				/>

				<div className="custom-scrollbar max-h-44 overflow-y-auto rounded-xl border border-border bg-background/40 p-1.5">
					{isVersionsLoading ? (
						<div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
							<Loader2 className="size-4 animate-spin" />
							<span>{t("common.loading")}</span>
						</div>
					) : loader === "horizon" && horizonError && horizonReleases.length === 0 ? (
						<div role="alert" className="grid justify-items-center gap-2 py-4 text-xs">
							<span>{t("instances.create.horizonUnavailable")}</span>
							<Button
								type="button"
								size="sm"
								variant="outline"
								onClick={() => {
									void retryHorizon()
								}}
							>
								{t("common.retry")}
							</Button>
						</div>
					) : filteredVersions.length === 0 ? (
						<p className="py-6 text-center text-xs text-muted-foreground">
							{t("instances.create.noVersions")}
						</p>
					) : (
						<>
							<div
								className={cn(
									"grid gap-1",
									loader === "horizon"
										? "grid-cols-1 @2xl:grid-cols-2"
										: "grid-cols-2 @sm:grid-cols-3",
								)}
							>
								{displayedVersions.map((item) => {
									const isSelected = gameVersion === item.id
									return (
										<button
											key={item.id}
											type="button"
											onClick={() => {
												onGameVersionChange(item.id)
											}}
											className={cn(
												"flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs transition-colors",
												loader === "horizon" ? "min-h-8 py-1.5" : "h-8 md:h-7",
												isSelected
													? "bg-primary font-medium text-primary-foreground"
													: "text-foreground/85 hover:bg-muted/60",
											)}
										>
											<span
												className={cn(
													"min-w-0",
													loader === "horizon" ? "wrap-anywhere" : "truncate",
												)}
											>
												{item.label}
											</span>
											{item.type !== "release" ? (
												<span
													className={cn(
														"ml-1 shrink-0 text-[10px]",
														isSelected ? "text-primary-foreground/80" : "text-muted-foreground",
													)}
												>
													{formatVersionTypeLabel(item.type)}
												</span>
											) : null}
										</button>
									)
								})}
							</div>
							{filteredVersions.length > displayedVersions.length ? (
								<div className="mt-1.5 flex items-center justify-between border-t border-border/50 px-1.5 pt-1.5 text-[11px] text-muted-foreground">
									<span>
										{t("instances.create.showingVersionsCount", {
											shown: displayedVersions.length,
											total: filteredVersions.length,
										})}
									</span>
									<button
										type="button"
										onClick={() => {
											setShowAllVersions(true)
										}}
										className="cursor-pointer font-semibold text-primary hover:underline"
									>
										{t("instances.create.showAllVersions")}
									</button>
								</div>
							) : null}
						</>
					)}
				</div>

				<AnimatedCollapse show={gameVersionError !== null} innerClassName="pt-1">
					<p className="text-xs text-destructive">{gameVersionError}</p>
				</AnimatedCollapse>
			</div>

			<AnimatedCollapse show={needsLoaderVersion}>
				<div className="flex flex-col gap-1.5">
					<span className="text-xs font-medium text-foreground">
						{t("instances.create.loaderVersionLabel", {
							loader: getLoaderLabel(loader),
						})}
					</span>
					{isLoadingLoaderVersions ? (
						<div className="flex h-9 items-center gap-2 rounded-xl border border-border bg-background/40 px-3 text-xs text-muted-foreground">
							<Loader2 className="size-3.5 animate-spin" />
							<span>{t("common.loading")}</span>
						</div>
					) : loaderVersions.length === 0 ? (
						<p className="rounded-xl border border-border bg-background/40 px-3 py-2 text-xs text-muted-foreground">
							{t("instances.create.noLoaderVersions")}
						</p>
					) : (
						<SearchableSelect
							value={effectiveLoaderVersion}
							options={loaderVersionOptions}
							placeholder={t("instances.create.selectLoaderVersion")}
							searchPlaceholder={t("instanceVersion.searchLoaderVersion")}
							emptyLabel={t("instanceVersion.noMatchingVersions")}
							onValueChange={onLoaderVersionChange}
						/>
					)}
				</div>
			</AnimatedCollapse>
		</>
	)
}

export default CreateInstanceVersionSection
