import { Archive, FolderOpen, Globe2, MoreVertical, Play, RotateCcw } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceWorldSummary, WorldDimension } from "@/bindings"
import WorldBackupsPanel from "@/features/instance-detail/components/worlds/WorldBackupsPanel"
import { useLaunchInstance } from "@/features/play/api/instancesApi"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { formatRelativeTimestamp } from "@/features/play/instanceModel"
import { useOpenWorldFolder, useResetWorldDimension } from "@/features/worlds/api/worldsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import { toast } from "@/shared/ui/sonner"

interface WorldCardProps {
	instanceId: string
	world: InstanceWorldSummary
	canQuickPlay: boolean
	quickPlayDisabledReason?: string
	isRunning: boolean
}

const WorldCard = ({
	instanceId,
	world,
	canQuickPlay,
	quickPlayDisabledReason,
	isRunning,
}: WorldCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const launchMutation = useLaunchInstance()
	const openFolderMutation = useOpenWorldFolder()
	const resetDimensionMutation = useResetWorldDimension()
	const isAndroid = isAndroidApp()

	const [isBackupsOpen, setIsBackupsOpen] = useState(false)
	const [isResetOpen, setIsResetOpen] = useState(false)
	const [pendingResetDimension, setPendingResetDimension] = useState<WorldDimension | null>(null)

	const dimensionLabel =
		pendingResetDimension === "nether"
			? t("instanceDetail.worlds.dimensionNether")
			: t("instanceDetail.worlds.dimensionTheEnd")

	const hasLastPlayed =
		typeof world.lastPlayed === "number" &&
		Number.isFinite(world.lastPlayed) &&
		world.lastPlayed > 0
	const lastPlayedLabel = hasLastPlayed
		? formatRelativeTimestamp(world.lastPlayed, t("instanceDetail.worlds.neverPlayed"), t, locale)
		: t("instanceDetail.worlds.neverPlayed")

	const handleToggleBackups = () => {
		setIsResetOpen(false)
		setPendingResetDimension(null)
		setIsBackupsOpen((prev) => {
			return !prev
		})
	}

	const handleToggleReset = () => {
		setIsBackupsOpen(false)
		setPendingResetDimension(null)
		setIsResetOpen((prev) => {
			return !prev
		})
	}

	const handleQuickPlay = () => {
		useInstanceRuntimeStore
			.getState()
			.setInitialLaunchProgress(instanceId, t("instanceDetail.preparingLaunch"))
		launchMutation.mutate(
			{
				instanceId,
				quickPlay: { world: world.folderName, server: null },
			},
			{
				onError: (err) => {
					useInstanceRuntimeStore.getState().clearLaunchProgress(instanceId)
					toast.error(t("instanceDetail.launchError"), {
						description: getApiErrorMessage(err, t("instanceDetail.launchError")),
					})
				},
			},
		)
	}

	const handleConfirmReset = (dimension: WorldDimension) => {
		resetDimensionMutation.mutate(
			{ instanceId, folderName: world.folderName, dimension },
			{
				onSuccess: () => {
					setPendingResetDimension(null)
					setIsResetOpen(false)
					toast.success(t("instanceDetail.worlds.resetSuccess"))
				},
				onError: (err) => {
					toast.error(t("instanceDetail.worlds.resetError"), {
						description: getApiErrorMessage(err, t("instanceDetail.worlds.resetError")),
					})
				},
			},
		)
	}

	return (
		<div className="rounded-2xl border border-border bg-card px-3.5 py-3 @md:px-4">
			<div className="flex flex-col gap-3 @2xl:flex-row @2xl:items-center @2xl:justify-between">
				<div className="flex min-w-0 flex-1 items-center gap-3">
					{world.icon ? (
						<img
							src={world.icon}
							alt={world.displayName}
							className="size-11 shrink-0 rounded-xl object-cover"
						/>
					) : (
						<div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-foreground/8 text-muted-foreground">
							<Globe2 className="size-5" />
						</div>
					)}

					<div className="min-w-0 flex-1">
						<p title={world.displayName} className="truncate text-sm font-semibold text-foreground">
							{world.displayName}
						</p>
						<div className="mt-0.5 flex min-w-0 items-center gap-x-1.5 text-[11px] text-muted-foreground">
							<span title={world.folderName} className="min-w-0 truncate font-mono">
								{world.folderName}
							</span>
							<span aria-hidden="true" className="shrink-0">
								·
							</span>
							<span className="shrink-0 whitespace-nowrap">{lastPlayedLabel}</span>
						</div>
					</div>
				</div>

				<div className="flex w-full items-center gap-1.5 @2xl:w-auto @2xl:shrink-0 @2xl:gap-2">
					<Button
						type="button"
						size="sm"
						disabled={!canQuickPlay || launchMutation.isPending}
						title={quickPlayDisabledReason ?? t("instanceDetail.worlds.quickPlay")}
						onClick={handleQuickPlay}
						className="h-8 min-w-0 flex-1 rounded-xl px-2 text-xs @2xl:flex-none @2xl:px-2.5"
					>
						<Play className="size-3.5 shrink-0 fill-current" />
						<span className="truncate">{t("instanceDetail.worlds.quickPlay")}</span>
					</Button>

					<Button
						type="button"
						variant={isBackupsOpen ? "secondary" : "outline"}
						size="sm"
						title={t("instanceDetail.worlds.backups")}
						onClick={handleToggleBackups}
						className="h-8 min-w-0 flex-1 rounded-xl px-2 text-xs @2xl:flex-none @2xl:px-2.5"
					>
						<Archive className="size-3.5 shrink-0" />
						<span className="truncate">{t("instanceDetail.worlds.backups")}</span>
					</Button>

					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									type="button"
									variant="outline"
									size="icon"
									aria-label={t("instanceDetail.worlds.worldActionsAria", {
										name: world.displayName,
									})}
									className="size-8 shrink-0 rounded-xl"
								/>
							}
						>
							<MoreVertical className="size-3.5" />
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							sideOffset={6}
							className="w-max max-w-[min(22rem,var(--available-width))] min-w-48"
						>
							{!isAndroid ? (
								<>
									<DropdownMenuItem
										onClick={() => {
											openFolderMutation.mutate({
												instanceId,
												folderName: world.folderName,
											})
										}}
									>
										<FolderOpen className="size-3.5" />
										<span>{t("instanceDetail.worlds.openFolder")}</span>
									</DropdownMenuItem>
									<DropdownMenuSeparator />
								</>
							) : null}
							<DropdownMenuItem disabled={isRunning} onClick={handleToggleReset}>
								<RotateCcw className="size-3.5" />
								<span>{t("instanceDetail.worlds.resetDimension")}</span>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>

			<AnimatedCollapse show={isBackupsOpen} innerClassName="pt-3">
				<WorldBackupsPanel instanceId={instanceId} folderName={world.folderName} />
			</AnimatedCollapse>

			<AnimatedCollapse show={isResetOpen} innerClassName="pt-3">
				<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-xs font-medium text-foreground">
							{t("instanceDetail.worlds.resetDimensionLabel")}
						</span>
						<Button
							type="button"
							variant={pendingResetDimension === "nether" ? "destructive" : "outline"}
							size="xs"
							disabled={isRunning || resetDimensionMutation.isPending}
							onClick={() => {
								setPendingResetDimension("nether")
							}}
							className="h-7 rounded-lg text-xs"
						>
							{t("instanceDetail.worlds.dimensionNether")}
						</Button>
						<Button
							type="button"
							variant={pendingResetDimension === "the-end" ? "destructive" : "outline"}
							size="xs"
							disabled={isRunning || resetDimensionMutation.isPending}
							onClick={() => {
								setPendingResetDimension("the-end")
							}}
							className="h-7 rounded-lg text-xs"
						>
							{t("instanceDetail.worlds.dimensionTheEnd")}
						</Button>
					</div>

					{pendingResetDimension !== null ? (
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-[11px] text-destructive">
								{t("instanceDetail.worlds.confirmDeleteDimension", {
									dimension: dimensionLabel,
								})}
							</span>
							<Button
								type="button"
								variant="destructive"
								size="xs"
								disabled={isRunning || resetDimensionMutation.isPending}
								onClick={() => {
									handleConfirmReset(pendingResetDimension)
								}}
								className="h-7 rounded-lg text-xs"
							>
								{resetDimensionMutation.isPending
									? t("instanceDetail.worlds.resetting")
									: t("common.confirm")}
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="xs"
								onClick={() => {
									setPendingResetDimension(null)
								}}
								className="h-7 rounded-lg text-xs"
							>
								{t("common.cancel")}
							</Button>
						</div>
					) : null}
				</div>
			</AnimatedCollapse>
		</div>
	)
}

export default WorldCard
