import { Link } from "@tanstack/react-router"
import type { TFunction } from "i18next"
import { AlertTriangle, ArrowLeft, GitBranch, Loader2 } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ModLoaderType, VersionPlan } from "@/bindings"
import { useCheckInstanceVersionChange } from "@/features/instance-detail/api/instanceVersionChangeApi"
import VersionPlanCard from "@/features/instance-detail/components/version/VersionPlanCard"
import VersionRecoveryBanner from "@/features/instance-detail/components/version/VersionRecoveryBanner"
import { useGameVersions, useLoaderVersions } from "@/features/play/api/versionsApi"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import { useInstanceById, useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import { MOD_LOADERS } from "@/features/play/instanceModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatLoaderLabel, formatMinecraftVersionType } from "@/shared/i18n/domainLabels"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchableSelect, { type SearchableSelectOption } from "@/shared/ui/searchable-select"
import { toast } from "@/shared/ui/sonner"
import { Switch } from "@/shared/ui/switch"

const AUTO_LOADER_VERSION = "__auto__"

const resolveGameVersionGroup = (id: string, type: string, t: TFunction): string => {
	if (type === "snapshot") {
		return t("instanceVersion.groups.snapshots")
	}
	if (type !== "release") {
		return t("instanceVersion.groups.older")
	}
	const match = /^(\d+\.\d+)/.exec(id)
	if (match?.[1]) {
		return t("instanceVersion.groups.majorMinor", { major: match[1] })
	}
	return t("instanceVersion.groups.releases")
}

interface InstanceVersionPageProps {
	instanceId: string
}

const InstanceVersionPage = ({ instanceId }: InstanceVersionPageProps) => {
	const { t } = useTranslation()
	const { instance } = useInstanceById(instanceId)
	const isRunning = useIsInstanceRunning(instanceId)
	const isAndroid = isAndroidApp()
	const isHorizonInstance = instance?.loader === "horizon"
	const canChangeVersion = !isHorizonInstance
	const checkVersionMutation = useCheckInstanceVersionChange()
	const gameVersionsQuery = useGameVersions(canChangeVersion)

	const [loaderOverride, setLoaderOverride] = useState<ModLoaderType | null>(null)
	const [gameVersionOverride, setGameVersionOverride] = useState<string | null>(null)
	const [loaderVersionOverride, setLoaderVersionOverride] = useState<string | null | undefined>(
		undefined,
	)
	const [showSnapshots, setShowSnapshots] = useState(false)
	const [backupWorlds, setBackupWorlds] = useState(true)
	const [planState, setPlanState] = useState<{
		active: VersionPlan | null
		snapshot: VersionPlan | null
	}>({ active: null, snapshot: null })

	const targetLoader = loaderOverride ?? instance?.loader ?? "vanilla"
	const targetGameVersion = gameVersionOverride ?? instance?.gameVersion ?? ""
	const targetLoaderVersion =
		loaderVersionOverride !== undefined ? loaderVersionOverride : (instance?.loaderVersion ?? null)

	const loaderVersionsQuery = useLoaderVersions(targetGameVersion, targetLoader, canChangeVersion)

	const gameVersionOptions = useMemo<SearchableSelectOption[]>(() => {
		const versions = gameVersionsQuery.data ?? []
		const filtered = versions.filter((version) => {
			if (showSnapshots) {
				return true
			}
			return version.type === "release"
		})
		return filtered.map((version) => {
			return {
				value: version.id,
				label: version.id,
				group: resolveGameVersionGroup(version.id, version.type, t),
				badge: version.type !== "release" ? formatMinecraftVersionType(version.type, t) : undefined,
				keywords: [version.id, version.type, formatMinecraftVersionType(version.type, t)],
			}
		})
	}, [gameVersionsQuery.data, showSnapshots, t])

	const loaderVersionOptions = useMemo<SearchableSelectOption[]>(() => {
		const versions = loaderVersionsQuery.data ?? []
		const recommendedLabel = t("instanceVersion.latestRecommended")
		const mapped = versions.map((version) => {
			return {
				value: version,
				label: version,
				group: t("instanceVersion.availableVersions"),
			}
		})
		return [
			{
				value: AUTO_LOADER_VERSION,
				label: recommendedLabel,
				group: t("instanceVersion.recommendedGroup"),
				keywords: [
					recommendedLabel,
					t("instanceVersion.keywords.latest"),
					t("instanceVersion.keywords.recommended"),
					t("instanceVersion.keywords.auto"),
				],
			},
			...mapped,
		]
	}, [loaderVersionsQuery.data, t])

	if (!instance) {
		return null
	}

	const requiresLoaderVersion = targetLoader !== "vanilla" && targetLoader !== "horizon"
	const isTargetUnchanged =
		targetLoader === instance.loader &&
		targetGameVersion === instance.gameVersion &&
		(requiresLoaderVersion ? targetLoaderVersion === instance.loaderVersion : true)

	const clearActivePlan = () => {
		setPlanState((prev) => {
			return { active: null, snapshot: prev.snapshot }
		})
	}

	const resetSelectionOverrides = () => {
		setLoaderOverride(null)
		setGameVersionOverride(null)
		setLoaderVersionOverride(undefined)
		clearActivePlan()
	}

	const handleCheckPlan = () => {
		if (!targetGameVersion) {
			toast.error(t("instanceVersion.selectVersionError"))
			return
		}
		checkVersionMutation.mutate(
			{
				instanceId,
				gameVersion: targetGameVersion,
				loader: targetLoader,
				loaderVersion: requiresLoaderVersion ? targetLoaderVersion : null,
			},
			{
				onSuccess: (nextPlan) => {
					setPlanState({ active: nextPlan, snapshot: nextPlan })
				},
				onError: (err) => {
					toast.error(t("instanceVersion.checkError"), {
						description: getApiErrorMessage(err, t("instanceVersion.checkError")),
					})
				},
			},
		)
	}

	return (
		<div className="@container flex flex-col">
			<div className="mb-2 flex items-center justify-between gap-2">
				<Link
					to="/instances/$instanceId/settings"
					params={{ instanceId }}
					className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground @lg:w-fit"
				>
					<ArrowLeft className="size-3.5 shrink-0" />
					<span>{t("instanceDetail.backToSettings")}</span>
				</Link>
			</div>

			<AnimatedCollapse show={isRunning} innerClassName="pb-4">
				<div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-300">
					<AlertTriangle className="size-4 shrink-0" />
					<span>{t("instanceVersion.runningReadOnly")}</span>
				</div>
			</AnimatedCollapse>

			{isHorizonInstance ? (
				<section className="rounded-2xl border border-border bg-card p-4 text-xs text-muted-foreground @md:p-5">
					<h2 className="text-sm font-semibold text-foreground">{t("instanceVersion.title")}</h2>
					<p className="mt-1">
						{instance.loaderVersion
							? t("instanceVersion.currentSummaryWithLoader", {
									label: t("instanceVersion.current"),
									loader: formatLoaderLabel(instance.loader, t),
									gameVersion: instance.gameVersion,
									loaderVersion: instance.loaderVersion,
								})
							: t("instanceVersion.currentSummary", {
									label: t("instanceVersion.current"),
									loader: formatLoaderLabel(instance.loader, t),
									gameVersion: instance.gameVersion,
								})}
					</p>
					<p className="mt-2">{t("instanceVersion.pinnedHorizonNotice")}</p>
				</section>
			) : (
				<>
					<VersionRecoveryBanner
						instanceId={instanceId}
						isRunning={isRunning}
						onRecovered={resetSelectionOverrides}
					/>

					<section className="rounded-2xl border border-border bg-card p-4 @md:p-5">
						<div className="mb-4 flex min-w-0 items-start gap-2.5">
							<div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-primary">
								<GitBranch className="size-4" />
							</div>
							<div className="min-w-0">
								<h2 className="text-sm font-semibold text-foreground">
									{t("instanceVersion.title")}
								</h2>
								<p className="mt-0.5 text-xs text-muted-foreground">
									{instance.loaderVersion
										? t("instanceVersion.currentSummaryWithLoader", {
												label: t("instanceVersion.current"),
												loader: formatLoaderLabel(instance.loader, t),
												gameVersion: instance.gameVersion,
												loaderVersion: instance.loaderVersion,
											})
										: t("instanceVersion.currentSummary", {
												label: t("instanceVersion.current"),
												loader: formatLoaderLabel(instance.loader, t),
												gameVersion: instance.gameVersion,
											})}
								</p>
							</div>
						</div>

						<div className="flex flex-col gap-2">
							<span className="text-xs font-medium text-foreground">
								{t("instanceVersion.targetLoader")}
							</span>
							<div className="flex flex-wrap gap-2 @3xl:grid @3xl:grid-cols-5">
								{MOD_LOADERS.filter((loader) => {
									if (isAndroid && loader.id === "horizon") {
										return false
									}
									return loader.id !== "horizon"
								}).map((loader) => {
									const isSelected = targetLoader === loader.id
									return (
										<Button
											key={loader.id}
											type="button"
											variant="outline"
											disabled={isRunning}
											onClick={() => {
												setLoaderOverride(loader.id)
												setLoaderVersionOverride(null)
												clearActivePlan()
											}}
											className={cn(
												"h-auto min-w-34 flex-1 justify-start rounded-xl px-3 py-2.5 text-xs font-medium @3xl:min-w-0",
												isSelected
													? "border-primary/50 bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary"
													: "border-border bg-foreground/5 text-foreground/80 hover:bg-foreground/10",
											)}
										>
											<LoaderIcon loader={loader.id} size={16} />
											<span>{formatLoaderLabel(loader.id, t)}</span>
										</Button>
									)
								})}
							</div>
						</div>

						<div className="mt-4 grid grid-cols-1 gap-4 @xl:grid-cols-2">
							<div className="flex flex-col gap-1.5">
								<div className="flex min-h-5 flex-wrap items-center justify-between gap-2">
									<span className="text-xs font-medium text-foreground">
										{t("instanceVersion.targetGameVersion")}
									</span>
									<label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
										<Switch
											checked={showSnapshots}
											disabled={isRunning}
											onCheckedChange={setShowSnapshots}
										/>
										<span>{t("instanceVersion.snapshots")}</span>
									</label>
								</div>
								<SearchableSelect
									value={targetGameVersion}
									options={gameVersionOptions}
									disabled={isRunning || gameVersionsQuery.isLoading}
									placeholder={t("instanceVersion.selectGameVersion")}
									searchPlaceholder={t("instanceVersion.searchGameVersion")}
									emptyLabel={t("instanceVersion.noMatchingVersions")}
									onValueChange={(value) => {
										setGameVersionOverride(value)
										setLoaderVersionOverride(null)
										clearActivePlan()
									}}
								/>
							</div>

							<div className="flex flex-col gap-1.5">
								<div className="flex min-h-5 items-center">
									<span className="text-xs font-medium text-foreground">
										{requiresLoaderVersion
											? t("instanceVersion.targetLoaderVersion", {
													loader: formatLoaderLabel(targetLoader, t),
												})
											: t("instanceVersion.loaderVersionNotNeeded")}
									</span>
								</div>
								{requiresLoaderVersion ? (
									<SearchableSelect
										value={targetLoaderVersion ?? AUTO_LOADER_VERSION}
										options={loaderVersionOptions}
										disabled={isRunning || loaderVersionsQuery.isLoading}
										placeholder={
											loaderVersionsQuery.isLoading
												? t("common.loading")
												: t("instanceVersion.latestRecommended")
										}
										searchPlaceholder={t("instanceVersion.searchLoaderVersion")}
										emptyLabel={t("instanceVersion.noMatchingVersions")}
										onValueChange={(value) => {
											setLoaderVersionOverride(value === AUTO_LOADER_VERSION ? null : value)
											clearActivePlan()
										}}
									/>
								) : (
									<div className="flex h-9 items-center rounded-xl border border-border bg-foreground/4 px-3 text-xs text-muted-foreground">
										{t("instanceVersion.notRequiredForLoader", {
											loader: formatLoaderLabel(targetLoader, t),
										})}
									</div>
								)}
							</div>
						</div>

						<div className="mt-4 flex flex-col items-start justify-between gap-3 border-t border-border/60 pt-4 @lg:flex-row @lg:items-center">
							<label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
								<Switch
									checked={backupWorlds}
									disabled={isRunning}
									onCheckedChange={setBackupWorlds}
								/>
								<span>{t("instanceVersion.backupWorlds")}</span>
							</label>

							<Button
								type="button"
								disabled={isRunning || isTargetUnchanged || checkVersionMutation.isPending}
								onClick={handleCheckPlan}
								className="h-9 w-full rounded-xl text-xs @lg:h-8 @lg:w-auto"
							>
								{checkVersionMutation.isPending ? (
									<Loader2 className="size-3.5 animate-spin" />
								) : (
									<GitBranch className="size-3.5" />
								)}
								<span>{t("instanceVersion.checkPlan")}</span>
							</Button>
						</div>
					</section>

					<VersionPlanCard
						activePlan={planState.active}
						displayedPlan={planState.snapshot}
						backupWorlds={backupWorlds}
						isRunning={isRunning}
						onApplied={resetSelectionOverrides}
					/>
				</>
			)}
		</div>
	)
}

export default InstanceVersionPage
