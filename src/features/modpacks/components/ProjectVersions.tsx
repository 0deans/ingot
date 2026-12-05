import { motion, useReducedMotion } from "motion/react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentVersion } from "@/bindings"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { Button } from "@/shared/ui/button"

const PAGE_SIZE = 25

interface ProjectVersionsProps {
	versions: UnifiedContentVersion[]
	projectType: string
	onInstall: (versionId: string) => void
}

const ProjectVersions = ({ versions, projectType, onInstall }: ProjectVersionsProps) => {
	const { t } = useTranslation()
	const prefersReducedMotion = useReducedMotion()

	const [page, setPage] = useState(1)

	const pageCount = Math.max(1, Math.ceil(versions.length / PAGE_SIZE))
	const visibleVersions = versions.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

	if (versions.length === 0) {
		return (
			<p className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
				{t("modpacks.noVersions", { defaultValue: "No releases available." })}
			</p>
		)
	}

	return (
		<section
			className="flex min-w-0 flex-col gap-3"
			aria-label={t("modpacks.versions", { defaultValue: "Versions" })}
		>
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
						metadata.push(...version.loaders)
					}

					const published = new Date(version.datePublished)
					if (version.datePublished && !Number.isNaN(published.getTime())) {
						metadata.push(published.toLocaleDateString())
					}
					const metadataLabel = metadata.join(" · ")

					return (
						<div
							key={version.id}
							className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/65 p-3"
						>
							<div className="min-w-0 flex-1">
								<p className="text-sm font-medium wrap-break-word">
									{version.name} · {version.versionType}
								</p>
								{metadataLabel ? (
									<p className="text-xs wrap-break-word text-muted-foreground">{metadataLabel}</p>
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
						{t("common.previous", { defaultValue: "Previous" })}
					</Button>
					<span className="text-xs text-muted-foreground">
						{page} / {pageCount}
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
						{t("common.next", { defaultValue: "Next" })}
					</Button>
				</div>
			) : null}
		</section>
	)
}

export default ProjectVersions
