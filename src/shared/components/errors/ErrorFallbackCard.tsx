import type { TFunction } from "i18next"
import {
	AlertTriangle,
	Check,
	ChevronDown,
	ChevronRight,
	Copy,
	Home,
	RefreshCw,
	RotateCcw,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
	buildErrorDiagnosticReport,
	type ErrorScope,
	extractErrorDetails,
} from "@/shared/lib/errorFormatting"
import { cn } from "@/shared/lib/utils"

type CopyStatus = "idle" | "copied" | "failed"

interface ErrorCopySpec {
	badge: string
	title: string
	description: string
}

const getErrorCopy = (t: TFunction, scope: ErrorScope, isBackendLike: boolean): ErrorCopySpec => {
	if (scope === "root") {
		return {
			badge: t("errors.fallback.root.badge"),
			title: t("errors.fallback.root.title"),
			description: isBackendLike
				? t("errors.fallback.root.backendDescription")
				: t("errors.fallback.root.renderDescription"),
		}
	}

	if (scope === "shell") {
		return {
			badge: t("errors.fallback.shell.badge"),
			title: t("errors.fallback.shell.title"),
			description: t("errors.fallback.shell.description"),
		}
	}

	return {
		badge: t("errors.fallback.route.badge"),
		title: t("errors.fallback.route.title"),
		description: isBackendLike
			? t("errors.fallback.route.backendDescription")
			: t("errors.fallback.route.renderDescription"),
	}
}

interface ErrorFallbackCardProps {
	error: unknown
	scope?: ErrorScope
	routePath?: string
	onRetry?: () => void
	onGoHome?: () => void
	onReloadApp?: () => void
}

