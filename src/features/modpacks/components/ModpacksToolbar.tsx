import { getRouteApi } from "@tanstack/react-router"
import { invoke } from "@tauri-apps/api/core"
import { Loader2, Upload } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useInstallLocalModpackInstance } from "@/features/modpacks/api/contentApi"
import SourceIcon from "@/features/modpacks/components/SourceIcon"
import {
	contentCategorySchema,
	contentLoaderSchema,
	contentSortSchema,
	getContentSourceFilters,
	modpacksSearchSchema,
	type ModpacksRouteSearch,
} from "@/features/modpacks/search"
import { useInstances } from "@/features/play/api/instancesApi"
import { useGameVersions } from "@/features/play/api/versionsApi"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { isAndroidApp, pickAndroidFile } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import SearchableSelect from "@/shared/ui/searchable-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { toast } from "@/shared/ui/sonner"

type Category = NonNullable<ModpacksRouteSearch["category"]>
const ALL = "__all__"
type LoaderFilter = NonNullable<ModpacksRouteSearch["loader"]> | typeof ALL

const modpacksRoute = getRouteApi("/modpacks/")

const ModpacksToolbar = () => {
	const { t } = useTranslation()
	const navigate = modpacksRoute.useNavigate()
	const search = modpacksRoute.useSearch()
	const category = search.category ?? "modpack"
	const versions = useGameVersions()
	const instances = useInstances(category !== "modpack")
	const installLocalPackMutation = useInstallLocalModpackInstance()
	const isAndroid = isAndroidApp()

	const [query, setQuery] = useState(search.q ?? "")
	const [previousQuery, setPreviousQuery] = useState(search.q)

	const sources = getContentSourceFilters(category)
	const allSources = !search.source || search.source === "all"
	const target = instances.data?.find((instance) => {
		return instance.id === search.instance
	})

	const categoryOptions = useMemo<SegmentedOption<Category>[]>(() => {
		return contentCategorySchema.options.map((value) => {
			return { value, label: t(`modpacks.categories.${value}`, { defaultValue: value }) }
		})
	}, [t])
	const versionOptions = useMemo(() => {
		const releases =
			versions.data?.filter((version) => {
				return version.type === "release"
			}) ?? []
		return [
			{ value: ALL, label: t("modpacks.allVersions", { defaultValue: "All versions" }) },
			...releases.map((version) => {
				return { value: version.id, label: version.id }
			}),
		]
	}, [t, versions.data])

	if (search.q !== previousQuery) {
		setPreviousQuery(search.q)
		setQuery(search.q ?? "")
	}

	useEffect(() => {
		const trimmed = query.trim()
		if (trimmed === (search.q ?? "")) {
			return
		}
		const timer = window.setTimeout(() => {
			void navigate({
				search: (previous) => {
					return { ...previous, q: trimmed || undefined, page: undefined }
				},
				replace: true,
			})
		}, 300)
		return () => {
			window.clearTimeout(timer)
		}
	}, [navigate, query, search.q])

	const updateSearch = (changes: Partial<ModpacksRouteSearch>) => {
		void navigate({
			search: (previous) => {
				return modpacksSearchSchema.parse({ ...previous, ...changes, page: undefined })
			},
		})
	}

	const handleImportLocalPack = async () => {
		try {
			let selectedPath: string | null = null
			let selectedName = ""
			if (isAndroid) {
				const picked = await pickAndroidFile({
					mimeTypes: [
						"application/zip",
						"application/x-zip-compressed",
						"application/octet-stream",
					],
					extensions: ["mrpack", "zip"],
				})
				if (picked) {
					selectedPath = picked.path
					selectedName = picked.name
				}
			} else {
				const picked = await invoke<unknown>("plugin:dialog|open", {
					options: {
						multiple: false,
						directory: false,
						filters: [{ name: "Modpack Archive", extensions: ["mrpack", "zip"] }],
					},
				})
				if (typeof picked === "string") {
					selectedPath = picked
					selectedName = picked.split(/[\\/]/).pop() ?? ""
				}
			}
			if (!selectedPath) {
				return
			}
			const baseName = selectedName.replace(/\.(mrpack|zip)$/i, "").trim()
			installLocalPackMutation.mutate(
				{ name: baseName, archivePath: selectedPath },
				{
					onSuccess: (created) => {
						toast.success(
							t("modpacks.importLocalSuccess", {
								defaultValue: "Imported modpack {{name}}",
								name: created.name,
							}),
						)
					},
					onError: (err) => {
						toast.error(
							t("modpacks.importLocalError", {
								defaultValue: "Could not import modpack archive",
							}),
							{ description: String(err) },
						)
					},
				},
			)
		} catch (err) {
			toast.error(
				t("modpacks.importLocalError", {
					defaultValue: "Could not import modpack archive",
				}),
				{ description: String(err) },
			)
		}
	}

	const selectedSource = search.source ?? "all"
	const selectedLoader = search.loader ?? ALL
	const selectedSort = search.sort ?? "downloads"

	return (
		<div className="@container flex min-w-0 flex-col gap-3">
			<header className="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h1 className="text-lg font-semibold tracking-tight text-foreground">
						{t("modpacks.title")}
					</h1>
					<p className="text-xs text-muted-foreground">{t("modpacks.subtitle")}</p>
				</div>
				{category === "modpack" ? (
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={installLocalPackMutation.isPending}
						onClick={() => {
							void handleImportLocalPack()
						}}
						className="h-8 rounded-xl text-xs"
					>
						{installLocalPackMutation.isPending ? (
							<Loader2 className="size-3.5 animate-spin" />
						) : (
							<Upload className="size-3.5" />
						)}
						<span>{t("modpacks.importLocal", { defaultValue: "Import pack" })}</span>
					</Button>
				) : null}
			</header>

			<AnimatedCollapse show={category !== "modpack" && Boolean(target)}>
				{target ? (
					<p className="text-xs text-muted-foreground">
						{t("modpacks.targetInstance", { defaultValue: "Target instance" })}: {target.name} ·{" "}
						{target.gameVersion} · {target.loader}
					</p>
				) : null}
			</AnimatedCollapse>

			<SegmentedControl
				value={category}
				options={categoryOptions}
				onChange={(value) => {
					updateSearch({ category: value })
				}}
				tone="emerald"
				className="max-w-full"
			/>

			<SearchInput
				value={query}
				onChange={setQuery}
				placeholder={t("modpacks.searchPlaceholder")}
			/>
			<div className="grid grid-cols-2 items-center gap-2 @4xl:grid-cols-4">
				<Select
					value={selectedSource}
					onValueChange={(value) => {
						if (value !== null) {
							updateSearch({ source: value })
						}
					}}
				>
					<SelectTrigger
						aria-label={t("modpacks.source", { defaultValue: "Source" })}
						className="w-full min-w-0 text-xs"
					>
						<SelectValue>
							<SourceIcon source={selectedSource} />
							{t(`modpacks.sources.${selectedSource}`, { defaultValue: selectedSource })}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{sources.map((source) => {
							return (
								<SelectItem key={source} value={source}>
									<span className="inline-flex min-w-0 items-center gap-2">
										<SourceIcon source={source} />
										<span className="truncate">
											{t(`modpacks.sources.${source}`, { defaultValue: source })}
										</span>
									</span>
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>

				<SearchableSelect
					ariaLabelledBy="modpacks-version-label"
					value={search.version ?? ALL}
					options={versionOptions}
					onValueChange={(value) => {
						updateSearch({ version: value === ALL ? undefined : value })
					}}
					placeholder={t("modpacks.version", { defaultValue: "Minecraft version" })}
					className="w-full min-w-0 text-xs"
				/>
				<span id="modpacks-version-label" className="sr-only">
					{t("modpacks.version", { defaultValue: "Minecraft version" })}
				</span>
				<Select<LoaderFilter>
					value={selectedLoader}
					onValueChange={(value) => {
						if (value !== null) {
							updateSearch({ loader: value === ALL ? undefined : value })
						}
					}}
				>
					<SelectTrigger
						aria-label={t("modpacks.loader", { defaultValue: "Loader" })}
						className="w-full min-w-0 text-xs"
					>
						<SelectValue>
							{selectedLoader !== ALL ? (
								<LoaderIcon loader={selectedLoader} size={16} alt="" aria-hidden="true" />
							) : null}
							{selectedLoader === ALL
								? t("modpacks.allLoaders", { defaultValue: "All loaders" })
								: selectedLoader}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>
							{t("modpacks.allLoaders", { defaultValue: "All loaders" })}
						</SelectItem>
						{contentLoaderSchema.options.map((loader) => {
							return (
								<SelectItem key={loader} value={loader}>
									<span className="inline-flex min-w-0 items-center gap-2">
										<LoaderIcon loader={loader} size={16} alt="" aria-hidden="true" />
										<span className="truncate">{loader}</span>
									</span>
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
				<Select
					value={selectedSort}
					onValueChange={(value) => {
						if (value !== null) {
							updateSearch({ sort: value })
						}
					}}
				>
					<SelectTrigger
						aria-label={t("modpacks.sort", { defaultValue: "Sort" })}
						className="w-full min-w-0 text-xs"
					>
						<SelectValue>
							{t(`modpacks.sorts.${selectedSort}`, { defaultValue: selectedSort })}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{contentSortSchema.options.map((sort) => {
							return (
								<SelectItem key={sort} value={sort}>
									{t(`modpacks.sorts.${sort}`, { defaultValue: sort })}
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
			</div>

			<AnimatedCollapse show={allSources}>
				<p className="text-xs text-muted-foreground">
					{t("modpacks.aggregateLimit", {
						defaultValue:
							"All sources combines Modrinth and CurseForge. Results are mixed using each provider's selected order, so ordering across providers is approximate.",
					})}
				</p>
			</AnimatedCollapse>
		</div>
	)
}

export default ModpacksToolbar
