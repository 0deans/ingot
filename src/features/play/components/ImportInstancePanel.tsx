import { Check, ChevronDown, FolderOpen, FolderSearch, Loader2 } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ImportableInstance, ImportReport } from "@/bindings"
import {
	useDetectCustomInstance,
	useDetectedLaunchers,
	useImportInstance,
	useLauncherInstances,
} from "@/features/instance-detail/api/instanceTransferApi"
import { useInstances } from "@/features/play/api/instancesApi"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import { createImportInstanceFormSchema } from "@/features/play/createInstanceSchemas"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { resolveFormError } from "@/shared/i18n/formI18n"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { toast } from "@/shared/ui/sonner"
import { Switch } from "@/shared/ui/switch"

export interface ImportInstancePanelProps {
	onImported: (report: ImportReport) => void
}

interface ImportCopyOptions {
	copyMods: boolean
	copyConfigs: boolean
	copySaves: boolean
	copyResourcePacks: boolean
	copyOptions: boolean
	copyServers: boolean
	copyScreenshots: boolean
	copyExtraData: boolean
}

interface CopyOptionDef {
	key: keyof ImportCopyOptions
	labelKey:
		| "instances.import.copyMods"
		| "instances.import.copyConfigs"
		| "instances.import.copySaves"
		| "instances.import.copyResourcePacks"
		| "instances.import.copyOptions"
		| "instances.import.copyServers"
		| "instances.import.copyScreenshots"
		| "instances.import.copyExtraData"
}

const CUSTOM_LAUNCHER_ID = "__custom__"

const DEFAULT_COPY_OPTIONS: ImportCopyOptions = {
	copyMods: true,
	copyConfigs: true,
	copySaves: true,
	copyResourcePacks: true,
	copyOptions: false,
	copyServers: false,
	copyScreenshots: false,
	copyExtraData: false,
}

const PRIMARY_COPY_OPTIONS: readonly CopyOptionDef[] = [
	{ key: "copyMods", labelKey: "instances.import.copyMods" },
	{ key: "copyConfigs", labelKey: "instances.import.copyConfigs" },
	{ key: "copySaves", labelKey: "instances.import.copySaves" },
	{ key: "copyResourcePacks", labelKey: "instances.import.copyResourcePacks" },
]

const ADDITIONAL_COPY_OPTIONS: readonly CopyOptionDef[] = [
	{ key: "copyOptions", labelKey: "instances.import.copyOptions" },
	{ key: "copyServers", labelKey: "instances.import.copyServers" },
	{ key: "copyScreenshots", labelKey: "instances.import.copyScreenshots" },
	{ key: "copyExtraData", labelKey: "instances.import.copyExtraData" },
]

interface CopyOptionsGridProps {
	options: readonly CopyOptionDef[]
	values: ImportCopyOptions
	onToggle: (key: keyof ImportCopyOptions, checked: boolean) => void
}

const CopyOptionsGrid = ({ options, values, onToggle }: CopyOptionsGridProps) => {
	const { t } = useTranslation()

	return (
		<div className="grid grid-cols-1 gap-2.5 text-xs @sm:grid-cols-2">
			{options.map((option) => {
				const label = t(option.labelKey)
				return (
					<label
						key={option.key}
						className="flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/50 px-3 py-2"
					>
						<span title={label} className="min-w-0 truncate">
							{label}
						</span>
						<Switch
							checked={values[option.key]}
							onCheckedChange={(checked) => {
								onToggle(option.key, checked)
							}}
						/>
					</label>
				)
			})}
		</div>
	)
}

