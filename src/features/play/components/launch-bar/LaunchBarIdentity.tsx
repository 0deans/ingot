import { Link } from "@tanstack/react-router"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import type { SelectedLaunchTarget } from "@/features/play/hooks/useSelectedLaunchTarget"
import { getColorTagDefinition } from "@/features/play/instanceModel"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatProcessPhase } from "@/shared/i18n/domainLabels"
import { formatNumber, formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"

interface LaunchBarIdentityProps {
	target: SelectedLaunchTarget
	username: string
}

const IDENTITY_TRANSITION: Transition = { duration: 0.2, ease: SMOOTH_EASE }
const BADGE_TRANSITION: Transition = { duration: 0.16, ease: "easeOut" }
const STATUS_SWAP_TRANSITION: Transition = { duration: 0.15, ease: "easeOut" }

const LaunchBarIdentity = ({ target, username }: LaunchBarIdentityProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const isBedrock = target.kind === "bedrock"
	const targetId = isBedrock ? "bedrock" : target.instance.id
	const targetName = isBedrock ? t("bedrock.title") : target.instance.name
	const targetIcon = isBedrock ? "preset:bedrock" : target.instance.icon
	const targetLoader = isBedrock ? "vanilla" : target.instance.loader
	const tagStyle = getColorTagDefinition(isBedrock ? "cyan" : target.instance.colorTag)

	const runningCount = isBedrock ? 0 : target.runningInstances.length
	const progress = isBedrock ? null : target.progress
	const isLaunching = progress !== null
	const progressPct =
		progress?.percentage !== null && progress?.percentage !== undefined
			? Math.min(100, Math.max(0, Math.round(progress.percentage)))
			: null
	const phaseLabel =
		progress?.detail ||
		(progress?.phase ? formatProcessPhase(progress.phase, t) : t("play.launchBar.verifying"))

	const content = (
		<>
			<div
				className={cn(
					"relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/30 bg-primary/15 text-primary",
					!isBedrock && "transition-colors group-hover:border-primary/50",
				)}
			>
				<InstanceIcon icon={targetIcon} loader={targetLoader} size={22} />
				<span
					className={cn(
						"absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-sidebar",
						tagStyle.dotClass,
					)}
					style={tagStyle.isCustom ? { backgroundColor: tagStyle.hex } : undefined}
				/>
			</div>
			<div className="min-w-0 flex-1 space-y-0.5">
				<div className="flex min-w-0 items-center gap-2">
					<span
						title={targetName}
						className={cn(
							"min-w-0 truncate text-xs leading-tight font-bold text-foreground",
							!isBedrock && "group-hover:underline",
						)}
					>
						{targetName}
					</span>
					<AnimatePresence initial={false}>
						{runningCount > 1 ? (
							<motion.span
								key="running-count-badge"
								initial={{ opacity: 0, scale: 0.85 }}
								animate={{ opacity: 1, scale: 1 }}
								exit={{ opacity: 0, scale: 0.85 }}
								transition={BADGE_TRANSITION}
								className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] leading-none whitespace-nowrap text-primary"
							>
								<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
								{t("units.multiplier", { count: formatNumber(runningCount, locale) })}
							</motion.span>
						) : null}
					</AnimatePresence>
				</div>
				<div className="truncate text-[11px] leading-tight text-muted-foreground">
					<AnimatePresence mode="popLayout" initial={false}>
						{isLaunching ? (
							<motion.span
								key="launching"
								initial={{ opacity: 0, y: 2 }}
								animate={{ opacity: 1, y: 0 }}
								exit={{ opacity: 0, y: -2 }}
								transition={STATUS_SWAP_TRANSITION}
								className="block truncate font-medium text-foreground/90"
							>
								{progressPct !== null
									? t("common.metaPair", {
											first: phaseLabel,
											second: formatPercent(progressPct / 100, locale, {
												maximumFractionDigits: 0,
											}),
										})
									: phaseLabel}
							</motion.span>
						) : (
							<motion.span
								key="meta"
								initial={{ opacity: 0, y: 2 }}
								animate={{ opacity: 1, y: 0 }}
								exit={{ opacity: 0, y: -2 }}
								transition={STATUS_SWAP_TRANSITION}
								className="block truncate"
							>
								{isBedrock ? (
									t("play.launchBar.bedrockEditionSuffix", {
										label: t("play.launchBar.playingAsNamed", { username }),
									})
								) : (
									<>
										{t("play.launchBar.playingAs")}{" "}
										<span className="font-medium text-foreground">{username}</span>
									</>
								)}
							</motion.span>
						)}
					</AnimatePresence>
				</div>
			</div>
		</>
	)

	return (
		<motion.div
			key={targetId}
			layout="position"
			initial={{ opacity: 0, x: -8 }}
			animate={{ opacity: 1, x: 0 }}
			transition={IDENTITY_TRANSITION}
			className="flex min-w-0 flex-1 items-center gap-3 @md:gap-3.5"
		>
			{isBedrock ? (
				content
			) : (
				<Link
					to="/instances/$instanceId/mods"
					params={{ instanceId: target.instance.id }}
					className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl transition-opacity hover:opacity-90 @md:gap-3.5"
				>
					{content}
				</Link>
			)}
		</motion.div>
	)
}

export default LaunchBarIdentity
