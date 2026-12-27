import {
	AlertTriangle,
	CheckCircle2,
	Loader2,
	type LucideIcon,
	RefreshCw,
	XCircle,
} from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { VersionPlan } from "@/bindings"
import { useApplyInstanceVersionChange } from "@/features/instance-detail/api/instanceVersionChangeApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

type VersionPlanItem = VersionPlan["items"][number]

interface PlanCategoryCardProps {
	title: string
	items: readonly VersionPlanItem[]
	tone: "emerald" | "amber" | "rose"
	icon: LucideIcon
}

const PLAN_TONE_CLASS = {
	emerald: {
		card: "border-emerald-500/30 bg-emerald-500/10",
		header: "text-emerald-700 dark:text-emerald-300",
	},
	amber: {
		card: "border-amber-500/30 bg-amber-500/10",
		header: "text-amber-700 dark:text-amber-300",
	},
	rose: {
		card: "border-rose-500/30 bg-rose-500/10",
		header: "text-rose-700 dark:text-rose-300",
	},
} as const

const PlanCategoryCard = ({ title, items, tone, icon: Icon }: PlanCategoryCardProps) => {
	const { t } = useTranslation()

	const [expanded, setExpanded] = useState(false)

	const visibleItems = expanded ? items : items.slice(0, 8)
	const hiddenCount = Math.max(0, items.length - 8)
	const toneClasses = PLAN_TONE_CLASS[tone]

	return (
		<div className={cn("flex flex-col rounded-xl border p-3", toneClasses.card)}>
			<div
				className={cn("mb-2 flex items-center gap-1.5 text-xs font-semibold", toneClasses.header)}
			>
				<Icon className="size-3.5 shrink-0" />
				<span>{title}</span>
			</div>
			<div className="flex flex-col gap-1 text-[11px] text-muted-foreground">
				{visibleItems.map((item, idx) => {
					return (
						<span key={`${item.title}-${idx}`} className="truncate">
							{item.title}
						</span>
					)
				})}
				{items.length === 0 ? <span className="italic opacity-70">{t("common.none")}</span> : null}
			</div>
			{hiddenCount > 0 ? (
				<button
					type="button"
					onClick={() => {
						setExpanded((prev) => {
							return !prev
						})
					}}
					className="mt-2 self-start text-[11px] font-semibold text-foreground/80 underline-offset-2 hover:text-foreground hover:underline"
				>
					{expanded
						? t("common.showLess")
						: t("instanceVersion.showAllItems", {
								count: items.length,
							})}
				</button>
			) : null}
		</div>
	)
}

interface VersionPlanCardProps {
	activePlan: VersionPlan | null
	displayedPlan: VersionPlan | null
	backupWorlds: boolean
	isRunning: boolean
	onApplied: () => void
}

const VersionPlanCard = ({
	activePlan,
	displayedPlan,
	backupWorlds,
	isRunning,
	onApplied,
}: VersionPlanCardProps) => {
	const { t } = useTranslation()
	const applyVersionMutation = useApplyInstanceVersionChange()

	const planBuckets = useMemo(() => {
		const items = displayedPlan?.items ?? []
		const compatible = items.filter((item) => {
			return item.action === "keep"
		})
		const updatable = items.filter((item) => {
			return item.action === "update" || item.action === "add"
		})
		const unresolvable = items.filter((item) => {
			return item.action === "disable" || item.action === "skip"
		})
		return { compatible, updatable, unresolvable }
	}, [displayedPlan])

	const handleApplyPlan = () => {
		if (!activePlan) {
			return
		}
		applyVersionMutation.mutate(
			{ plan: activePlan, backupWorlds },
			{
				onSuccess: () => {
					onApplied()
					toast.success(t("instanceVersion.applySuccess"), {
						description: `${formatLoaderLabel(activePlan.toLoader, t)} ${activePlan.toGameVersion}`,
					})
				},
				onError: (err) => {
					toast.error(t("instanceVersion.applyError"), {
						description: getApiErrorMessage(err, t("instanceVersion.applyError")),
					})
				},
			},
		)
	}

	return (
		<AnimatedCollapse show={Boolean(activePlan)} innerClassName="pt-4">
			{displayedPlan ? (
				<section className="rounded-2xl border border-border bg-card p-4 @md:p-5">
					{displayedPlan.downgrade ? (
						<div className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
							<AlertTriangle className="mt-0.5 size-4 shrink-0" />
							<span>{t("instanceVersion.downgradeWarning")}</span>
						</div>
					) : null}

					<div className="mb-4 flex flex-col items-start justify-between gap-3 @lg:flex-row @lg:items-center">
						<div className="min-w-0">
							<h3 className="text-sm font-semibold text-foreground">
								{t("instanceVersion.migrationPlan")}
							</h3>
							<p className="mt-0.5 text-xs text-muted-foreground">
								{t("instanceVersion.planTransition", {
									from: `${formatLoaderLabel(displayedPlan.fromLoader, t)} ${displayedPlan.fromGameVersion}`,
									to: `${formatLoaderLabel(displayedPlan.toLoader, t)} ${displayedPlan.toGameVersion}`,
								})}
							</p>
						</div>
						<Button
							type="button"
							disabled={isRunning || applyVersionMutation.isPending || !activePlan}
							onClick={handleApplyPlan}
							className="h-9 w-full rounded-xl text-xs @lg:h-8 @lg:w-auto"
						>
							{applyVersionMutation.isPending ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<CheckCircle2 className="size-3.5" />
							)}
							<span>{t("instanceVersion.applyChange")}</span>
						</Button>
					</div>

					<div className="grid grid-cols-1 gap-3 @2xl:grid-cols-3">
						<PlanCategoryCard
							title={t("instanceVersion.compatibleCount", {
								count: planBuckets.compatible.length,
							})}
							items={planBuckets.compatible}
							tone="emerald"
							icon={CheckCircle2}
						/>
						<PlanCategoryCard
							title={t("instanceVersion.updatableCount", {
								count: planBuckets.updatable.length,
							})}
							items={planBuckets.updatable}
							tone="amber"
							icon={RefreshCw}
						/>
						<PlanCategoryCard
							title={t("instanceVersion.unresolvableCount", {
								count: planBuckets.unresolvable.length,
							})}
							items={planBuckets.unresolvable}
							tone="rose"
							icon={XCircle}
						/>
					</div>
				</section>
			) : null}
		</AnimatedCollapse>
	)
}

export default VersionPlanCard