const ErrorFallbackCard = ({
	error,
	scope = "route",
	routePath,
	onRetry,
	onGoHome,
	onReloadApp,
}: ErrorFallbackCardProps) => {
	const { t } = useTranslation()

	const copyResetTimerRef = useRef<number | null>(null)

	const [copyStatus, setCopyStatus] = useState<CopyStatus>("idle")
	const [detailsExpanded, setDetailsExpanded] = useState(false)

	const details = useMemo(() => {
		return extractErrorDetails(error)
	}, [error])

	const diagnosticReport = useMemo(() => {
		return buildErrorDiagnosticReport({ details, scope, routePath })
	}, [details, routePath, scope])

	useEffect(() => {
		return () => {
			if (copyResetTimerRef.current !== null) {
				window.clearTimeout(copyResetTimerRef.current)
			}
		}
	}, [])

	const scheduleCopyReset = () => {
		if (copyResetTimerRef.current !== null) {
			window.clearTimeout(copyResetTimerRef.current)
		}
		copyResetTimerRef.current = window.setTimeout(() => {
			setCopyStatus("idle")
			copyResetTimerRef.current = null
		}, 1800)
	}

	const copyDiagnostics = async () => {
		try {
			await navigator.clipboard.writeText(diagnosticReport)
			setCopyStatus("copied")
		} catch {
			setCopyStatus("failed")
		}
		scheduleCopyReset()
	}

	const handleCopyClick = () => {
		void copyDiagnostics()
	}

	const copySpec = getErrorCopy(t, scope, details.isBackendLike)
	const hasTechnicalDetails = Boolean(details.stack || routePath)
	const copyButtonLabels: Record<CopyStatus, string> = {
		idle: t("errors.fallback.copyDiagnostics"),
		copied: t("common.copied"),
		failed: t("common.copyFailed"),
	}
	const copyButtonLabel = copyButtonLabels[copyStatus]

	return (
		<div className="ingot-glass relative w-full max-w-2xl overflow-hidden rounded-2xl border border-border/80 p-4 shadow-xl select-none sm:p-6">
			<div className="flex min-w-0 flex-wrap items-center gap-1.5">
				<span
					title={copySpec.badge}
					className="max-w-full truncate rounded-lg border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 text-[10px] leading-snug font-semibold tracking-wide text-rose-500 uppercase"
				>
					{copySpec.badge}
				</span>
				{routePath ? (
					<span
						title={routePath}
						className="max-w-full truncate rounded-full border border-border bg-foreground/5 px-2 py-0.5 font-mono text-[10px] whitespace-nowrap text-muted-foreground"
					>
						{routePath}
					</span>
				) : null}
			</div>

			<div className="mt-2.5 flex min-w-0 items-center gap-3">
				<div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-rose-500/25 bg-rose-500/12 text-rose-500">
					<AlertTriangle className="size-4.5" />
				</div>
				<h1 className="min-w-0 flex-1 text-sm leading-snug font-semibold text-foreground">
					{copySpec.title}
				</h1>
			</div>

			<p className="mt-2 text-xs leading-relaxed text-muted-foreground">{copySpec.description}</p>

			<div className="mt-3.5 rounded-xl border border-border bg-black/5 px-3 py-2.5 dark:bg-black/30">
				<p
					title={details.summary}
					className="line-clamp-3 font-mono text-xs leading-relaxed wrap-anywhere text-foreground/95 select-text"
				>
					{details.summary}
				</p>
			</div>

			<div className="mt-3 rounded-xl border border-border bg-foreground/3">
				<div className="flex min-w-0 items-center justify-between gap-2 px-2.5 py-2 sm:px-3">
					{hasTechnicalDetails ? (
						<button
							type="button"
							aria-expanded={detailsExpanded}
							title={t("errors.fallback.technicalDetails")}
							onClick={() => {
								setDetailsExpanded((prev) => {
									return !prev
								})
							}}
							className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground"
						>
							{detailsExpanded ? (
								<ChevronDown className="size-3.5 shrink-0" />
							) : (
								<ChevronRight className="size-3.5 shrink-0" />
							)}
							<span className="truncate">{t("errors.fallback.technicalDetails")}</span>
						</button>
					) : (
						<span className="min-w-0 truncate text-[11px] font-medium whitespace-nowrap text-muted-foreground">
							{t("errors.fallback.diagnostics")}
						</span>
					)}

					<button
						type="button"
						title={copyButtonLabel}
						onClick={handleCopyClick}
						className={cn(
							"inline-flex min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors sm:px-2",
							copyStatus === "copied"
								? "text-emerald-500"
								: "text-muted-foreground hover:bg-foreground/6 hover:text-foreground",
						)}
					>
						{copyStatus === "copied" ? (
							<Check className="size-3 shrink-0" />
						) : (
							<Copy className="size-3 shrink-0" />
						)}
						<span className="truncate">{copyButtonLabel}</span>
					</button>
				</div>

				{detailsExpanded && hasTechnicalDetails ? (
					<div className="border-t border-border bg-black/5 px-3 py-2.5 dark:bg-black/30">
						<pre className="custom-scrollbar max-h-44 overflow-y-auto font-mono text-[11px] leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground select-text sm:max-h-52">
							{diagnosticReport}
						</pre>
					</div>
				) : null}
			</div>

			<div className="mt-4 flex flex-col-reverse gap-2 sm:mt-5 sm:flex-row sm:items-center sm:justify-end">
				{onGoHome ? (
					<button
						type="button"
						onClick={onGoHome}
						className="inline-flex h-8 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-border bg-foreground/5 px-3 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground sm:mr-auto sm:w-auto"
					>
						<Home className="size-3.5 shrink-0" />
						<span>{t("common.goToPlay")}</span>
					</button>
				) : null}

				{onReloadApp ? (
					<button
						type="button"
						onClick={onReloadApp}
						className="inline-flex h-8 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-border bg-foreground/5 px-3 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-foreground/10 sm:w-auto"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("common.reloadApp")}</span>
					</button>
				) : null}

				{onRetry ? (
					<button
						type="button"
						onClick={onRetry}
						className="inline-flex h-8 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-semibold whitespace-nowrap text-primary-foreground shadow-sm transition-opacity hover:opacity-90 sm:w-auto"
					>
						<RotateCcw className="size-3.5 shrink-0" />
						<span>{t("common.tryAgain")}</span>
					</button>
				) : null}
			</div>
		</div>
	)
}

export default ErrorFallbackCard
