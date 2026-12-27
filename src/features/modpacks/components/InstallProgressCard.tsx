import { Loader2 } from "lucide-react"
import { formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { resolveInstallProgressPct } from "@/shared/stores/useContentInstallStore"

interface InstallProgressCardProps {
	detail: string
	percentage?: number | null
	hint?: string
	className?: string
}

const InstallProgressCard = ({ detail, percentage, hint, className }: InstallProgressCardProps) => {
	const locale = useAppLocale()
	const progressPct = resolveInstallProgressPct(percentage)

	return (
		<div
			role="status"
			aria-live="polite"
			className={cn(
				"flex w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-primary/25 bg-primary/7 p-3.5",
				className,
			)}
		>
			<div className="flex min-w-0 items-center justify-between gap-2.5">
				<div className="flex min-w-0 items-center gap-2">
					<Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin text-primary" />
					<p className="min-w-0 truncate text-xs font-medium text-foreground">{detail}</p>
				</div>
				{progressPct !== null ? (
					<span className="shrink-0 rounded-full border border-primary/25 bg-primary/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary tabular-nums">
						{formatPercent(progressPct / 100, locale, { maximumFractionDigits: 0 })}
					</span>
				) : null}
			</div>

			<div
				aria-hidden="true"
				className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/10"
			>
				{progressPct !== null ? (
					<div
						className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
						style={{ width: `${progressPct}%` }}
					/>
				) : (
					<div className="h-full w-2/5 animate-pulse rounded-full bg-primary/75 motion-reduce:animate-none" />
				)}
			</div>

			{hint ? <p className="text-[11px] leading-snug text-muted-foreground">{hint}</p> : null}
		</div>
	)
}

export default InstallProgressCard
