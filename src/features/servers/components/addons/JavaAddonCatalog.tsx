import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import type { PluginProject, PluginSource, ServerConfig } from "@/bindings"
import ProjectDescription from "@/features/modpacks/components/ProjectDescription"
import SourceIcon from "@/features/modpacks/components/SourceIcon"
import {
	useInstallServerPlugin,
	useSearchServerPlugins,
	useServerPluginPage,
	useServerPluginVersions,
} from "@/features/servers/api/serverPluginsApi"
import { supportsHangar } from "@/features/servers/components/addons/addonModel"
import AddonPagination from "@/features/servers/components/addons/AddonPagination"
import AddonProjectDetails from "@/features/servers/components/addons/AddonProjectDetails"
import AddonRequestState from "@/features/servers/components/addons/AddonRequestState"
import AddonRow from "@/features/servers/components/addons/AddonRow"
import AddonSearchControls from "@/features/servers/components/addons/AddonSearchControls"
import { formatContentSource, formatReleaseChannel } from "@/shared/i18n/domainLabels"
import { formatList } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { toast } from "@/shared/ui/sonner"
import { Switch } from "@/shared/ui/switch"

interface JavaAddonCatalogProps {
	server: ServerConfig
	canChange: boolean
}

interface JavaAddonDetailsProps {
	serverId: string
	project: PluginProject
	canChange: boolean
	close: () => void
}

type CatalogSort = "downloads" | "relevance" | "updated" | "newest" | "stars"

const PAGE_SIZE = 20

const JavaAddonDetails = ({ serverId, project, canChange, close }: JavaAddonDetailsProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const page = useServerPluginPage(project.source, project.id)
	const versions = useServerPluginVersions(serverId, project.source, project.id, true)
	const install = useInstallServerPlugin()

	const releases = (versions.data ?? []).map((version) => {
		return {
			id: version.id,
			label: t("common.metaPair", {
				first: version.versionNumber,
				second: formatReleaseChannel(version.channel, t),
			}),
			gameVersions: version.gameVersions,
			available: Boolean(version.downloadUrl),
			externalUrl: version.externalUrl,
		}
	})

	return (
		<AddonProjectDetails
			title={project.title}
			iconUrl={project.iconUrl}
			description={project.description}
			pageUrl={project.pageUrl}
			releases={releases}
			canChange={canChange}
			pending={install.isPending}
			error={install.error}
			onBack={close}
			install={(versionId) => {
				if (!canChange || install.isPending) {
					return
				}
				install.mutate(
					{ serverId, source: project.source, projectId: project.id, versionId },
					{
						onSuccess: (report) => {
							if (report.warnings.length > 0) {
								toast.warning(report.warnings.join("\n"))
							}
							const installedLabel =
								report.installed.length > 0 ? formatList(report.installed, locale) : project.title
							toast.success(t("servers.addons.installedProject", { name: installedLabel }))
							close()
						},
					},
				)
			}}
		>
			{project.playersNeedIt && (
				<p className="text-sm text-muted-foreground">{t("servers.addons.clientRequired")}</p>
			)}
			<AddonRequestState
				pending={page.isPending}
				error={page.error}
				retry={() => {
					void page.refetch()
				}}
			/>
			{page.data && <ProjectDescription body={page.data} source={project.source} />}
			<AddonRequestState
				pending={versions.isPending}
				error={versions.error}
				empty={versions.isSuccess && releases.length === 0}
				emptyMessage={t("servers.addons.noCompatibleReleases")}
				retry={() => {
					void versions.refetch()
				}}
			/>
		</AddonProjectDetails>
	)
}

