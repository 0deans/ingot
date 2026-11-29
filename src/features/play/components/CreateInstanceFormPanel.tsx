import { useForm } from "@tanstack/react-form"
import { Loader2 } from "lucide-react"
import { useCallback, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, ModLoaderType } from "@/bindings"
import {
	useCreateInstance,
	useInstances,
	useUpdateInstance,
} from "@/features/play/api/instancesApi"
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
	getColorTagDefinition,
	getLoaderEngine,
	getLoaderLabel,
} from "@/features/play/instanceModel"
import { useBreakpoint } from "@/features/shell/hooks/useBreakpoint"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { resolveFormError } from "@/shared/i18n/formI18n"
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
			return a.localeCompare(b)
		})
	}, [instances])

	const formSchema = useMemo(() => {
		return createInstanceFormSchema(existingInstanceNames)
	}, [existingInstanceNames])

	const form = useForm({
		defaultValues: DEFAULT_FORM_VALUES,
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
				const resolvedLoaderVersion =
					value.loader === "vanilla" ||
					value.loader === "horizon" ||
					trimmedLoaderVersion.length === 0
						? null
						: trimmedLoaderVersion

				const created = await createInstance.mutateAsync({
					name: trimmedName,
					gameVersion: trimmedVersion,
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
				setSubmitError(getApiErrorMessage(err, "Failed to create instance"))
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
					form.setFieldValue("name", `${getLoaderLabel(nextLoader)} ${currentVersion}`)
				}
			}
		},
		[form],
	)

	const handleGameVersionChange = useCallback(
		(versionId: string) => {
			form.setFieldValue("gameVersion", versionId)
			setSubmitError(null)
			if (!hasCustomNameRef.current) {
				const currentLoader = form.getFieldValue("loader")
				form.setFieldValue("name", `${getLoaderLabel(currentLoader)} ${versionId}`)
			}
		},
		[form],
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
			className="flex flex-col gap-5"
		>
			<div className="grid grid-cols-1 gap-6 @3xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
				<div className="flex flex-col gap-5">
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
										placeholder="Fabric 1.21.4"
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

				<div className="flex flex-col gap-4">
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
							const previewName =
								previewValues.name.trim() ||
								`${getLoaderLabel(previewValues.loader)} ${previewValues.gameVersion || "1.21"}`

							return (
								<>
									<div className="hidden flex-col gap-3 rounded-2xl border border-border bg-foreground/3 p-3.5 @3xl:flex">
										<span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
											{t("instances.create.previewTitle")}
										</span>
										<div className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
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
												<p className="truncate text-xs font-bold text-foreground">{previewName}</p>
												<p className="truncate font-mono text-[10.5px] text-muted-foreground">
													{getLoaderEngine(previewValues.loader)} ·{" "}
													{getLoaderLabel(previewValues.loader)} {previewValues.gameVersion || "—"}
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

					<AnimatedCollapse show={submitError !== null}>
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
									className="h-10 w-full cursor-pointer rounded-xl text-xs font-semibold"
								>
									{isBusy ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
									{t("instances.create.submit")}
								</Button>
							)
						}}
					</form.Subscribe>
				</div>
			</div>
		</form>
	)
}

export default CreateInstanceFormPanel
