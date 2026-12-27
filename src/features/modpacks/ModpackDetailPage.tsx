import { getRouteApi, Link } from "@tanstack/react-router"
import { ArrowLeft, Loader2, Package } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentDetails } from "@/bindings"
import { useContentDetails } from "@/features/modpacks/api/contentApi"
import DownloadCount from "@/features/modpacks/components/DownloadCount"
import InstallProgressCard from "@/features/modpacks/components/InstallProgressCard"
import ModpackGallery from "@/features/modpacks/components/ModpackGallery"
import ModpacksLoading from "@/features/modpacks/components/ModpacksLoading"
import ModpacksPageLayout from "@/features/modpacks/components/ModpacksPageLayout"
import ProjectDescription, {
	renderProjectDescriptionHtml,
} from "@/features/modpacks/components/ProjectDescription"
import ProjectVersions from "@/features/modpacks/components/ProjectVersions"
import VersionInstallDrawer from "@/features/modpacks/components/VersionInstallDrawer"
import { resolveLegacyContentId } from "@/features/modpacks/contentIdentity"
import { contentSourceSchema } from "@/features/modpacks/search"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import DetailHeader from "@/shared/components/DetailHeader"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import {
	formatContentSource,
	formatLoaderLabel,
	formatProcessPhase,
} from "@/shared/i18n/domainLabels"
import { formatList, formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import {
	buildContentProjectKey,
	findActiveInstallForProject,
	resolveInstallProgressPct,
	useContentInstallStore,
} from "@/shared/stores/useContentInstallStore"
import { Button } from "@/shared/ui/button"

interface ModpackDetailPageProps {
	source: string
	projectId: string
}

type DetailSection = "overview" | "versions" | "gallery"

const modpackDetailRoute = getRouteApi("/modpacks/$source/$projectId")

const getSupportedGameVersions = (project: UnifiedContentDetails): string[] => {
	if (project.gameVersions.length > 0) {
		return project.gameVersions
	}

	const versions = new Set<string>()
	for (const release of project.versions) {
		for (const version of release.gameVersions) {
			versions.add(version)
		}
	}
	return [...versions]
}

const ModpackDetailPage = ({ source, projectId }: ModpackDetailPageProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const prefersReducedMotion = useReducedMotion()
	const search = modpackDetailRoute.useSearch()

	const prefixedIdentity = resolveLegacyContentId(projectId)
	const validSource = contentSourceSchema.safeParse(source).success
	const validIdentity = validSource && (!prefixedIdentity || prefixedIdentity.source === source)
	const cleanProjectId = prefixedIdentity?.projectId ?? projectId
	const details = useContentDetails(validIdentity ? source : "", cleanProjectId)

	const [drawerVersion, setDrawerVersion] = useState<string | null>(null)
	const [section, setSection] = useState<DetailSection>("overview")

	const detailProjectKey = details.data
		? buildContentProjectKey(details.data.source, details.data.id)
		: ""
	const activeInstall = useContentInstallStore((state) => {
		return detailProjectKey
			? findActiveInstallForProject(state.activeInstalls, detailProjectKey)
			: undefined
	})
	const trackingId = activeInstall?.trackingId
	const installProgress = useInstanceRuntimeStore((state) => {
		return trackingId ? state.progressByInstance[trackingId] : undefined
	})

	const supportedGameVersions = useMemo(() => {
		if (!details.data) {
			return []
		}
		return getSupportedGameVersions(details.data)
	}, [details.data])

	const descriptionHtml = useMemo(() => {
		if (!details.data) {
			return ""
		}
		return renderProjectDescriptionHtml(details.data.body, details.data.source)
	}, [details.data])

	if (!validIdentity) {
		return (
			<ModpacksPageLayout>
				<p role="alert">{t("modpacks.loadError")}</p>
			</ModpacksPageLayout>
		)
	}

	if (details.isPending) {
		return (
			<ModpacksPageLayout>
				<ModpacksLoading variant="detail" />
			</ModpacksPageLayout>
		)
	}

	if (details.isError) {
		return (
			<ModpacksPageLayout>
				<div role="alert">
					{t("modpacks.loadError")}{" "}
					<Button
						type="button"
						onClick={() => {
							void details.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			</ModpacksPageLayout>
		)
	}

	const project = details.data
	const isInstalling = activeInstall !== undefined
	const installProgressPct = resolveInstallProgressPct(installProgress?.percentage)
	const installProgressDetail =
		installProgress?.detail ||
		(installProgress?.phase ? formatProcessPhase(installProgress.phase, t) : undefined) ||
		activeInstall?.subtitle ||
		t("modpacks.preparingDownload")
	let installHeaderLabel = t("common.install")
	if (isInstalling && installProgressPct !== null) {
		installHeaderLabel = t("modpacks.installingPercent", {
			percent: formatPercent(installProgressPct / 100, locale, { maximumFractionDigits: 0 }),
		})
	} else if (isInstalling) {
		installHeaderLabel = t("modpacks.installing")
	}
	const sectionOptions: SegmentedOption<DetailSection>[] = [
		{ value: "overview", label: t("modpacks.overview") },
		{ value: "versions", label: t("modpacks.versions") },
	]
	if (project.screenshots.length > 0) {
		sectionOptions.push({
			value: "gallery",
			label: t("modpacks.galleryTitle"),
		})
	}

	const safeWebsite = project.websiteUrl?.startsWith("https://") ? project.websiteUrl : null
	let providerWebsite = safeWebsite
	const localizedLoaders = project.loaders.map((loader) => {
		return formatLoaderLabel(loader, t)
	})
	const localizedLoadersText = formatList(localizedLoaders, locale)
	if (project.source === "modrinth" && project.slug) {
		providerWebsite = `https://modrinth.com/${encodeURIComponent(project.projectType)}/${encodeURIComponent(project.slug)}`
	}

	return (
		<ModpacksPageLayout>
			<DetailHeader>
				<div className="flex min-w-0 flex-1 items-center gap-3">
					<Link
						to="/modpacks"
						search={search}
						aria-label={t("modpacks.backToModpacksAria")}
						className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground md:size-8"
					>
						<ArrowLeft className="size-4" />
					</Link>
					<div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-foreground/5 md:size-10">
						{project.iconUrl ? (
							<img
								src={project.iconUrl}
								alt=""
								decoding="async"
								className="size-full object-cover"
							/>
						) : (
							<Package aria-hidden="true" className="size-6 text-muted-foreground" />
						)}
					</div>
					<div className="min-w-0 flex-1">
						<h1 className="max-w-full truncate text-base font-semibold tracking-tight text-foreground @md:text-lg">
							{project.title}
						</h1>
						<div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground @md:text-xs">
							<span className="wrap-break-word">
								{project.author
									? t("modpacks.authorWithSource", {
											author: project.author,
											source: formatContentSource(project.source, t),
										})
									: formatContentSource(project.source, t)}
							</span>
							<DownloadCount count={project.downloads} />
						</div>
					</div>
				</div>
				<div className="flex w-full shrink-0 items-center justify-end gap-2 @sm:w-auto">
					<Button
						type="button"
						variant={isInstalling ? "secondary" : "default"}
						onClick={() => {
							setDrawerVersion("")
						}}
						className="cursor-pointer rounded-xl font-medium tabular-nums"
					>
						{isInstalling ? (
							<Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-primary" />
						) : null}
						<span>{installHeaderLabel}</span>
					</Button>
				</div>
			</DetailHeader>

			{isInstalling ? (
				<InstallProgressCard
					detail={installProgressDetail}
					percentage={installProgress?.percentage}
					hint={t("modpacks.trackInProcesses")}
				/>
			) : null}

			<SegmentedControl
				value={section}
				options={sectionOptions}
				onChange={setSection}
				tone="emerald"
				className="max-w-full"
			/>

			<AnimatePresence initial={false} mode="wait">
				<motion.div
					key={section}
					initial={{ opacity: 0 }}
					animate={{ opacity: 1 }}
					exit={{ opacity: 0 }}
					transition={
						prefersReducedMotion ? INSTANT_TRANSITION : { duration: 0.12, ease: SMOOTH_EASE }
					}
				>
					{section === "overview" ? (
						<div className="flex min-w-0 flex-col gap-4">
							<p className="text-sm wrap-break-word">{project.description}</p>
							{providerWebsite ? (
								<a
									href={providerWebsite}
									target="_blank"
									rel="noopener noreferrer"
									className="text-sm text-primary"
								>
									{t("modpacks.providerPage")}
								</a>
							) : null}
							{supportedGameVersions.length ? (
								<p className="text-xs wrap-break-word">
									{t("common.pairColon", {
										label: t("modpacks.version"),
										value: formatList(supportedGameVersions, locale),
									})}
								</p>
							) : null}
							{(project.projectType === "mod" || project.projectType === "modpack") &&
							project.loaders.length ? (
								<p className="text-xs wrap-break-word">
									{t("common.pairColon", {
										label: t("modpacks.loader"),
										value: localizedLoadersText,
									})}
								</p>
							) : null}
							<ProjectDescription
								body={project.body}
								source={project.source}
								sanitizedHtml={descriptionHtml}
							/>
						</div>
					) : null}
					{section === "versions" ? (
						<ProjectVersions
							key={`${project.source}:${project.id}`}
							versions={project.versions}
							projectType={project.projectType}
							onInstall={setDrawerVersion}
						/>
					) : null}
					{section === "gallery" && project.screenshots.length > 0 ? (
						<ModpackGallery screenshots={project.screenshots} packName={project.title} />
					) : null}
				</motion.div>
			</AnimatePresence>

			{drawerVersion !== null ? (
				<VersionInstallDrawer
					item={project}
					targetInstanceId={search.instance}
					initialVersionId={drawerVersion}
					onClose={() => {
						setDrawerVersion(null)
					}}
				/>
			) : null}
		</ModpacksPageLayout>
	)
}

export default ModpackDetailPage