const JavaAddonCatalog = ({ server, canChange }: JavaAddonCatalogProps) => {
	const { t } = useTranslation()

	const [query, setQuery] = useState("")
	const [source, setSource] = useState<PluginSource>("modrinth")
	const [sort, setSort] = useState<CatalogSort>("relevance")
	const [compatibleOnly, setCompatibleOnly] = useState(true)
	const [page, setPage] = useState(0)
	const searchCatalog = useCallback((next: string) => {
		setQuery(next)
		setPage(0)
	}, [])
	const [project, setProject] = useState<PluginProject | null>(null)

	const results = useSearchServerPlugins({
		serverId: server.id,
		source,
		query,
		sort,
		compatibleOnly,
		page,
	})
	const projects = results.data?.items ?? []
	const hasNext = (results.data?.total ?? 0) > (page + 1) * PAGE_SIZE
	const sourceLabels: Record<PluginSource, string> = {
		modrinth: formatContentSource("modrinth", t),
		hangar: formatContentSource("hangar", t),
	}
	const sortLabels: Record<CatalogSort, string> = {
		relevance: t("servers.addons.relevance"),
		downloads: t("servers.addons.downloads"),
		updated: t("servers.addons.updated"),
		newest: t("servers.addons.newest"),
		stars: t("servers.addons.stars"),
	}
	const sortOptions: CatalogSort[] =
		source === "hangar"
			? ["downloads", "updated", "newest", "stars"]
			: ["relevance", "updated", "newest"]

	return (
		<>
			<div hidden={project !== null}>
				<div className="flex min-w-0 flex-col gap-3">
					<AddonSearchControls onSearch={searchCatalog}>
						{supportsHangar(server.core) && (
							<Select<PluginSource>
								value={source}
								items={sourceLabels}
								onValueChange={(next) => {
									if (next) {
										setSource(next)
										setSort(next === "hangar" ? "downloads" : "relevance")
										setPage(0)
									}
								}}
							>
								<SelectTrigger
									aria-label={t("servers.addons.provider")}
									className="min-h-11 pointer-fine:min-h-0"
								>
									<SelectValue>
										<SourceIcon source={source} />
										{sourceLabels[source]}
									</SelectValue>
								</SelectTrigger>
								<SelectContent align="start" fitOptions>
									<SelectItem value="modrinth" label={sourceLabels.modrinth}>
										<span className="flex items-center gap-2">
											<SourceIcon source="modrinth" />
											{sourceLabels.modrinth}
										</span>
									</SelectItem>
									<SelectItem value="hangar" label={sourceLabels.hangar}>
										<span className="flex items-center gap-2">
											<SourceIcon source="hangar" />
											{sourceLabels.hangar}
										</span>
									</SelectItem>
								</SelectContent>
							</Select>
						)}
						<Select<CatalogSort>
							value={sort}
							onValueChange={(next) => {
								if (next) {
									setSort(next)
									setPage(0)
								}
							}}
						>
							<SelectTrigger
								aria-label={t("servers.addons.sort")}
								className="min-h-11 pointer-fine:min-h-0"
							>
								<SelectValue>{sortLabels[sort]}</SelectValue>
							</SelectTrigger>
							<SelectContent align="start" fitOptions>
								{sortOptions.map((option) => {
									return (
										<SelectItem key={option} value={option}>
											{sortLabels[option]}
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
						<label className="flex min-h-11 items-center gap-2 text-xs text-muted-foreground pointer-fine:min-h-0">
							<Switch
								checked={compatibleOnly}
								onCheckedChange={(checked) => {
									setCompatibleOnly(checked)
									setPage(0)
								}}
							/>
							{t("servers.addons.compatibleOnly")}
						</label>
					</AddonSearchControls>

					<AddonRequestState
						pending={results.isPending}
						error={results.error}
						empty={results.isSuccess && projects.length === 0}
						retry={() => {
							void results.refetch()
						}}
					/>
					{projects.length > 0 && (
						<ul className="grid min-w-0 gap-2 @3xl:grid-cols-2">
							{projects.map((item) => {
								return (
									<AddonRow
										key={item.id}
										name={item.title}
										metadata={item.author}
										description={item.description}
										iconUrl={item.iconUrl}
										onOpen={() => {
											setProject(item)
										}}
									/>
								)
							})}
						</ul>
					)}
					<AddonPagination page={page} hasNext={hasNext} changePage={setPage} />
				</div>
			</div>
			{project && (
				<JavaAddonDetails
					key={project.id}
					serverId={server.id}
					project={project}
					canChange={canChange}
					close={() => {
						setProject(null)
					}}
				/>
			)}
		</>
	)
}

export default JavaAddonCatalog
