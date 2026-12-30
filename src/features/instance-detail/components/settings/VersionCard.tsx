import { Link } from "@tanstack/react-router"
import { AlertTriangle, ChevronRight, GitBranch, RotateCcw } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, VersionTransactionStatus } from "@/bindings"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { cn } from "@/shared/lib/utils"

interface VersionCardProps {
	instance: InstanceConfig
	versionTx: VersionTransactionStatus | undefined
}

const VersionCard = ({ instance, versionTx }: VersionCardProps) => {
	const { t } = useTranslation()
	const loaderLabel = formatLoaderLabel(instance.loader, t)
	const hasBackup = Boolean(versionTx?.backup)
	const isIncomplete = Boolean(versionTx?.isIncomplete)
	const canChangeVersion = instance.loader !== "horizon"

	let statusBadge: ReactNode = null
	if (isIncomplete) {
		statusBadge = (
			<span className="inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap text-amber-700 dark:text-amber-300">
				<AlertTriangle className="size-3 shrink-0" />
				<span className="min-w-0 truncate">{t("instanceSettings.versionCard.recoveryNeeded")}</span>
			</span>
		)
	} else if (hasBackup) {
		statusBadge = (
			<span className="inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap text-primary">
				<RotateCcw className="size-3 shrink-0" />
				<span className="min-w-0 truncate">
					{t("instanceSettings.versionCard.backupAvailable")}
				</span>
			</span>
		)
	}

	const titleLabel = t("instanceSettings.versionCard.title")
	const versionSubtitle = instance.loaderVersion
		? t("common.metaPair", {
				first: `${loaderLabel} ${instance.gameVersion}`,
				second: instance.loaderVersion,
			})
		: `${loaderLabel} ${instance.gameVersion}`

	const content = (
		<>
			<div className="col-start-1 row-start-1 flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 @sm:row-span-2">
				<LoaderIcon loader={instance.loader} size={20} />
			</div>

			<div className="col-start-2 row-start-1 flex min-w-0 items-center gap-2">
				<span title={titleLabel} className="min-w-0 truncate text-sm font-semibold text-foreground">
					{titleLabel}
				</span>
				{statusBadge ? (
					<span className="hidden shrink-0 @sm:inline-flex">{statusBadge}</span>
				) : null}
			</div>

			<div className="col-span-full row-start-2 flex min-w-0 flex-wrap items-center gap-2 @sm:col-span-1 @sm:col-start-2">
				{statusBadge ? (
					<span className="inline-flex shrink-0 @sm:hidden">{statusBadge}</span>
				) : null}
				<p title={versionSubtitle} className="min-w-0 truncate text-xs text-muted-foreground">
					{versionSubtitle}
				</p>
			</div>

			{canChangeVersion ? (
				<div className="col-start-3 row-start-1 flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground @sm:row-span-2">
					<GitBranch className="size-3.5" />
					<span className="hidden @sm:inline">{t("instanceSettings.versionCard.change")}</span>
					<ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" />
				</div>
			) : null}
		</>
	)

	const cardLayoutClassName = cn(
		"grid items-center gap-x-2.5 gap-y-2 rounded-2xl border bg-card p-4 @sm:gap-x-3 @sm:gap-y-0.5 @md:p-5",
		canChangeVersion ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[auto_minmax(0,1fr)]",
	)

	if (!canChangeVersion) {
		return <div className={cn(cardLayoutClassName, "border-border")}>{content}</div>
	}

	return (
		<Link
			to="/instances/$instanceId/version"
			params={{ instanceId: instance.id }}
			className={cn(
				"group transition-colors hover:bg-foreground/4",
				cardLayoutClassName,
				isIncomplete ? "border-amber-500/40" : "border-border",
			)}
		>
			{content}
		</Link>
	)
}

export default VersionCard
