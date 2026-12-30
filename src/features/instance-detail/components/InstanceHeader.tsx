import { Link, useNavigate } from "@tanstack/react-router"
import {
	ArrowLeft,
	Copy,
	FolderOpen,
	Gamepad2,
	GitBranch,
	LayoutGrid,
	Loader2,
	Monitor,
	MoreVertical,
	PackageOpen,
	Play,
	Square,
	Trash2,
	X,
} from "lucide-react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, ShortcutLocation } from "@/bindings"
import {
	useCancelLaunch,
	useKillInstance,
	useLaunchInstance,
} from "@/features/play/api/instancesApi"
import { reportLaunchError } from "@/features/play/api/reportLaunchError"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import {
	useInstanceLaunchProgress,
	useInstanceRuntimeStore,
	useIsInstanceLaunching,
	useIsInstanceRunning,
} from "@/features/play/hooks/useInstanceRuntime"
import {
	formatPlaytimeSeconds,
	getColorTagDefinition,
	getLoaderEngine,
} from "@/features/play/instanceModel"
import { useBreakpoint } from "@/features/shell/hooks/useBreakpoint"
import { getApiErrorMessage } from "@/shared/api/apiError"
import DetailHeader from "@/shared/components/DetailHeader"
import { formatEngineLabel, formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import { toast } from "@/shared/ui/sonner"

interface InstanceHeaderActionsProps {
	instance: InstanceConfig
	onOpenFolder: () => void
}

const InstanceHeaderActions = ({ instance, onOpenFolder }: InstanceHeaderActionsProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const isRunning = useIsInstanceRunning(instance.id)
	const isLaunching = useIsInstanceLaunching(instance.id)
	const progress = useInstanceLaunchProgress(instance.id)

	const launchMutation = useLaunchInstance()
	const cancelLaunchMutation = useCancelLaunch()
	const killMutation = useKillInstance()
	const isAndroid = isAndroidApp()

	const progressPct =
		progress?.percentage !== null && progress?.percentage !== undefined
			? Math.min(100, Math.max(0, Math.round(progress.percentage)))
			: null

	const handleLaunch = () => {
		useInstanceRuntimeStore
			.getState()
			.setInitialLaunchProgress(instance.id, t("instanceDetail.preparingLaunch"))
		launchMutation.mutate(
			{ instanceId: instance.id, quickPlay: null },
			{
				onError: (err) => {
					useInstanceRuntimeStore.getState().clearLaunchProgress(instance.id)
					reportLaunchError(err, {
						instanceId: instance.id,
						instanceName: instance.name,
					})
				},
			},
		)
	}

	const handleCancelLaunch = () => {
		useInstanceRuntimeStore.getState().clearLaunchProgress(instance.id)
		cancelLaunchMutation.mutate(instance.id, {
			onError: (err) => {
				toast.error(t("instanceDetail.stopError"), {
					description: getApiErrorMessage(err, t("instanceDetail.stopError")),
				})
			},
		})
	}

	const handleStop = () => {
		killMutation.mutate(instance.id, {
			onError: (err) => {
				toast.error(t("instanceDetail.stopError"), {
					description: getApiErrorMessage(err, t("instanceDetail.stopError")),
				})
			},
		})
	}

	let primaryAction: React.ReactNode
	if (isLaunching) {
		primaryAction = (
			<Button
				type="button"
				variant="outline"
				size="sm"
				onClick={handleCancelLaunch}
				className="h-9 min-w-0 flex-1 rounded-xl border-amber-500/35 bg-amber-500/12 px-3 text-xs font-semibold text-amber-700 hover:bg-amber-500/20 md:h-8 @xl:flex-initial dark:text-amber-300"
			>
				<Loader2 className="size-3.5 shrink-0 animate-spin" />
				<span className="truncate">
					{progressPct !== null
						? t("common.progressWithPercent", {
								label: t("common.cancel"),
								percent: formatPercent(progressPct / 100, locale, { maximumFractionDigits: 0 }),
							})
						: t("common.cancel")}
				</span>
				<X className="size-3.5 shrink-0" />
			</Button>
		)
	} else if (isRunning) {
		primaryAction = (
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={killMutation.isPending}
				onClick={handleStop}
				className="h-9 min-w-0 flex-1 rounded-xl border-rose-500/35 bg-rose-500/12 px-3.5 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 md:h-8 @xl:flex-initial dark:text-rose-300"
			>
				<Square className="size-3 shrink-0 fill-current" />
				<span className="truncate">{t("common.stop")}</span>
			</Button>
		)
	} else {
		primaryAction = (
			<Button
				type="button"
				size="sm"
				onClick={handleLaunch}
				className="h-9 min-w-0 flex-1 rounded-xl px-3.5 text-xs font-semibold shadow-sm shadow-primary/20 md:h-8 @xl:flex-initial"
			>
				<Play className="size-3.5 shrink-0 fill-current" />
				<span className="truncate">{t("common.play")}</span>
			</Button>
		)
	}

	return (
		<div className="flex min-w-0 flex-1 items-center gap-2 @xl:flex-initial @xl:shrink-0">
			{!isAndroid ? (
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={onOpenFolder}
					title={t("instanceDetail.folder")}
					aria-label={t("instanceDetail.folder")}
					className="hidden size-8 rounded-xl border-border bg-foreground/5 p-0 text-xs font-medium text-foreground hover:bg-foreground/10 md:inline-flex @2xl:w-auto @2xl:px-3"
				>
					<FolderOpen className="size-3.5" />
					<span className="hidden @2xl:inline">{t("instanceDetail.folder")}</span>
				</Button>
			) : null}

			{primaryAction}
		</div>
	)
}

InstanceHeaderActions.displayName = "InstanceHeaderActions"
const MemoizedInstanceHeaderActions = memo(InstanceHeaderActions)

interface InstanceHeaderProps {
	instance: InstanceConfig
	isRunning: boolean
	isLaunching: boolean
	isDuplicating?: boolean
	onOpenFolder: () => void
	onCreateShortcut: (location: ShortcutLocation) => void
	onDuplicate: () => void
	onDelete: () => void
}

const InstanceHeader = ({
	instance,
	isRunning,
	isLaunching,
	isDuplicating = false,
	onOpenFolder,
	onCreateShortcut,
	onDuplicate,
	onDelete,
}: InstanceHeaderProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const navigate = useNavigate()
	const breakpoint = useBreakpoint()
	const isMobile = breakpoint === "mobile"
	const isAndroid = isAndroidApp()

	const tagMeta = getColorTagDefinition(instance.colorTag)
	const loaderLabel = formatLoaderLabel(instance.loader, t)
	const loaderVersionLabel = instance.loaderVersion
		? `${loaderLabel} ${instance.loaderVersion}`
		: loaderLabel
	const engineLabel = formatEngineLabel(getLoaderEngine(instance.loader), t)
	const playtimeLabel = formatPlaytimeSeconds(instance.totalPlayTimeSeconds, t, locale)

	const versionSummary = `${loaderVersionLabel} · ${instance.gameVersion}`

	return (
		<DetailHeader className="grid grid-cols-1 items-center justify-normal gap-2.5 @xl:grid-cols-[minmax(0,1fr)_auto]">
			<div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2.5">
				<Link
					to="/"
					aria-label={t("instanceDetail.backToPlayAria")}
					className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground md:size-8"
				>
					<ArrowLeft className="size-4" />
				</Link>
				<div className="relative flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 @xl:size-10">
					<InstanceIcon icon={instance.icon} loader={instance.loader} size={22} />
					<span
						className={cn(
							"absolute -top-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card",
							tagMeta.dotClass,
						)}
						style={tagMeta.isCustom ? { backgroundColor: tagMeta.hex } : undefined}
					/>
				</div>
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<h1
						title={instance.name}
						className="min-w-0 truncate text-sm font-semibold tracking-tight text-foreground @xl:text-base @2xl:text-lg"
					>
						{instance.name}
					</h1>
					{isRunning ? (
						<span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-600/25 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
							<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
							<span>{t("instanceDetail.statusRunning")}</span>
						</span>
					) : null}
				</div>
			</div>

			<div className="col-span-full row-start-2 flex min-w-0 items-center justify-between gap-3 text-[11px] text-muted-foreground @md:text-xs">
				<div className="flex min-w-0 flex-1 items-center gap-1.5">
					<span className="inline-flex shrink-0 rounded-md border border-border bg-foreground/6 px-1.5 py-0.5 font-mono text-[10px] leading-tight whitespace-nowrap text-foreground/80">
						{engineLabel}
					</span>
					{isAndroid ? (
						<span title={versionSummary} className="inline-flex min-w-0 items-center gap-1">
							<span className="truncate">{isMobile ? loaderLabel : loaderVersionLabel}</span>
							<span aria-hidden="true" className="shrink-0">
								·
							</span>
							<span className="shrink-0">{instance.gameVersion}</span>
						</span>
					) : (
						<Link
							to="/instances/$instanceId/version"
							params={{ instanceId: instance.id }}
							title={versionSummary}
							className="inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-foreground/8 hover:text-foreground @md:-ml-1.5"
						>
							<span className="truncate">{isMobile ? loaderLabel : loaderVersionLabel}</span>
							<span aria-hidden="true" className="shrink-0">
								·
							</span>
							<span className="shrink-0">{instance.gameVersion}</span>
						</Link>
					)}
				</div>
				<span className="shrink-0 whitespace-nowrap" title={playtimeLabel}>
					{t("instanceDetail.played", { playtime: playtimeLabel })}
				</span>
			</div>

			<div className="col-start-1 row-start-3 flex w-full max-w-full items-center gap-2 border-t border-border/70 pt-2.5 @xl:col-start-2 @xl:row-start-1 @xl:w-auto @xl:shrink-0 @xl:border-t-0 @xl:pt-0">
				<MemoizedInstanceHeaderActions instance={instance} onOpenFolder={onOpenFolder} />

				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								type="button"
								variant="outline"
								size="icon"
								aria-label={t("play.contextMenu.actionsAria", { name: instance.name })}
								className="size-9 shrink-0 rounded-xl border-border bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground md:size-8"
							/>
						}
					>
						<MoreVertical className="size-4" />
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="end"
						sideOffset={6}
						collisionPadding={12}
						className="w-max max-w-[min(22rem,var(--available-width))] min-w-52"
					>
						{!isAndroid ? (
							<>
								<DropdownMenuItem onClick={onOpenFolder} className="md:hidden">
									<FolderOpen className="size-3.5" />
									<span>{t("play.contextMenu.openFolder")}</span>
								</DropdownMenuItem>

								<DropdownMenuItem
									onClick={() => {
										void navigate({
											to: "/instances/$instanceId/version",
											params: { instanceId: instance.id },
										})
									}}
								>
									<GitBranch className="size-3.5" />
									<span>{t("instanceDetail.changeVersionMenu")}</span>
								</DropdownMenuItem>

								<DropdownMenuItem
									onClick={() => {
										void navigate({
											to: "/instances/$instanceId/export",
											params: { instanceId: instance.id },
										})
									}}
								>
									<PackageOpen className="size-3.5" />
									<span>{t("play.contextMenu.exportInstance")}</span>
								</DropdownMenuItem>
							</>
						) : null}

						<DropdownMenuItem disabled={isDuplicating} onClick={onDuplicate}>
							{isDuplicating ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<Copy className="size-3.5" />
							)}
							<span>
								{isDuplicating ? t("instanceDetail.duplicating") : t("play.contextMenu.duplicate")}
							</span>
						</DropdownMenuItem>

						{!isAndroid ? (
							<>
								<DropdownMenuSeparator />

								{isMobile ? (
									<DropdownMenuGroup>
										<DropdownMenuLabel className="text-[11px] text-muted-foreground">
											{t("play.contextMenu.createShortcut")}
										</DropdownMenuLabel>
										<DropdownMenuItem
											onClick={() => {
												onCreateShortcut("desktop")
											}}
										>
											<Monitor className="size-3.5" />
											<span>{t("play.contextMenu.shortcutDesktop")}</span>
										</DropdownMenuItem>
										<DropdownMenuItem
											onClick={() => {
												onCreateShortcut("applicationsMenu")
											}}
										>
											<LayoutGrid className="size-3.5" />
											<span>{t("play.contextMenu.shortcutApplications")}</span>
										</DropdownMenuItem>
										<DropdownMenuItem
											onClick={() => {
												onCreateShortcut("steam")
											}}
										>
											<Gamepad2 className="size-3.5" />
											<span>{t("play.contextMenu.shortcutSteam")}</span>
										</DropdownMenuItem>
									</DropdownMenuGroup>
								) : (
									<DropdownMenuSub>
										<DropdownMenuSubTrigger>
											<Monitor className="size-3.5" />
											<span>{t("play.contextMenu.createShortcut")}</span>
										</DropdownMenuSubTrigger>
										<DropdownMenuSubContent>
											<DropdownMenuItem
												onClick={() => {
													onCreateShortcut("desktop")
												}}
											>
												<Monitor className="size-3.5" />
												<span>{t("play.contextMenu.shortcutDesktop")}</span>
											</DropdownMenuItem>
											<DropdownMenuItem
												onClick={() => {
													onCreateShortcut("applicationsMenu")
												}}
											>
												<LayoutGrid className="size-3.5" />
												<span>{t("play.contextMenu.shortcutApplications")}</span>
											</DropdownMenuItem>
											<DropdownMenuItem
												onClick={() => {
													onCreateShortcut("steam")
												}}
											>
												<Gamepad2 className="size-3.5" />
												<span>{t("play.contextMenu.shortcutSteam")}</span>
											</DropdownMenuItem>
										</DropdownMenuSubContent>
									</DropdownMenuSub>
								)}
							</>
						) : null}

						<DropdownMenuSeparator />

						<DropdownMenuItem
							variant="destructive"
							disabled={isRunning || isLaunching}
							onClick={onDelete}
						>
							<Trash2 className="size-3.5" />
							<span>{t("common.delete")}</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</DetailHeader>
	)
}

export default InstanceHeader
