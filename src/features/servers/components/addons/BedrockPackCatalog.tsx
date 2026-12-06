import { useQuery } from "@tanstack/react-query"
import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentItem } from "@/bindings"
import { contentSearchQueryOptions, useContentDetails } from "@/features/modpacks/api/contentApi"
import ProjectDescription from "@/features/modpacks/components/ProjectDescription"
import { useInstallBedrockPack } from "@/features/servers/api/serverPlayersAndMapApi"
import AddonPagination from "@/features/servers/components/addons/AddonPagination"
import AddonProjectDetails from "@/features/servers/components/addons/AddonProjectDetails"
import AddonRequestState from "@/features/servers/components/addons/AddonRequestState"
import AddonRow from "@/features/servers/components/addons/AddonRow"
import AddonSearchControls from "@/features/servers/components/addons/AddonSearchControls"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { toast } from "@/shared/ui/sonner"

interface BedrockPackCatalogProps {
	serverId: string
	canChange: boolean
}

interface BedrockPackDetailsProps extends BedrockPackCatalogProps {
	project: UnifiedContentItem
	close: () => void
}

type PackCategory = "bedrock" | "addon" | "resourcepack"
type PackSort = "downloads" | "relevance" | "updated" | "newest"

const PAGE_SIZE = 20
const PACK_CATEGORIES: PackCategory[] = ["bedrock", "addon", "resourcepack"]
const PACK_SORTS: PackSort[] = ["downloads", "relevance", "updated", "newest"]

const BedrockPackDetails = ({ serverId, project, canChange, close }: BedrockPackDetailsProps) => {
	const { t } = useTranslation()
	const details = useContentDetails("curseforge", project.id)
	const install = useInstallBedrockPack()

	const releases = (details.data?.versions ?? []).map((version) => {
		return {
			id: version.id,
			label: version.name || version.versionNumber,
			gameVersions: version.gameVersions,
			available: Boolean(version.downloadUrl && version.filename),
		}
	})

	return (
		<AddonProjectDetails
			title={project.title}
			iconUrl={project.iconUrl}
			description={project.description}
			pageUrl={project.websiteUrl}
			releases={releases}
			canChange={canChange}
			pending={install.isPending}
			error={install.error}
			onBack={close}
			install={(versionId) => {
				const version = details.data?.versions.find((candidate) => {
					return candidate.id === versionId
				})
				if (!canChange || install.isPending || !version?.downloadUrl || !version.filename) {
					return
				}
				install.mutate(
					{ serverId, downloadUrl: version.downloadUrl, filename: version.filename },
					{
						onSuccess: () => {
							toast.success(
								t("servers.addons.installedProject", {
									defaultValue: "Installed {{name}}.",
									name: project.title,
								}),
							)
							close()
						},
					},
				)
			}}
		>
			<AddonRequestState
				pending={details.isPending}
				error={details.error}
				empty={details.isSuccess && releases.length === 0}
				emptyMessage={t("servers.addons.noDownload", {
					defaultValue:
						"There is no downloadable release. Check the provider page for availability.",
				})}
				retry={() => {
					void details.refetch()
				}}
			/>
			{details.data?.body && <ProjectDescription body={details.data.body} source="curseforge" />}
			{releases.some((release) => {
				return !release.available
			}) && (
				<p className="text-xs text-muted-foreground">
					{t("servers.addons.restrictedPacks", {
						defaultValue: "Some releases can only be downloaded on the provider page.",
					})}
				</p>
			)}
		</AddonProjectDetails>
	)
}

const BedrockPackCatalog = ({ serverId, canChange }: BedrockPackCatalogProps) => {
	const { t } = useTranslation()

	const [query, setQuery] = useState("")
	const [category, setCategory] = useState<PackCategory>("bedrock")
	const [sort, setSort] = useState<PackSort>("downloads")
	const [page, setPage] = useState(0)
	const searchCatalog = useCallback((next: string) => {
		setQuery(next)
		setPage(0)
	}, [])
	const [project, setProject] = useState<UnifiedContentItem | null>(null)

	const results = useQuery(
		contentSearchQueryOptions({
			source: "curseforge",
			projectType: category,
			query,
			gameVersion: null,
			loader: "bedrock",
			sort,
			page,
			pageSize: PAGE_SIZE,
		}),
	)
	const projects = results.data?.items ?? []
	const hasNext = (results.data?.totalHits ?? 0) > (page + 1) * PAGE_SIZE
	const categories: Record<PackCategory, string> = {
		bedrock: t("servers.addons.allPacks", { defaultValue: "All packs" }),
		addon: t("servers.addons.behaviorPacks", { defaultValue: "Behavior packs" }),
		resourcepack: t("servers.addons.resourcePacks", { defaultValue: "Resource packs" }),
	}
	const sorts: Record<PackSort, string> = {
		relevance: t("servers.addons.relevance", { defaultValue: "Relevance" }),
		downloads: t("servers.addons.downloads", { defaultValue: "Downloads" }),
		updated: t("servers.addons.updated", { defaultValue: "Recently updated" }),
		newest: t("servers.addons.newest", { defaultValue: "Newest" }),
	}

	return (
		<>
			<div hidden={project !== null}>
				<div className="flex min-w-0 flex-col gap-3">
					<AddonSearchControls onSearch={searchCatalog}>
						<Select<PackCategory>
							value={category}
							onValueChange={(next) => {
								if (next) {
									setCategory(next)
									setPage(0)
								}
							}}
						>
							<SelectTrigger
								aria-label={t("servers.addons.category", { defaultValue: "Pack type" })}
								className="min-h-11 pointer-fine:min-h-0"
							>
								<SelectValue>{categories[category]}</SelectValue>
							</SelectTrigger>
							<SelectContent align="start" fitOptions>
								{PACK_CATEGORIES.map((type) => {
									return (
										<SelectItem key={type} value={type}>
											{categories[type]}
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
						<Select<PackSort>
							value={sort}
							onValueChange={(next) => {
								if (next) {
									setSort(next)
									setPage(0)
								}
							}}
						>
							<SelectTrigger
								aria-label={t("servers.addons.sort", { defaultValue: "Sort" })}
								className="min-h-11 pointer-fine:min-h-0"
							>
								<SelectValue>{sorts[sort]}</SelectValue>
							</SelectTrigger>
							<SelectContent align="start" fitOptions>
								{PACK_SORTS.map((option) => {
									return (
										<SelectItem key={option} value={option}>
											{sorts[option]}
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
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
										iconUrl={item.iconUrl}
										description={item.description}
										disabled={results.isPlaceholderData}
										onOpen={() => {
											setProject(item)
										}}
									/>
								)
							})}
						</ul>
					)}
					<AddonPagination
						page={page}
						hasNext={!results.isPlaceholderData && hasNext}
						changePage={setPage}
					/>
				</div>
			</div>
			{project && (
				<BedrockPackDetails
					key={project.id}
					serverId={serverId}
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

export default BedrockPackCatalog
