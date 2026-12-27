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

	const content = (
		<>
			<div className="flex min-w-0 flex-1 items-center gap-3">
				<div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5">
					<LoaderIcon loader={instance.loader} size={20} />
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-sm font-semibold text-foreground">
							{t("instanceSettings.versionCard.title")}
						</span>
						{statusBadge}
					</div>
					<p className="mt-0.5 truncate text-xs text-muted-foreground">
						{instance.loaderVersion
							? t("common.metaPair", {
									first: `${loaderLabel} ${instance.gameVersion}`,
									second: instance.loaderVersion,
								})
							: `${loaderLabel} ${instance.gameVersion}`}
					</p>
				</div>
			</div>

			{canChangeVersion ? (
				<div className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground">
					<GitBranch className="size-3.5" />
					<span className="hidden @sm:inline">{t("instanceSettings.versionCard.change")}</span>
					<ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" />
				</div>
			) : null}
		</>
	)

	if (!canChangeVersion) {
		return (
			<div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 @md:p-5">
				{content}
			</div>
		)
	}

	return (
		<Link
			to="/instances/$instanceId/version"
			params={{ instanceId: instance.id }}
			className={cn(
				"group flex items-center justify-between gap-3 rounded-2xl border bg-card p-4 transition-colors hover:bg-foreground/4 @md:p-5",
				isIncomplete ? "border-amber-500/40" : "border-border",
			)}
		>
			{content}
		</Link>
	)
}

export default VersionCard
