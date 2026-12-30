import { useForm } from "@tanstack/react-form"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useCallback, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, ModLoaderType } from "@/bindings"
import {
	useCreateInstance,
	useInstances,
	useUpdateInstance,
} from "@/features/play/api/instancesApi"
import { horizonReleasesQueryOptions, useHorizonReleases } from "@/features/play/api/versionsApi"
import CreateInstanceCustomizationSection, {
	type InstanceCustomizationValue,
} from "@/features/play/components/create/CreateInstanceCustomizationSection"
import CreateInstanceVersionSection from "@/features/play/components/create/CreateInstanceVersionSection"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import {
	type CreateInstanceFormValues,
	createInstanceFormSchema,
} from "@/features/play/createInstanceSchemas"
import {
	formatDefaultInstanceName,
	formatHorizonReleaseLabel,
	getColorTagDefinition,
	getLoaderEngine,
} from "@/features/play/instanceModel"
import { useBreakpoint } from "@/features/shell/hooks/useBreakpoint"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatEngineLabel, formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { compareLocaleStrings } from "@/shared/i18n/formatters"
import { resolveFormError } from "@/shared/i18n/formI18n"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"

export interface CreateInstanceFormPanelProps {
	onCreated: (instance: InstanceConfig) => void
}

const DEFAULT_FORM_VALUES: CreateInstanceFormValues = {
	name: "",
	loader: "vanilla",
	gameVersion: "",
	loaderVersion: "",
	group: "",
	colorTag: null,
	iconSpec: null,
}

