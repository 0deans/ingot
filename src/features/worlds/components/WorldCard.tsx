import { Clock, Copy, Globe2, HardDrive, Play } from "lucide-react"
import { motion, type Transition } from "motion/react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import type { WorldDimension, WorldSummary } from "@/bindings"
import { useLaunchInstance } from "@/features/play/api/instancesApi"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { formatRelativeTimestamp, getColorTagDefinition } from "@/features/play/instanceModel"
import WorldCardActionsMenu from "@/features/worlds/components/WorldCardActionsMenu"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatWorldGameMode } from "@/shared/i18n/domainLabels"
import { formatBytes } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

const CARD_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

interface WorldCardProps {
	world: WorldSummary
	instanceColorTag: string | null
	isRunning: boolean
	canQuickPlay: boolean
	onViewBackups: (world: WorldSummary) => void
	onResetDimension: (world: WorldSummary, dimension: WorldDimension) => void
}

const getGameModeBadgeClass = (gameMode: string, isHardcore: boolean): string => {
	if (isHardcore) {
		return "border-rose-500/30 bg-rose-500/12 text-rose-400"
	}
	const lower = gameMode.toLowerCase()
	if (lower === "creative") {
		return "border-sky-500/30 bg-sky-500/12 text-sky-400"
	}
	if (lower === "adventure" || lower === "spectator") {
		return "border-violet-500/30 bg-violet-500/12 text-violet-400"
	}
	return "border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
}

const WorldCard = ({
	world,
	instanceColorTag,
	isRunning,
	canQuickPlay,
	onViewBackups,
	onResetDimension,
}: WorldCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const launchMutation = useLaunchInstance()

	const colorTagDef = getColorTagDefinition(instanceColorTag)
	const modeBadgeClass = cn(
		"inline-flex items-center rounded-md border px-2 py-0.5 text-[10.5px] font-semibold",
		getGameModeBadgeClass(world.gameMode, world.isHardcore),
	)
	const lastPlayedLabel =
		world.lastPlayed !== null
			? formatRelativeTimestamp(world.lastPlayed, t("instanceDetail.worlds.neverPlayed"), t, locale)
			: t("instanceDetail.worlds.neverPlayed")

	const handleCopySeed = async () => {
		if (!world.seed) {
			return
		}
		try {
			await navigator.clipboard.writeText(world.seed)
			toast.success(t("worlds.seedCopied"))
		} catch (err: unknown) {
			toast.error(t("common.unknownError"), {
				description: getApiErrorMessage(err, t("common.unknownError")),
			})
		}
	}

	const handleQuickPlay = () => {
		if (!canQuickPlay || isRunning) {
			return
		}
		useInstanceRuntimeStore
			.getState()
			.setInitialLaunchProgress(world.instanceId, t("play.launchBar.launching"))
		launchMutation.mutate(
			{
				instanceId: world.instanceId,
				quickPlay: { world: world.folderName, server: null },
			},
			{
				onError: (err) => {
					useInstanceRuntimeStore.getState().clearLaunchProgress(world.instanceId)
					toast.error(t("worlds.actions.launchError"), {
						description: getApiErrorMessage(err, t("worlds.actions.launchError")),
					})
				},
			},
		)
	}

	const showFolderName = world.folderName !== world.displayName

	return (
		<motion.article
			initial={{ opacity: 0, y: 6 }}
			animate={{ opacity: 1, y: 0 }}
			transition={CARD_TRANSITION}
			className="flex flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4 transition-colors hover:border-foreground/20 hover:bg-card"
		>
			<div className="flex items-start gap-3">
				<div className="flex size-13 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/80 bg-foreground/4 shadow-xs">
					{world.icon ? (
						<img src={world.icon} alt={world.displayName} className="size-full object-cover" />
					) : (
						<Globe2 className="size-5 text-muted-foreground/60" />
					)}
				</div>

				<div className="min-w-0 flex-1">
					<div className="flex items-start justify-between gap-2">
						<div className="min-w-0">
							<h3 className="truncate text-[14.5px] leading-snug font-semibold text-foreground">
								{world.displayName}
							</h3>
							{showFolderName ? (
								<p className="truncate font-mono text-[11px] text-muted-foreground">
									{world.folderName}
								</p>
							) : null}
						</div>

						<WorldCardActionsMenu
							world={world}
							isRunning={isRunning}
							onViewBackups={onViewBackups}
							onResetDimension={onResetDimension}
						/>
					</div>

					<div className="mt-1.5 flex min-w-0 items-center gap-1.5">
						<span className={cn(modeBadgeClass, "shrink-0")}>
							{formatWorldGameMode(world.gameMode, t)}
						</span>
						<span
							title={world.instanceName}
							className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-border/80 bg-foreground/4 px-2 py-0.5 text-[10.5px] text-muted-foreground"
						>
							<span className={cn("size-1.5 shrink-0 rounded-full", colorTagDef.dotClass)} />
							<span className="truncate">{world.instanceName}</span>
						</span>
						{world.versionName ? (
							<span className="shrink-0 rounded-md border border-border/80 bg-foreground/4 px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">
								{world.versionName}
							</span>
						) : null}
					</div>
				</div>
			</div>

			<div className="flex flex-col gap-1.5 rounded-xl bg-foreground/3 px-3 py-2 text-[11px] text-muted-foreground">
				<div className="flex items-center justify-between gap-2">
					<span className="inline-flex items-center gap-1.5">
						<Clock className="size-3 shrink-0" />
						<span>{lastPlayedLabel}</span>
					</span>
					<span className="inline-flex items-center gap-1.5 tabular-nums">
						<HardDrive className="size-3 shrink-0" />
						<span>{formatBytes(world.sizeBytes, locale, t)}</span>
					</span>
				</div>
				{world.seed ? (
					<>
						<hr className="border-border/50" />
						<button
							type="button"
							onClick={handleCopySeed}
							aria-label={t("worlds.copySeedAria")}
							className="flex w-full cursor-pointer items-center justify-between gap-2 text-left font-mono text-[10.5px] text-muted-foreground transition-colors hover:text-foreground"
						>
							<span className="min-w-0 truncate">{t("worlds.seed", { seed: world.seed })}</span>
							<Copy className="size-3 shrink-0 opacity-70" />
						</button>
					</>
				) : null}
			</div>

			<div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-0.5">
				<div className="flex items-center gap-1.5 text-[10.5px]">
					<span
						className={cn(
							"rounded-md border px-2 py-0.5 font-medium",
							world.hasNether
								? "border-orange-500/25 bg-orange-500/10 text-orange-400"
								: "border-border/60 text-muted-foreground/45 line-through",
						)}
					>
						{t("worlds.dimensions.nether")}
					</span>
					<span
						className={cn(
							"rounded-md border px-2 py-0.5 font-medium",
							world.hasTheEnd
								? "border-purple-500/25 bg-purple-500/10 text-purple-400"
								: "border-border/60 text-muted-foreground/45 line-through",
						)}
					>
						{t("worlds.dimensions.theEnd")}
					</span>
				</div>

				<Button
					type="button"
					size="xs"
					disabled={!canQuickPlay || isRunning || launchMutation.isPending}
					onClick={handleQuickPlay}
					className="cursor-pointer rounded-xl px-3 text-[11px] font-semibold"
				>
					<Play className="size-3 shrink-0" />
					<span>{t("worlds.playWorld")}</span>
				</Button>
			</div>
		</motion.article>
	)
}

WorldCard.displayName = "WorldCard"

export default memo(WorldCard)
