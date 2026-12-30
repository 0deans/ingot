import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { invoke } from "@tauri-apps/api/core"
import {
	CheckSquare,
	FolderOpen,
	MoreVertical,
	Plus,
	RefreshCw,
	Sparkles,
	Upload,
	X,
} from "lucide-react"
import { useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { ContentCategory } from "@/bindings"
import {
	instanceContentQueryOptions,
	useIdentifyInstanceContent,
	useImportLocalContentFile,
	useOpenContentFolder,
} from "@/features/instance-detail/api/instanceContentApi"
import type { StateFilter } from "@/features/instance-detail/components/content/contentModel"
import { useInstanceContentContext } from "@/features/instance-detail/components/content/InstanceContentContext"
import InstanceTabToolbar from "@/features/instance-detail/components/InstanceTabToolbar"
import { getDiscoveryLoaderFilter } from "@/features/modpacks/compatibility"
import { useInstances } from "@/features/play/api/instancesApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { prefetchQuery } from "@/shared/api/queryClient"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { isAndroidApp, pickAndroidFile } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import SearchInput from "@/shared/ui/search-input"
import { toast } from "@/shared/ui/sonner"

const ContentToolbar = () => {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const queryClient = useQueryClient()
	const { scope, list, filters, selection, updates } = useInstanceContentContext()
	const identifyMutation = useIdentifyInstanceContent()
	const importLocalMutation = useImportLocalContentFile()
	const openFolderMutation = useOpenContentFolder()
	const instances = useInstances()
	const isAndroid = isAndroidApp()

	const { instanceId, category, canHaveMods, setCategory } = scope
	const { isPlaceholderData } = list
	const hasItems = list.totalItemCount > 0
	const hasVisibleItems = list.filteredItems.length > 0
	const selectedCount = selection.selectedFiles.size
	const updateCount = updates.candidates.length

	const categoryOptions = useMemo<SegmentedOption<ContentCategory>[]>(() => {
		const options: SegmentedOption<ContentCategory>[] = [
			{
				value: "mod",
				label: t("instanceDetail.content.categories.mod"),
			},
			{
				value: "resourcePack",
				label: t("instanceDetail.content.categories.resourcePack"),
			},
			{
				value: "shaderPack",
				label: t("instanceDetail.content.categories.shaderPack"),
			},
			{
				value: "dataPack",
				label: t("instanceDetail.content.categories.dataPack"),
			},
		]
		if (canHaveMods) {
			return options
		}
		return options.filter((option) => {
			return option.value !== "mod"
		})
	}, [canHaveMods, t])

	const stateFilterOptions = useMemo<SegmentedOption<StateFilter>[]>(() => {
		return [
			{
				value: "all",
				label: t("instanceDetail.content.filters.all"),
			},
			{
				value: "enabled",
				label: t("instanceDetail.content.filters.enabled"),
			},
			{
				value: "disabled",
				label: t("instanceDetail.content.filters.disabled"),
			},
		]
	}, [t])

	const handleCategoryHover = useCallback(
		(hoverCategory: ContentCategory) => {
			prefetchQuery(queryClient, instanceContentQueryOptions(instanceId, hoverCategory))
		},
		[instanceId, queryClient],
	)

	const handleAddContent = useCallback(() => {
		if (category === "dataPack") {
			void navigate({ to: "/modpacks" })
			return
		}

		let contentCategory: "mod" | "resourcepack" | "shader" = "mod"
		if (category === "resourcePack") {
			contentCategory = "resourcepack"
		} else if (category === "shaderPack") {
			contentCategory = "shader"
		}

		const target = instances.data?.find((instance) => {
			return instance.id === instanceId
		})
		const loader =
			contentCategory === "mod" && target ? getDiscoveryLoaderFilter(target.loader) : undefined

		void navigate({
			to: "/modpacks",
			search: {
				category: contentCategory,
				instance: instanceId,
				version: target?.gameVersion,
				loader,
			},
		})
	}, [category, instanceId, instances.data, navigate])

	const handleIdentifyMetadata = useCallback(() => {
		if (isPlaceholderData) {
			return
		}
		identifyMutation.mutate(
			{ instanceId, category },
			{
				onError: (err) => {
					toast.error(t("instanceDetail.content.identifyError"), {
						description: getApiErrorMessage(err, t("instanceDetail.content.identifyError")),
					})
				},
			},
		)
	}, [category, identifyMutation, instanceId, isPlaceholderData, t])

	const handleOpenFolder = useCallback(() => {
		openFolderMutation.mutate(
			{
				instanceId,
				category,
				world: null,
			},
			{
				onError: (err) => {
					toast.error(t("instanceDetail.content.openFolderError"), {
						description: getApiErrorMessage(err, t("instanceDetail.content.openFolderError")),
					})
				},
			},
		)
	}, [category, instanceId, openFolderMutation, t])

	const handleImportLocalFile = useCallback(async () => {
		if (category === "dataPack") {
			return
		}
		const isMod = category === "mod"
		const extensions = isMod ? ["jar"] : ["zip"]
		const mimeTypes = isMod
			? ["application/java-archive", "application/x-java-archive", "application/octet-stream"]
			: ["application/zip", "application/x-zip-compressed", "application/octet-stream"]
		try {
			let selectedPath: string | null = null
			if (isAndroid) {
				const picked = await pickAndroidFile({ mimeTypes, extensions })
				selectedPath = picked?.path ?? null
			} else {
				const picked = await invoke<unknown>("plugin:dialog|open", {
					options: {
						multiple: false,
						directory: false,
						filters: [
							{
								name: isMod
									? t("instanceDetail.content.filters.modJar")
									: t("instanceDetail.content.filters.packZip"),
								extensions,
							},
						],
					},
				})
				if (typeof picked === "string") {
					selectedPath = picked
				}
			}
			if (!selectedPath) {
				return
			}
			importLocalMutation.mutate(
				{ instanceId, category, filePath: selectedPath },
				{
					onSuccess: (fileName) => {
						toast.success(
							t("instanceDetail.content.importLocalSuccess", {
								name: fileName,
							}),
						)
					},
					onError: (err) => {
						toast.error(t("instanceDetail.content.importLocalError"), {
							description: getApiErrorMessage(err, t("instanceDetail.content.importLocalError")),
						})
					},
				},
			)
		} catch (err) {
			toast.error(t("instanceDetail.content.importLocalError"), {
				description: getApiErrorMessage(err, t("instanceDetail.content.importLocalError")),
			})
		}
	}, [category, importLocalMutation, instanceId, isAndroid, t])

	const isIdentifying = identifyMutation.isPending
	const isCheckingUpdates = updates.isChecking

	let updatesButtonLabel = t("instanceDetail.content.checkUpdates")
	if (isCheckingUpdates) {
		updatesButtonLabel = t("instanceDetail.content.checkingUpdates")
	} else if (updateCount > 0) {
		updatesButtonLabel = t("instanceDetail.content.updatesCountBtn", {
			count: updateCount,
		})
	}

	const identifyLabel = isIdentifying
		? t("instanceDetail.content.identifying")
		: t("instanceDetail.content.identifyMetadata")

	const addContentLabel = t("instanceDetail.content.addContent")

	return (
		<InstanceTabToolbar>
			<div className="flex flex-col gap-2.5 @2xl:flex-row @2xl:flex-wrap @2xl:items-center @2xl:justify-between">
				<SegmentedControl
					layoutId="instance-content-category"
					options={categoryOptions}
					value={category}
					onChange={setCategory}
					onOptionHover={handleCategoryHover}
					className="w-full @2xl:w-fit [&_button]:px-1.5 [&_button]:text-[11px] @sm:[&_button]:px-2.5 @sm:[&_button]:text-xs"
				/>

				<div className="grid w-full max-w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 @sm:flex @sm:flex-wrap @2xl:ml-auto @2xl:w-auto @2xl:justify-end">
					<Button
						type="button"
						size="sm"
						title={addContentLabel}
						onClick={handleAddContent}
						className="h-8 w-full min-w-0 rounded-xl px-2.5 text-xs @sm:w-auto @sm:flex-1 @2xl:flex-none"
					>
						<Plus className="size-3.5 shrink-0" />
						<span className="truncate">{addContentLabel}</span>
					</Button>

					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-label={updatesButtonLabel}
						title={updatesButtonLabel}
						disabled={isCheckingUpdates || isPlaceholderData || !hasItems}
						onClick={updates.openOrCheck}
						className={cn(
							"h-8 shrink-0 rounded-xl px-2.5 text-xs @sm:w-auto @sm:flex-1 @2xl:flex-none",
							updateCount === 0 && "size-8 p-0 @sm:h-8 @sm:w-auto @sm:px-2.5",
							updateCount > 0 && "border-primary/35 bg-primary/10 text-primary hover:bg-primary/15",
						)}
					>
						<RefreshCw className={cn("size-3.5 shrink-0", isCheckingUpdates && "animate-spin")} />
						{updateCount > 0 ? (
							<span className="font-mono text-[11px] font-semibold tabular-nums @sm:hidden">
								{updateCount}
							</span>
						) : null}
						<span className="hidden truncate @sm:inline">{updatesButtonLabel}</span>
					</Button>

					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									type="button"
									variant="outline"
									size="icon"
									aria-label={t("instanceDetail.content.moreActionsAria")}
									className="size-8 shrink-0 rounded-xl"
								/>
							}
						>
							<MoreVertical className="size-3.5" />
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							sideOffset={6}
							className="w-max max-w-[min(22rem,var(--available-width))] min-w-52"
						>
							{category !== "dataPack" ? (
								<DropdownMenuItem
									disabled={importLocalMutation.isPending}
									onClick={() => {
										void handleImportLocalFile()
									}}
								>
									<Upload className="size-3.5" />
									<span>{t("instanceDetail.content.importLocalFile")}</span>
								</DropdownMenuItem>
							) : null}

							<DropdownMenuItem
								disabled={isIdentifying || isPlaceholderData}
								onClick={handleIdentifyMetadata}
							>
								<Sparkles className="size-3.5 text-primary" />
								<span>{identifyLabel}</span>
							</DropdownMenuItem>

							{!isAndroid ? (
								<DropdownMenuItem onClick={handleOpenFolder}>
									<FolderOpen className="size-3.5" />
									<span>{t("instanceDetail.content.openFolder")}</span>
								</DropdownMenuItem>
							) : null}

							{hasVisibleItems ? (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem onClick={selection.selectAllVisible}>
										<CheckSquare className="size-3.5" />
										<span>{t("instanceDetail.content.selectAllFiltered")}</span>
									</DropdownMenuItem>
									{selectedCount > 0 ? (
										<DropdownMenuItem onClick={selection.clearSelection}>
											<X className="size-3.5" />
											<span>{t("instanceDetail.content.clearSelection")}</span>
										</DropdownMenuItem>
									) : null}
								</>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>

			<div className="flex flex-col gap-2 border-t border-border pt-2.5 @2xl:flex-row @2xl:items-center">
				<SearchInput
					value={filters.searchQuery}
					onChange={filters.setSearchQuery}
					placeholder={t("instanceDetail.content.searchPlaceholder")}
					className="max-w-none flex-1"
				/>

				<SegmentedControl
					layoutId="instance-content-state"
					options={stateFilterOptions}
					value={filters.stateFilter}
					onChange={filters.setStateFilter}
					className="w-full max-w-full @2xl:w-fit [&>button]:min-w-fit [&>button]:flex-1 [&>button]:justify-center @2xl:[&>button]:flex-none"
				/>
			</div>
		</InstanceTabToolbar>
	)
}

export default ContentToolbar