const CreateInstanceFormPanel = ({ onCreated }: CreateInstanceFormPanelProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const queryClient = useQueryClient()
	const isAndroid = isAndroidApp()
	const { data: horizonReleases = [] } = useHorizonReleases()
	const breakpoint = useBreakpoint()
	const { data: instances = [] } = useInstances()
	const createInstance = useCreateInstance()
	const updateInstance = useUpdateInstance()

	const hasCustomNameRef = useRef(false)

	const [submitError, setSubmitError] = useState<string | null>(null)

	const isMobile = breakpoint === "mobile"

	const existingInstanceNames = useMemo(() => {
		const names = instances.map((item) => {
			return item.name.trim().toLowerCase()
		})
		return new Set(names)
	}, [instances])

	const existingGroups = useMemo(() => {
		const groups = new Set<string>()
		for (const item of instances) {
			const trimmed = item.group?.trim() ?? ""
			if (trimmed.length > 0) {
				groups.add(trimmed)
			}
		}
		return Array.from(groups).sort((a, b) => {
			return compareLocaleStrings(a, b, locale)
		})
	}, [instances, locale])

	const formSchema = useMemo(() => {
		return createInstanceFormSchema(existingInstanceNames)
	}, [existingInstanceNames])

	const form = useForm({
		defaultValues: {
			...DEFAULT_FORM_VALUES,
			loader: isAndroid ? "horizon" : DEFAULT_FORM_VALUES.loader,
		},
		validators: {
			onChange: formSchema,
			onSubmit: formSchema,
		},
		onSubmit: async ({ value }) => {
			setSubmitError(null)
			try {
				const trimmedName = value.name.trim()
				const trimmedVersion = value.gameVersion.trim()
				const trimmedLoaderVersion = value.loaderVersion.trim()
				let resolvedLoaderVersion = trimmedLoaderVersion || null
				let gameVersion = trimmedVersion
				if (value.loader === "vanilla") resolvedLoaderVersion = null
				if (value.loader === "horizon") {
					const releases = await queryClient.ensureQueryData(horizonReleasesQueryOptions())
					const selected = releases.find((release) => {
						return release.tag === trimmedVersion
					})
					if (!selected) throw new Error(t("instances.create.noVersions"))
					gameVersion = selected.targetGameVersion
					resolvedLoaderVersion = selected.tag
				}

				const created = await createInstance.mutateAsync({
					name: trimmedName,
					gameVersion,
					loader: value.loader,
					loaderVersion: resolvedLoaderVersion,
				})

				const trimmedGroup = value.group.trim()
				const hasCustomization =
					trimmedGroup.length > 0 || value.colorTag !== null || value.iconSpec !== null

				let finalInstance = created
				if (hasCustomization) {
					const updatedInstance = {
						...created,
						group: trimmedGroup.length > 0 ? trimmedGroup : created.group,
						colorTag: value.colorTag ?? created.colorTag,
						icon: value.iconSpec ?? created.icon,
					}
					await updateInstance.mutateAsync(updatedInstance)
					finalInstance = updatedInstance
				}

				onCreated(finalInstance)
			} catch (err: unknown) {
				setSubmitError(getApiErrorMessage(err, t("play.create.submitError")))
			}
		},
	})

	const handleLoaderChange = useCallback(
		(nextLoader: ModLoaderType) => {
			form.setFieldValue("loader", nextLoader)
			setSubmitError(null)
			if (!hasCustomNameRef.current) {
				const currentVersion = form.getFieldValue("gameVersion")
				if (currentVersion.length > 0) {
					const release = horizonReleases.find((item) => {
						return item.tag === currentVersion
					})
					const displayVersion =
						nextLoader === "horizon" && release
							? formatHorizonReleaseLabel(release)
							: currentVersion
					form.setFieldValue("name", formatDefaultInstanceName(nextLoader, displayVersion))
				}
			}
		},
		[form, horizonReleases],
	)

	const handleGameVersionChange = useCallback(
		(versionId: string) => {
			form.setFieldValue("gameVersion", versionId)
			setSubmitError(null)
			if (!hasCustomNameRef.current) {
				const currentLoader = form.getFieldValue("loader")
				const release = horizonReleases.find((item) => {
					return item.tag === versionId
				})
				const displayVersion =
					currentLoader === "horizon" && release ? formatHorizonReleaseLabel(release) : versionId
				form.setFieldValue("name", formatDefaultInstanceName(currentLoader, displayVersion))
			}
		},
		[form, horizonReleases],
	)

	const handleLoaderVersionChange = useCallback(
		(version: string) => {
			form.setFieldValue("loaderVersion", version)
		},
		[form],
	)

	const handleCustomizationChange = useCallback(
		(patch: Partial<InstanceCustomizationValue>) => {
			if (patch.group !== undefined) {
				form.setFieldValue("group", patch.group)
			}
			if (patch.colorTag !== undefined) {
				form.setFieldValue("colorTag", patch.colorTag)
			}
			if (patch.iconSpec !== undefined) {
				form.setFieldValue("iconSpec", patch.iconSpec)
			}
		},
		[form],
	)

	const isBusy = createInstance.isPending || updateInstance.isPending

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault()
				e.stopPropagation()
				void form.handleSubmit()
			}}
			className="flex flex-col gap-4"
		>
			<div className="grid grid-cols-1 gap-4 @3xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
				<div className="flex flex-col gap-3">
					<form.Field name="name">
						{(field) => {
							const fieldError =
								field.state.meta.isTouched && field.state.meta.errors.length > 0
									? resolveFormError(t, field.state.meta.errors)
									: null
							return (
								<div className="flex flex-col gap-1.5">
									<label
										htmlFor="create-instance-name"
										className="text-xs font-medium text-foreground"
									>
										{t("instances.create.nameLabel")}
									</label>
									<Input
										id="create-instance-name"
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(e) => {
											hasCustomNameRef.current = e.target.value.trim().length > 0
											field.handleChange(e.target.value)
											setSubmitError(null)
										}}
										placeholder={t("play.create.exampleInstancePlaceholder")}
										maxLength={64}
										autoFocus={!isMobile}
									/>
									<AnimatedCollapse show={fieldError !== null} innerClassName="pt-1">
										<p className="text-xs text-destructive">{fieldError}</p>
									</AnimatedCollapse>
								</div>
							)
						}}
					</form.Field>

					<form.Subscribe
						selector={(state) => {
							return {
								loader: state.values.loader,
								gameVersion: state.values.gameVersion,
								loaderVersion: state.values.loaderVersion,
							}
						}}
					>
						{(versionValues) => {
							return (
								<form.Field name="gameVersion">
									{(field) => {
										const fieldError =
											field.state.meta.isTouched && field.state.meta.errors.length > 0
												? resolveFormError(t, field.state.meta.errors)
												: null
										return (
											<CreateInstanceVersionSection
												loader={versionValues.loader}
												gameVersion={versionValues.gameVersion}
												loaderVersion={versionValues.loaderVersion}
												gameVersionError={fieldError}
												onLoaderChange={handleLoaderChange}
												onGameVersionChange={handleGameVersionChange}
												onLoaderVersionChange={handleLoaderVersionChange}
											/>
										)
									}}
								</form.Field>
							)
						}}
					</form.Subscribe>
				</div>

				<div className="flex flex-col gap-3">
					<form.Subscribe
						selector={(state) => {
							return {
								name: state.values.name,
								loader: state.values.loader,
								gameVersion: state.values.gameVersion,
								group: state.values.group,
								colorTag: state.values.colorTag,
								iconSpec: state.values.iconSpec,
							}
						}}
					>
						{(previewValues) => {
							const resolvedTag = getColorTagDefinition(previewValues.colorTag)
							const horizonRelease = horizonReleases.find((release) => {
								return release.tag === previewValues.gameVersion
							})
							const previewVersion =
								previewValues.loader === "horizon"
									? (horizonRelease?.name ?? previewValues.gameVersion)
									: previewValues.gameVersion
							const previewName =
								previewValues.name.trim() ||
								`${formatLoaderLabel(previewValues.loader, t)} ${previewVersion || "1.21"}`
							const previewSubtitle = t("common.metaPair", {
								first: formatEngineLabel(getLoaderEngine(previewValues.loader), t),
								second: `${formatLoaderLabel(previewValues.loader, t)} ${previewVersion || "—"}`,
							})

							return (
								<>
									<div className="hidden flex-col gap-2 rounded-2xl border border-border bg-foreground/3 p-3 @3xl:flex">
										<span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
											{t("instances.create.previewTitle")}
										</span>
										<div className="flex items-center gap-3 rounded-xl border border-border bg-card p-2.5">
											<div className="relative flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5">
												<InstanceIcon
													icon={previewValues.iconSpec}
													loader={previewValues.loader}
													size={22}
												/>
												<span
													className={cn(
														"absolute -top-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card",
														resolvedTag.dotClass,
													)}
													style={
														resolvedTag.isCustom ? { backgroundColor: resolvedTag.hex } : undefined
													}
												/>
											</div>
											<div className="min-w-0 flex-1">
												<p
													title={previewName}
													className="truncate text-xs font-bold text-foreground"
												>
													{previewName}
												</p>
												<p
													title={previewSubtitle}
													className="truncate font-mono text-[10.5px] text-muted-foreground"
												>
													{previewSubtitle}
												</p>
											</div>
										</div>
									</div>

									<CreateInstanceCustomizationSection
										loader={previewValues.loader}
										value={{
											group: previewValues.group,
											colorTag: previewValues.colorTag,
											iconSpec: previewValues.iconSpec,
										}}
										existingGroups={existingGroups}
										onChange={handleCustomizationChange}
									/>
								</>
							)
						}}
					</form.Subscribe>
				</div>
			</div>

			<div className="flex flex-col gap-3 border-t border-border pt-3 @3xl:flex-row @3xl:items-center @3xl:justify-end">
				<AnimatedCollapse show={submitError !== null} className="min-w-0 @3xl:flex-1">
					<div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
						{submitError}
					</div>
				</AnimatedCollapse>

				<form.Subscribe
					selector={(state) => {
						return state.canSubmit
					}}
				>
					{(canSubmit) => {
						return (
							<Button
								type="submit"
								disabled={!canSubmit || isBusy}
								className="h-9 w-full shrink-0 cursor-pointer rounded-xl text-xs font-semibold @3xl:w-auto @3xl:min-w-44"
							>
								{isBusy ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
								{t("instances.create.submit")}
							</Button>
						)
					}}
				</form.Subscribe>
			</div>
		</form>
	)
}

export default CreateInstanceFormPanel