const ImportInstancePanel = ({ onImported }: ImportInstancePanelProps) => {
	const { t } = useTranslation()
	const { data: instances = [] } = useInstances()
	const { data: launchers = [], isLoading: isLoadingLaunchers } = useDetectedLaunchers()
	const detectCustom = useDetectCustomInstance()
	const importInstance = useImportInstance()

	const [selectedLauncherId, setSelectedLauncherId] = useState("")
	const [customFolderPath, setCustomFolderPath] = useState("")
	const [customDetectedInstance, setCustomDetectedInstance] = useState<ImportableInstance | null>(
		null,
	)
	const [selectedInstance, setSelectedInstance] = useState<ImportableInstance | null>(null)
	const [targetName, setTargetName] = useState("")
	const [nameTouched, setNameTouched] = useState(false)
	const [copyOptions, setCopyOptions] = useState<ImportCopyOptions>(DEFAULT_COPY_OPTIONS)
	const [showMoreOptions, setShowMoreOptions] = useState(false)
	const [errorMessage, setErrorMessage] = useState<string | null>(null)

	const { data: launcherInstances = [], isLoading: isLoadingInstances } = useLauncherInstances(
		selectedLauncherId === CUSTOM_LAUNCHER_ID ? "" : selectedLauncherId,
		null,
	)

	const existingInstanceNames = useMemo(() => {
		const names = instances.map((item) => {
			return item.name.trim().toLowerCase()
		})
		return new Set(names)
	}, [instances])

	const formSchema = useMemo(() => {
		return createImportInstanceFormSchema(existingInstanceNames)
	}, [existingInstanceNames])

	const availableInstances = useMemo(() => {
		if (selectedLauncherId === CUSTOM_LAUNCHER_ID) {
			return customDetectedInstance ? [customDetectedInstance] : []
		}
		return launcherInstances
	}, [customDetectedInstance, launcherInstances, selectedLauncherId])

	const validationResult = useMemo(() => {
		return formSchema.safeParse({
			sourcePath: selectedInstance?.sourcePath ?? "",
			name: targetName,
		})
	}, [formSchema, selectedInstance, targetName])

	const nameError = useMemo(() => {
		if (!nameTouched || validationResult.success) {
			return null
		}
		const nameIssues = validationResult.error.issues.filter((issue) => {
			return issue.path[0] === "name"
		})
		if (nameIssues.length === 0) {
			return null
		}
		return resolveFormError(t, nameIssues)
	}, [nameTouched, t, validationResult])

	const handleSelectLauncher = useCallback((launcherId: string) => {
		setSelectedLauncherId(launcherId)
		setSelectedInstance(null)
		setTargetName("")
		setNameTouched(false)
		setErrorMessage(null)
	}, [])

	const handleSelectInstance = useCallback((instance: ImportableInstance) => {
		setSelectedInstance(instance)
		setTargetName(instance.name)
		setNameTouched(true)
		setErrorMessage(null)
	}, [])

	const handleToggleCopyOption = useCallback((key: keyof ImportCopyOptions, checked: boolean) => {
		setCopyOptions((prev) => {
			return { ...prev, [key]: checked }
		})
	}, [])

	const handleDetectCustomFolder = useCallback(
		async (folderPath: string) => {
			const trimmed = folderPath.trim()
			if (trimmed.length === 0) {
				return
			}
			setErrorMessage(null)
			try {
				const detected = await detectCustom.mutateAsync(trimmed)
				setSelectedLauncherId(CUSTOM_LAUNCHER_ID)
				setCustomDetectedInstance(detected)
				setSelectedInstance(detected)
				setTargetName(detected.name)
				setNameTouched(true)
			} catch (err: unknown) {
				setErrorMessage(getApiErrorMessage(err, t("play.import.submitError")))
			}
		},
		[detectCustom, t],
	)

	const handleBrowseCustomFolder = useCallback(() => {
		toast.info(t("instances.import.pastePathHint"))
	}, [t])

	const handleImport = useCallback(async () => {
		setNameTouched(true)
		if (!selectedInstance || !validationResult.success) {
			return
		}
		setErrorMessage(null)
		try {
			const imported = await importInstance.mutateAsync({
				sourcePath: selectedInstance.sourcePath,
				launcherId: selectedInstance.launcherId,
				name: validationResult.data.name,
				gameVersion: selectedInstance.gameVersion,
				loader: selectedInstance.loader,
				loaderVersion: selectedInstance.loaderVersion,
				...copyOptions,
			})
			onImported(imported)
		} catch (err: unknown) {
			setErrorMessage(getApiErrorMessage(err, t("play.import.submitError")))
		}
	}, [copyOptions, importInstance, onImported, selectedInstance, t, validationResult])

	return (
		<div className="flex flex-col">
			<div className="flex flex-col gap-2">
				<span className="text-xs font-medium text-foreground">
					{t("instances.import.launchersLabel")}
				</span>
				{isLoadingLaunchers ? (
					<div className="flex items-center gap-2 rounded-xl border border-border bg-background/40 px-3 py-4 text-xs text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						<span>{t("common.loading")}</span>
					</div>
				) : (
					<div
						className={cn(
							"grid grid-cols-1 gap-2 @sm:grid-cols-2",
							launchers.length > 2 && "@2xl:grid-cols-3",
						)}
					>
						{launchers.map((launcher) => {
							const isSelected = selectedLauncherId === launcher.id
							const subtitle = launcher.available
								? t("instances.import.launcherCount", {
										count: launcher.instancesCount,
									})
								: t("instances.import.notDetected")
							return (
								<button
									key={launcher.id}
									type="button"
									disabled={!launcher.available}
									onClick={() => {
										handleSelectLauncher(launcher.id)
									}}
									className={cn(
										"flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
										isSelected
											? "border-primary bg-primary/10 text-foreground"
											: "border-border bg-background/40 text-foreground/85 hover:bg-muted/40",
									)}
								>
									<div className="min-w-0 flex-1">
										<p title={launcher.name} className="truncate text-sm font-medium">
											{launcher.name}
										</p>
										<p title={subtitle} className="truncate text-xs text-muted-foreground">
											{subtitle}
										</p>
									</div>
									{isSelected ? <Check className="size-4 shrink-0 text-primary" /> : null}
								</button>
							)
						})}
					</div>
				)}
			</div>

			<div className="mt-5 flex flex-col gap-1.5">
				<label htmlFor="import-custom-path" className="text-xs font-medium text-foreground">
					{t("instances.import.customPathLabel")}
				</label>
				<div className="flex flex-col gap-2 @md:flex-row">
					<Input
						id="import-custom-path"
						value={customFolderPath}
						onChange={(e) => {
							setCustomFolderPath(e.target.value)
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault()
								void handleDetectCustomFolder(customFolderPath)
							}
						}}
						placeholder={t("instances.import.customPathPlaceholder")}
						className="min-w-0 flex-1"
					/>
					<div className="flex max-w-full flex-wrap items-center gap-2">
						<Button
							type="button"
							variant="outline"
							onClick={handleBrowseCustomFolder}
							className="h-9 flex-1 rounded-xl text-xs @md:flex-initial"
						>
							<FolderOpen className="size-3.5" />
							<span>{t("common.browse")}</span>
						</Button>
						<Button
							type="button"
							variant="secondary"
							disabled={customFolderPath.trim().length === 0 || detectCustom.isPending}
							aria-label={t("instances.import.scanFolderAria")}
							onClick={() => {
								void handleDetectCustomFolder(customFolderPath)
							}}
							className="h-9 flex-1 rounded-xl text-xs @md:flex-initial"
						>
							{detectCustom.isPending ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<FolderSearch className="size-3.5" />
							)}
							<span>{t("instances.import.scanButton")}</span>
						</Button>
					</div>
				</div>
			</div>

			<AnimatedCollapse show={selectedLauncherId.length > 0} innerClassName="pt-5">
				<div className="flex flex-col gap-2">
					<span className="text-xs font-medium text-foreground">
						{t("instances.import.selectInstanceLabel")}
					</span>
					{isLoadingInstances ? (
						<div className="flex items-center gap-2 rounded-xl border border-border bg-background/40 px-3 py-4 text-xs text-muted-foreground">
							<Loader2 className="size-4 animate-spin" />
							<span>{t("common.loading")}</span>
						</div>
					) : availableInstances.length === 0 ? (
						<p className="rounded-xl border border-border bg-background/40 px-3 py-4 text-center text-xs text-muted-foreground">
							{t("instances.import.noInstancesFound")}
						</p>
					) : (
						<div className="custom-scrollbar flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-xl border border-border bg-background/40 p-1.5">
							{availableInstances.map((instance) => {
								const isSelected = selectedInstance?.sourcePath === instance.sourcePath
								const summary = t("instances.import.instanceSummary", {
									version: instance.gameVersion,
									mods: instance.modsCount,
									saves: instance.savesCount,
								})
								return (
									<button
										key={instance.sourcePath}
										type="button"
										onClick={() => {
											handleSelectInstance(instance)
										}}
										className={cn(
											"flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
											isSelected
												? "bg-primary/15 text-foreground"
												: "text-foreground/85 hover:bg-muted/50",
										)}
									>
										<LoaderIcon loader={instance.loader} size={20} />
										<div className="min-w-0 flex-1">
											<p title={instance.name} className="truncate text-sm font-medium">
												{instance.name}
											</p>
											<p title={summary} className="truncate text-xs text-muted-foreground">
												{summary}
											</p>
										</div>
										{isSelected ? <Check className="size-4 shrink-0 text-primary" /> : null}
									</button>
								)
							})}
						</div>
					)}
				</div>
			</AnimatedCollapse>

			<AnimatedCollapse show={selectedInstance !== null} innerClassName="pt-5">
				<div className="flex flex-col gap-4 rounded-xl border border-border/70 bg-foreground/3 p-3.5">
					<div className="flex flex-col gap-1.5">
						<label htmlFor="import-target-name" className="text-xs font-medium text-foreground">
							{t("instances.import.targetNameLabel")}
						</label>
						<Input
							id="import-target-name"
							value={targetName}
							onBlur={() => {
								setNameTouched(true)
							}}
							onChange={(e) => {
								setNameTouched(true)
								setTargetName(e.target.value)
							}}
							maxLength={64}
						/>
						<AnimatedCollapse show={nameError !== null} innerClassName="pt-1">
							<p className="text-xs text-destructive">{nameError}</p>
						</AnimatedCollapse>
					</div>

					<CopyOptionsGrid
						options={PRIMARY_COPY_OPTIONS}
						values={copyOptions}
						onToggle={handleToggleCopyOption}
					/>

					<div className="border-t border-border/60 pt-2">
						<button
							type="button"
							onClick={() => {
								setShowMoreOptions((prev) => {
									return !prev
								})
							}}
							className="flex w-full cursor-pointer items-center justify-between gap-2 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
						>
							<span className="min-w-0">{t("instances.import.moreOptions")}</span>
							<ChevronDown
								className={cn(
									"size-4 shrink-0 transition-transform duration-200",
									showMoreOptions && "rotate-180",
								)}
							/>
						</button>

						<AnimatedCollapse show={showMoreOptions} innerClassName="pt-2.5">
							<CopyOptionsGrid
								options={ADDITIONAL_COPY_OPTIONS}
								values={copyOptions}
								onToggle={handleToggleCopyOption}
							/>
						</AnimatedCollapse>
					</div>
				</div>
			</AnimatedCollapse>

			<AnimatedCollapse show={errorMessage !== null} innerClassName="pt-4">
				<div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
					{errorMessage}
				</div>
			</AnimatedCollapse>

			<Button
				type="button"
				disabled={!validationResult.success || importInstance.isPending}
				onClick={() => {
					void handleImport()
				}}
				className="mt-5 h-10 w-full cursor-pointer rounded-xl text-xs font-semibold"
			>
				{importInstance.isPending ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
				{t("instances.import.submit")}
			</Button>
		</div>
	)
}

export default ImportInstancePanel
