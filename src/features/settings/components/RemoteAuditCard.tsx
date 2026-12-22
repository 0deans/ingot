import { ChevronDown, History, Loader2, RefreshCw } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { RemoteAuditEntry, RemoteAuditOutcome } from "@/bindings"
import { useLocalRemoteAudit } from "@/features/settings/api/remoteApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

const formatTimestamp = (unixMs: number, language: string | undefined): string => {
	try {
		return new Intl.DateTimeFormat(language, {
			dateStyle: "medium",
			timeStyle: "short",
		}).format(new Date(unixMs))
	} catch {
		return new Date(unixMs).toISOString()
	}
}

const getOutcomeBadgeClassName = (outcome: RemoteAuditOutcome): string => {
	switch (outcome) {
		case "succeeded": {
			return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
		}
		case "denied":
		case "failed": {
			return "border-destructive/30 bg-destructive/10 text-destructive"
		}
		case "uncertain":
		case "partial": {
			return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
		}
		case "accepted":
		case "cancelled": {
			return "border-border bg-foreground/5 text-muted-foreground"
		}
	}
}

const RemoteAuditCard = () => {
	const { t, i18n } = useTranslation()
	const auditQuery = useLocalRemoteAudit()

	const [expanded, setExpanded] = useState(false)

	const entries = useMemo(() => {
		const pages = auditQuery.data?.pages ?? []
		const collected: RemoteAuditEntry[] = []
		for (const page of pages) {
			collected.push(...page.entries)
		}
		return collected
	}, [auditQuery.data])

	const totalRetained = auditQuery.data?.pages[0]?.totalRetained ?? 0

	const renderBody = () => {
		if (auditQuery.isLoading) {
			return (
				<div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-foreground/2 px-4 py-7 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin text-primary" />
					<span>{t("settings.remote.audit.loading")}</span>
				</div>
			)
		}

		if (auditQuery.isError) {
			return (
				<div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-6 text-center">
					<p role="alert" className="text-xs font-medium wrap-anywhere text-destructive">
						{getApiErrorMessage(auditQuery.error, t("settings.remote.audit.loadError"))}
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							void auditQuery.refetch()
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("common.retry")}</span>
					</Button>
				</div>
			)
		}

		if (entries.length === 0) {
			return (
				<div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-foreground/2 px-4 py-7 text-center">
					<History className="size-5 text-muted-foreground" />
					<p className="text-xs font-semibold text-foreground">
						{t("settings.remote.audit.emptyTitle")}
					</p>
					<p className="max-w-sm text-[11.5px] leading-relaxed text-muted-foreground">
						{t("settings.remote.audit.emptyDescription")}
					</p>
				</div>
			)
		}

		return (
			<div className="grid gap-2">
				{entries.map((entry) => {
					const timestampText = formatTimestamp(entry.lastSeenUnixMs, i18n.resolvedLanguage)
					const actionLabel = t(`servers.remote.actions.${entry.actionCategory}`)
					const outcomeLabel = t(`settings.remote.audit.outcomes.${entry.outcome}`)
					const repeatText = t("settings.remote.audit.repeatCount", {
						count: entry.repeatCount,
					})
					const serverDisplay = entry.serverId ?? t("settings.remote.audit.unknownServer")

					return (
						<div
							key={entry.id}
							className="flex flex-col gap-1.5 rounded-xl border border-border bg-foreground/3 px-3 py-2.5"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-xs font-semibold text-foreground">{actionLabel}</span>
									<span
										className={cn(
											"inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
											getOutcomeBadgeClassName(entry.outcome),
										)}
									>
										{outcomeLabel}
									</span>
									<span className="rounded-full border border-border bg-background/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
										{repeatText}
									</span>
								</div>
								<span className="text-[11px] text-muted-foreground">{timestampText}</span>
							</div>
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
								<span className="min-w-0 break-all">
									{t("settings.remote.audit.peerLabel")}:{" "}
									<code className="font-mono text-foreground">{entry.peerId}</code>
								</span>
								<span className="min-w-0 break-all">
									{t("settings.remote.audit.serverLabel")}:{" "}
									<code className="font-mono text-foreground">{serverDisplay}</code>
								</span>
							</div>
						</div>
					)
				})}
			</div>
		)
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={History}
					title={t("settings.remote.audit.title")}
					description={t("settings.remote.audit.description")}
				/>
				<div className="flex shrink-0 flex-wrap items-center gap-2 @xl:flex-nowrap">
					{auditQuery.isSuccess ? (
						<span className="shrink-0 rounded-full border border-border bg-foreground/5 px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground">
							{t("settings.remote.audit.totalRetained", { count: totalRetained })}
						</span>
					) : null}
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={auditQuery.isFetching}
						onClick={() => {
							void auditQuery.refetch()
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						<RefreshCw
							className={cn("size-3.5 shrink-0", auditQuery.isFetching && "animate-spin")}
						/>
						<span>{t("common.refresh")}</span>
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-expanded={expanded}
						onClick={() => {
							setExpanded((previous) => {
								return !previous
							})
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						<ChevronDown
							aria-hidden="true"
							className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-180")}
						/>
						<span>
							{expanded
								? t("common.hide", { defaultValue: "Hide" })
								: t("common.show", { defaultValue: "Show" })}
						</span>
					</Button>
				</div>
			</SettingsSectionCard.Header>

			{expanded ? (
				<SettingsSectionCard.Body className="grid gap-3">
					{renderBody()}

					{auditQuery.hasNextPage ? (
						<div className="flex justify-center pt-1">
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={auditQuery.isFetchingNextPage}
								onClick={() => {
									void auditQuery.fetchNextPage()
								}}
								className="cursor-pointer rounded-xl text-xs"
							>
								{auditQuery.isFetchingNextPage
									? t("settings.remote.audit.loadingMore")
									: t("settings.remote.audit.loadMore")}
							</Button>
						</div>
					) : null}
				</SettingsSectionCard.Body>
			) : null}
		</SettingsSectionCard>
	)
}

export default RemoteAuditCard
