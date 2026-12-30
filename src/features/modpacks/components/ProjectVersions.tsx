import { motion, useReducedMotion } from "motion/react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentVersion } from "@/bindings"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { formatLoaderLabel, formatReleaseChannel } from "@/shared/i18n/domainLabels"
import { formatDate, formatList, formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

const PAGE_SIZE = 25

const getReleaseChannelBadgeClass = (channel: string): string => {
	const normalized = channel.trim().toLowerCase()
	if (normalized === "release" || normalized === "lts") {
		return "border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
	}
	if (normalized === "beta") {
		return "border-amber-500/30 bg-amber-500/12 text-amber-400"
	}
	if (normalized === "alpha" || normalized === "snapshot") {
		return "border-rose-500/30 bg-rose-500/12 text-rose-400"
	}
	return "border-border/80 bg-foreground/4 text-muted-foreground"
}

interface ProjectVersionsProps {
	versions: UnifiedContentVersion[]
	projectType: string
	onInstall: (versionId: string) => void
}

const ProjectVersions = ({ versions, projectType, onInstall }: ProjectVersionsProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const prefersReducedMotion = useReducedMotion()

	const [page, setPage] = useState(1)

	const pageCount = Math.max(1, Math.ceil(versions.length / PAGE_SIZE))
	const visibleVersions = versions.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

	if (versions.length === 0) {
		return (
			<p className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
				{t("modpacks.noVersions")}
			</p>
		)
	}

	return (
		<section className="flex min-w-0 flex-col gap-3" aria-label={t("modpacks.versions")}>
			<motion.div
				key={page}
				initial={{ opacity: 0 }}
				animate={{ opacity: 1 }}
				transition={
					prefersReducedMotion ? INSTANT_TRANSITION : { duration: 0.12, ease: SMOOTH_EASE }
				}
				className="flex flex-col gap-2"
			>
				{visibleVersions.map((version) => {
					const metadata = [...version.gameVersions]
					if (projectType === "mod" || projectType === "modpack") {
						const localizedLoaders = version.loaders.map((loader) => {
							return formatLoaderLabel(loader, t)
						})
						metadata.push(...localizedLoaders)
					}

					const published = new Date(version.datePublished)
					if (version.datePublished && !Number.isNaN(published.getTime())) {
						metadata.push(formatDate(published, locale))
					}
					const metadataLabel = formatList(metadata, locale)

					return (
						<div
							key={version.id}
							className="flex min-w-0 flex-col items-stretch gap-2 rounded-xl border border-border bg-card/65 p-3 @md:flex-row @md:items-center @md:gap-3"
						>
							<div className="min-w-0 flex-1">
								<div className="flex min-w-0 items-center gap-2">
									<p
										title={version.name}
										className="min-w-0 truncate text-sm font-medium text-foreground"
									>
										{version.name}
									</p>
									<span
										className={cn(
											"shrink-0 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap",
											getReleaseChannelBadgeClass(version.versionType),
										)}
									>
										{formatReleaseChannel(version.versionType, t)}
									</span>
								</div>
								{metadataLabel ? (
									<p title={metadataLabel} className="mt-1 truncate text-xs text-muted-foreground">
										{metadataLabel}
									</p>
								) : null}
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={!version.downloadUrl || !version.filename}
								onClick={() => {
									onInstall(version.id)
								}}
								className="shrink-0 cursor-pointer"
							>
								{t("common.install")}
							</Button>
						</div>
					)
				})}
			</motion.div>
			{pageCount > 1 ? (
				<div className="flex flex-wrap items-center justify-center gap-3">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={page <= 1}
						onClick={() => {
							setPage((previous) => {
								return previous - 1
							})
						}}
					>
						{t("common.previous")}
					</Button>
					<span className="text-xs text-muted-foreground">
						{t("units.ratio", {
							current: formatNumber(page, locale),
							total: formatNumber(pageCount, locale),
						})}
					</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={page >= pageCount}
						onClick={() => {
							setPage((previous) => {
								return previous + 1
							})
						}}
					>
						{t("common.next")}
					</Button>
				</div>
			) : null}
		</section>
	)
}

export default ProjectVersions
