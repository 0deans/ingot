import { useForm } from "@tanstack/react-form"
import { AlertTriangle, Cpu, Monitor, RefreshCw } from "lucide-react"
import { useEffect, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { useInstanceVersionTransactionStatus } from "@/features/instance-detail/api/instanceVersionChangeApi"
import AdvancedJavaSection from "@/features/instance-detail/components/settings/AdvancedJavaSection"
import IdentityCard from "@/features/instance-detail/components/settings/IdentityCard"
import ManagementCard from "@/features/instance-detail/components/settings/ManagementCard"
import SyncFooter from "@/features/instance-detail/components/settings/SyncFooter"
import UnsavedChangesBar from "@/features/instance-detail/components/settings/UnsavedChangesBar"
import VersionCard from "@/features/instance-detail/components/settings/VersionCard"
import {
	buildInstanceSettingsDefaults,
	buildUpdatedInstanceConfig,
	collectExistingGroups,
	countEnabledSyncCategories,
	type InstanceSettingsFormValues,
	instanceNameFieldSchema,
	instanceSettingsSchema,
} from "@/features/instance-detail/instanceSettingsSchemas"
import { useInstances, useUpdateInstance } from "@/features/play/api/instancesApi"
import { useInstanceById, useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import {
	useMemorySettings,
	useSyncSettings,
	useSystemMemory,
	useWindowSettings,
} from "@/features/settings/api/settingsApi"
import { GameDataSyncControls } from "@/features/settings/components/GameDataSyncCard"
import { JavaMemoryRangeControls } from "@/features/settings/components/JavaMemoryCard"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { WindowDisplayControls } from "@/features/settings/components/WindowDisplayCard"
import {
	clampMemoryRange,
	getPlatformMaxAllocatableMemoryMb,
} from "@/features/settings/lib/memoryAllocation"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { resolveFormError } from "@/shared/i18n/formI18n"
import { isAndroidApp } from "@/shared/lib/platform"
import { toast } from "@/shared/ui/sonner"

interface InstanceSettingsPageProps {
	instanceId: string
}

const InstanceSettingsPage = ({ instanceId }: InstanceSettingsPageProps) => {
	const { t } = useTranslation()
	const { data: instances = [] } = useInstances()
	const { instance } = useInstanceById(instanceId)
	const isAndroid = isAndroidApp()
	const isAndroidHorizon = isAndroid && instance?.loader === "horizon"
	const supportsJavaMemorySettings = !isAndroidHorizon
	const supportsWindowSettings = !isAndroid
	const isRunning = useIsInstanceRunning(instanceId)
	const systemMemoryQuery = useSystemMemory(supportsJavaMemorySettings)
	const globalMemoryQuery = useMemorySettings(supportsJavaMemorySettings)
	const globalWindowQuery = useWindowSettings(supportsWindowSettings)
	const globalSyncQuery = useSyncSettings()
	const versionTxQuery = useInstanceVersionTransactionStatus(instanceId)
	const updateInstanceMutation = useUpdateInstance()

	const lastSyncedDefaultValuesRef = useRef<InstanceSettingsFormValues | null>(null)

	const maxSystemRamMb = getPlatformMaxAllocatableMemoryMb(
		systemMemoryQuery.data?.totalMb ?? 0,
		isAndroid,
	)
	const memorySettingsReady = globalMemoryQuery.data !== undefined && maxSystemRamMb > 0
	const globalMinMb = globalMemoryQuery.data?.minRamMb ?? 2048
	const globalMaxMb = globalMemoryQuery.data?.maxRamMb ?? 4096
	const globalFullscreen = globalWindowQuery.data?.fullscreen ?? false
	const globalWidth = globalWindowQuery.data?.width ?? 1280
	const globalHeight = globalWindowQuery.data?.height ?? 720
	const globalSync = globalSyncQuery.data

	const existingGroups = useMemo(() => {
		return collectExistingGroups(instances)
	}, [instances])

	const defaultValues = useMemo<InstanceSettingsFormValues>(() => {
		const values = buildInstanceSettingsDefaults(instance, {
			minRamMb: globalMinMb,
			maxRamMb: globalMaxMb,
			fullscreen: globalFullscreen,
			width: globalWidth,
			height: globalHeight,
			sync: globalSync,
		})
		if (maxSystemRamMb === 0) {
			return values
		}

		const memoryRange = clampMemoryRange(
			{ minRamMb: values.memoryMinMb, maxRamMb: values.memoryMaxMb },
			maxSystemRamMb,
		)
		return {
			...values,
			memoryMinMb: memoryRange.minRamMb,
			memoryMaxMb: memoryRange.maxRamMb,
		}
	}, [
		globalFullscreen,
		globalHeight,
		globalMaxMb,
		globalMinMb,
		globalSync,
		globalWidth,
		instance,
		maxSystemRamMb,
	])

	const form = useForm({
		defaultValues,
		validators: {
			onChange: instanceSettingsSchema,
		},
		onSubmit: async ({ value }) => {
			if (!instance) {
				return
			}
			const updatedConfig = buildUpdatedInstanceConfig(instance, value)

			try {
				await updateInstanceMutation.mutateAsync(updatedConfig)
				form.reset({
					...value,
					name: updatedConfig.name,
				})
				toast.success(t("instanceSettings.savedToast"), {
					description: updatedConfig.name,
				})
			} catch (err) {
				toast.error(t("instanceSettings.saveErrorToast"), {
					description: String(err),
				})
			}
		},
	})

	useEffect(() => {
		if (lastSyncedDefaultValuesRef.current === null) {
			lastSyncedDefaultValuesRef.current = defaultValues
			return
		}
		if (lastSyncedDefaultValuesRef.current === defaultValues) {
			return
		}
		lastSyncedDefaultValuesRef.current = defaultValues
		if (!form.state.isDirty) {
			form.reset(defaultValues)
		}
	}, [defaultValues, form])

	if (!instance) {
		return null
	}

	const inheritedMemorySummary = t("instanceSettings.memory.inheritedSummary", {
		min: globalMinMb,
		max: globalMaxMb,
	})

	const inheritedWindowSummary = t("instanceSettings.window.inheritedSummary", {
		width: globalWidth,
		height: globalHeight,
		mode: globalFullscreen
			? t("settings.general.window.fullscreenTitle")
			: t("instanceSettings.window.windowedMode"),
	})

	const inheritedSyncSummary = t("instanceSettings.sync.inheritedSummary", {
		count: countEnabledSyncCategories(globalSync),
	})

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				event.stopPropagation()
				void form.handleSubmit()
			}}
			className="flex flex-col gap-4 pb-4"
		>
			<AnimatedCollapse show={isRunning}>
				<div className="flex items-center gap-2.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-300">
					<AlertTriangle className="size-4 shrink-0" />
					<span>{t("instanceSettings.runningReadOnly")}</span>
				</div>
			</AnimatedCollapse>

			<VersionCard instance={instance} versionTx={versionTxQuery.data} />

			<fieldset disabled={isRunning} className="flex flex-col gap-4 border-0 p-0">
				<form.Subscribe
					selector={(state) => {
						return {
							name: state.values.name,
							group: state.values.group,
							colorTag: state.values.colorTag,
							icon: state.values.icon,
							playtimeHours: state.values.playtimeHours,
							playtimeMinutes: state.values.playtimeMinutes,
						}
					}}
				>
					{(identityValues) => {
						return (
							<form.Field
								name="name"
								validators={{
									onChange: instanceNameFieldSchema,
								}}
							>
								{(nameField) => {
									const nameError =
										nameField.state.meta.errors.length > 0
											? resolveFormError(t, nameField.state.meta.errors)
											: null
									return (
										<IdentityCard
											loader={instance.loader}
											value={identityValues}
											nameError={nameError}
											existingGroups={existingGroups}
											disabled={isRunning}
											onNameBlur={nameField.handleBlur}
											onChange={(patch) => {
												if (patch.name !== undefined) {
													form.setFieldValue("name", patch.name)
												}
												if (patch.group !== undefined) {
													form.setFieldValue("group", patch.group)
												}
												if (patch.colorTag !== undefined) {
													form.setFieldValue("colorTag", patch.colorTag)
												}
												if (patch.icon !== undefined) {
													form.setFieldValue("icon", patch.icon)
												}
												if (patch.playtimeHours !== undefined) {
													form.setFieldValue("playtimeHours", patch.playtimeHours)
												}
												if (patch.playtimeMinutes !== undefined) {
													form.setFieldValue("playtimeMinutes", patch.playtimeMinutes)
												}
											}}
										/>
									)
								}}
							</form.Field>
						)
					}}
				</form.Subscribe>

				{supportsJavaMemorySettings ? (
					<form.Subscribe
						selector={(state) => {
							return {
								overrideMemory: state.values.overrideMemory,
								memoryMinMb: state.values.memoryMinMb,
								memoryMaxMb: state.values.memoryMaxMb,
								javaPath: state.values.javaPath,
								jvmArgsText: state.values.jvmArgsText,
								androidRenderer: state.values.androidRenderer,
							}
						}}
					>
						{(memValues) => {
							return (
								<SettingsSectionCard>
									<SettingsSectionCard.Header>
										<SettingsSectionCard.Heading
											icon={Cpu}
											title={t("instanceSettings.memory.title")}
											description={
												memValues.overrideMemory
													? t("instanceSettings.memory.description")
													: inheritedMemorySummary
											}
										/>
										<SettingsSectionCard.OverrideToggle
											label={t("instanceSettings.memory.overrideLabel")}
											checked={memValues.overrideMemory}
											disabled={isRunning}
											onCheckedChange={(enabled) => {
												form.setFieldValue("overrideMemory", enabled)
											}}
										/>
									</SettingsSectionCard.Header>
									<SettingsSectionCard.CollapsibleBody open={memValues.overrideMemory}>
										{memorySettingsReady ? (
											<JavaMemoryRangeControls
												rangeValue={{
													minRamMb: memValues.memoryMinMb,
													maxRamMb: memValues.memoryMaxMb,
												}}
												maxSystemRamMb={maxSystemRamMb}
												customJvmArgsText={memValues.jvmArgsText}
												disabled={isRunning}
												onRangeChange={(next) => {
													form.setFieldValue("memoryMinMb", next.minRamMb)
													form.setFieldValue("memoryMaxMb", next.maxRamMb)
												}}
											/>
										) : systemMemoryQuery.isError || globalMemoryQuery.isError ? (
											<p role="alert" className="text-xs text-destructive">
												{t("settings.java.memoryUnavailable", {
													defaultValue:
														"Could not detect device memory. Memory settings are unavailable.",
												})}
											</p>
										) : (
											<p role="status" className="text-xs text-muted-foreground">
												{t("common.loading")}
											</p>
										)}
									</SettingsSectionCard.CollapsibleBody>
									<AdvancedJavaSection
										javaPath={memValues.javaPath}
										jvmArgsText={memValues.jvmArgsText}
										androidRenderer={memValues.androidRenderer}
										disabled={isRunning}
										onJavaPathChange={(next) => {
											form.setFieldValue("javaPath", next)
										}}
										onJvmArgsTextChange={(next) => {
											form.setFieldValue("jvmArgsText", next)
										}}
										onAndroidRendererChange={(next) => {
											form.setFieldValue("androidRenderer", next)
										}}
									/>
								</SettingsSectionCard>
							)
						}}
					</form.Subscribe>
				) : null}

				{supportsWindowSettings ? (
					<form.Subscribe
						selector={(state) => {
							return {
								overrideWindow: state.values.overrideWindow,
								fullscreen: state.values.fullscreen,
								windowWidth: state.values.windowWidth,
								windowHeight: state.values.windowHeight,
							}
						}}
					>
						{(winValues) => {
							return (
								<SettingsSectionCard>
									<SettingsSectionCard.Header>
										<SettingsSectionCard.Heading
											icon={Monitor}
											title={t("settings.general.window.title")}
											description={
												winValues.overrideWindow
													? t("settings.general.window.description")
													: inheritedWindowSummary
											}
										/>
										<SettingsSectionCard.OverrideToggle
											label={t("instanceSettings.window.overrideLabel")}
											checked={winValues.overrideWindow}
											disabled={isRunning}
											onCheckedChange={(enabled) => {
												form.setFieldValue("overrideWindow", enabled)
											}}
										/>
									</SettingsSectionCard.Header>
									<SettingsSectionCard.CollapsibleBody open={winValues.overrideWindow}>
										<WindowDisplayControls
											value={{
												fullscreen: winValues.fullscreen,
												width: winValues.windowWidth,
												height: winValues.windowHeight,
											}}
											disabled={isRunning}
											onChange={(next) => {
												form.setFieldValue("fullscreen", next.fullscreen)
												form.setFieldValue("windowWidth", next.width)
												form.setFieldValue("windowHeight", next.height)
											}}
										/>
									</SettingsSectionCard.CollapsibleBody>
								</SettingsSectionCard>
							)
						}}
					</form.Subscribe>
				) : null}

				<form.Subscribe
					selector={(state) => {
						return {
							overrideSync: state.values.overrideSync,
							syncOptions: state.values.syncOptions,
							syncServers: state.values.syncServers,
							syncResourcePacks: state.values.syncResourcePacks,
							syncCommandHistory: state.values.syncCommandHistory,
							syncCreativeHotbars: state.values.syncCreativeHotbars,
						}
					}}
				>
					{(syncValues) => {
						return (
							<SettingsSectionCard>
								<SettingsSectionCard.Header>
									<SettingsSectionCard.Heading
										icon={RefreshCw}
										title={t("settings.general.sync.title")}
										description={
											syncValues.overrideSync
												? t("settings.general.sync.description")
												: inheritedSyncSummary
										}
									/>
									<SettingsSectionCard.OverrideToggle
										label={t("instanceSettings.sync.overrideLabel")}
										checked={syncValues.overrideSync}
										disabled={isRunning}
										onCheckedChange={(enabled) => {
											form.setFieldValue("overrideSync", enabled)
										}}
									/>
								</SettingsSectionCard.Header>
								<SettingsSectionCard.CollapsibleBody open={syncValues.overrideSync}>
									<GameDataSyncControls
										value={{
											syncOptions: syncValues.syncOptions,
											syncServers: syncValues.syncServers,
											syncResourcePacks: syncValues.syncResourcePacks,
											syncCommandHistory: syncValues.syncCommandHistory,
											syncCreativeHotbars: syncValues.syncCreativeHotbars,
										}}
										disabled={isRunning}
										onToggleKey={(key, enabled) => {
											form.setFieldValue(key, enabled)
										}}
									/>
								</SettingsSectionCard.CollapsibleBody>
								<SyncFooter instanceId={instanceId} disabled={isRunning} />
							</SettingsSectionCard>
						)
					}}
				</form.Subscribe>
			</fieldset>

			<ManagementCard instance={instance} isRunning={isRunning} />

			<form.Subscribe
				selector={(state) => {
					return {
						isDirty: state.isDirty,
						canSubmit: state.canSubmit,
					}
				}}
			>
				{({ isDirty, canSubmit }) => {
					return (
						<UnsavedChangesBar
							show={isDirty}
							canSubmit={canSubmit}
							isPending={updateInstanceMutation.isPending}
							isDisabled={isRunning}
							onDiscard={() => {
								form.reset(defaultValues)
							}}
						/>
					)
				}}
			</form.Subscribe>
		</form>
	)
}

export default InstanceSettingsPage
