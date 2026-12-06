import { useForm, useStore } from "@tanstack/react-form"
import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight, Check } from "lucide-react"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig, ServerCoreType } from "@/bindings"
import { bedrockClientStatusQueryOptions } from "@/features/play/api/bedrockApi"
import { serverCoreVersionsQueryOptions } from "@/features/play/api/versionsApi"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import { useCreateServer } from "@/features/servers/api/serversApi"
import {
	isNativeServerCore,
	SERVER_CORE_LABELS,
	SERVER_CORES,
} from "@/features/servers/serverModel"
import { systemMemoryQueryOptions } from "@/features/settings/api/settingsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import SearchableSelect, { type SearchableSelectOption } from "@/shared/ui/searchable-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface ServerCreationFormProps {
	onCancel: () => void
	onCreateServer: (server: ServerConfig) => void
	servers: readonly ServerConfig[]
}

interface ServerCreationDraft {
	core: ServerCoreType
	name: string
	version: string
	port: string
	memoryMb: string
	acceptedEula: boolean
}

interface CreationQueryErrorProps {
	message: string
	retrying: boolean
	onRetry: () => void
}

const DEFAULT_DRAFT: ServerCreationDraft = {
	core: "paper",
	name: "",
	version: "",
	port: "",
	memoryMb: "",
	acceptedEula: false,
}

const MIN_SERVER_PORT = 1024
const MAX_SERVER_PORT = 65534

const parseInteger = (value: string) => {
	const cleaned = value.trim()
	if (!/^\d+$/.test(cleaned)) {
		return null
	}

	const number = Number(cleaned)
	return Number.isSafeInteger(number) ? number : null
}

const allowsNativeCore = (core: ServerCoreType, platform: string) => {
	if (core === "bedrock") {
		return platform === "windows" || platform === "linux"
	}
	if (core === "pumpkin") {
		return (
			platform === "windows" ||
			platform === "linux" ||
			platform === "macos" ||
			platform === "android"
		)
	}
	return true
}

const CreationQueryError = ({ message, retrying, onRetry }: CreationQueryErrorProps) => {
	const { t } = useTranslation()

	return (
		<div className="flex flex-wrap items-center gap-2">
			<p role="alert" className="text-xs text-destructive">
				{message}
			</p>
			<Button type="button" size="xs" variant="outline" disabled={retrying} onClick={onRetry}>
				{t("common.tryAgain")}
			</Button>
		</div>
	)
}

const ServerCreationForm = ({ onCancel, onCreateServer, servers }: ServerCreationFormProps) => {
	const { t } = useTranslation()
	const fieldId = useId()
	const createServer = useCreateServer()
	const platformQuery = useQuery(bedrockClientStatusQueryOptions())
	const platform = platformQuery.data?.platform ?? ""
	const desktopPlatform = platform === "windows" || platform === "linux" || platform === "macos"

	const submitInFlightRef = useRef(false)
	const sessionRef = useRef<symbol | null>(null)

	const form = useForm({
		defaultValues: DEFAULT_DRAFT,
		validators: {
			onSubmit: ({ value }) => {
				const fields: Partial<Record<keyof ServerCreationDraft, string>> = {}
				const port = parseInteger(value.port)
				const memory = parseInteger(value.memoryMb)
				if (!value.name.trim()) {
					fields.name = t("servers.creatorModal.nameRequired", {
						defaultValue: "Enter a server name.",
					})
				}
				if (!value.acceptedEula) {
					fields.acceptedEula = t("servers.creatorModal.eulaRequired", {
						defaultValue: "Accept the Minecraft EULA to create the server.",
					})
				}
				if (desktopPlatform && value.port.trim()) {
					if (port === null || port < MIN_SERVER_PORT || port > MAX_SERVER_PORT) {
						fields.port = t("servers.creatorModal.invalidPort", {
							defaultValue: "Enter a port between 1024 and 65534.",
						})
					} else if (
						servers.some((server) => {
							return server.port === port
						})
					) {
						fields.port = t("servers.creatorModal.portInUse", {
							defaultValue:
								"Another managed server uses this port. Choose another port or leave it blank.",
						})
					}
				}
				if (
					!isNativeServerCore(value.core) &&
					value.memoryMb.trim() &&
					(memory === null || memory <= 0 || memory > systemMemoryMb)
				) {
					fields.memoryMb = t("servers.creatorModal.invalidMemory", {
						defaultValue: "Enter a whole number from 1 to {{maximum}} MB.",
						maximum: systemMemoryMb,
					})
				}
				if (Object.keys(fields).length > 0) {
					return { fields }
				}
			},
		},
		onSubmit: async ({ value }) => {
			await createFromDraft(value)
		},
	})
	const draft = useStore(form.store, (state) => {
		return state.values
	})
	const [submitError, setSubmitError] = useState<string | null>(null)

	const core = draft.core
	const nativeCore = isNativeServerCore(core)
	const coreSupported = allowsNativeCore(core, platform)
	const versionsQuery = useQuery({
		...serverCoreVersionsQueryOptions(core),
		enabled: coreSupported,
	})
	const memoryQuery = useQuery({ ...systemMemoryQueryOptions(), enabled: !nativeCore })

	const versionOptions = useMemo<SearchableSelectOption[]>(() => {
		const fetched = versionsQuery.data ?? []
		const versions = core === "pumpkin" ? fetched.slice(0, 1) : fetched
		return Array.from(new Set(versions), (version) => {
			return { value: version, label: version }
		})
	}, [core, versionsQuery.data])

	useEffect(() => {
		sessionRef.current = Symbol()
		return () => {
			sessionRef.current = null
		}
	}, [])

	const selectedVersion = versionOptions.find((option) => {
		return option.value === draft.version
	})
	const defaultVersion = versionOptions.find((option) => {
		return /^\d+\.\d+(?:\.\d+)?$/.test(option.value)
	})
	const gameVersion =
		selectedVersion?.value ?? defaultVersion?.value ?? versionOptions[0]?.value ?? ""
	const systemMemoryMb = memoryQuery.data?.totalMb ?? 0
	const defaultMemoryMb = Math.min(desktopPlatform ? 4096 : 1024, systemMemoryMb)
	const startingPort = core === "bedrock" ? 19132 : 25565
	const pending = createServer.isPending
	const memoryUnavailable = !nativeCore && systemMemoryMb <= 0
	const createDisabled =
		pending || !coreSupported || versionsQuery.isError || !gameVersion || memoryUnavailable

	const close = () => {
		if (submitInFlightRef.current || pending) {
			return
		}

		form.reset()
		setSubmitError(null)
		onCancel()
	}

	const createFromDraft = async (value: ServerCreationDraft) => {
		const session = sessionRef.current
		if (!session || submitInFlightRef.current || createDisabled) {
			return
		}

		const name = value.name.trim()
		const port = desktopPlatform && value.port.trim() ? parseInteger(value.port) : null
		let memoryMaxMb: number | null = null
		if (!nativeCore) {
			memoryMaxMb = value.memoryMb.trim() ? parseInteger(value.memoryMb) : defaultMemoryMb
		}

		const memoryMinMb = memoryMaxMb === null ? null : Math.min(2048, memoryMaxMb)

		submitInFlightRef.current = true
		setSubmitError(null)
		let created: ServerConfig
		try {
			created = await createServer.mutateAsync({
				name,
				core,
				gameVersion,
				buildNumber: null,
				port,
				memoryMinMb,
				memoryMaxMb,
			})
		} catch (error: unknown) {
			if (sessionRef.current === session) {
				setSubmitError(
					getApiErrorMessage(
						error,
						t("servers.creatorModal.createError", { defaultValue: "Could not create the server." }),
					),
				)
			}
			return
		} finally {
			submitInFlightRef.current = false
		}

		if (sessionRef.current === session) {
			form.reset()
			onCreateServer(created)
		}
	}

	const title = t("servers.creatorModal.title", { defaultValue: "Create local server" })
	const nameId = fieldId + "-name"
	const coreId = fieldId + "-core"
	const versionId = fieldId + "-version"
	const portId = fieldId + "-port"
	const memoryId = fieldId + "-memory"
	const eulaId = fieldId + "-eula"
	const versionLabel = t("servers.creatorModal.versionLabel", { defaultValue: "Version" })

	return (
		<form
			aria-label={title}
			noValidate
			className="flex min-w-0 flex-col gap-5"
			onSubmit={(event) => {
				event.preventDefault()
				void form.handleSubmit()
			}}
		>
			<div className="flex min-w-0 flex-col gap-4 [&_button[data-size=default]]:min-h-11 pointer-fine:[&_button[data-size=default]]:min-h-0 [&_input:not([type=checkbox])]:min-h-11 pointer-fine:[&_input:not([type=checkbox])]:min-h-0">
				<div className="flex min-w-0 flex-col gap-1.5">
					<label htmlFor={nameId}>
						{t("servers.creatorModal.nameLabel", { defaultValue: "Server name" })}
					</label>
					<form.Field name="name">
						{(field) => {
							const error = field.state.meta.errors.find((message) => {
								return typeof message === "string"
							})
							return (
								<>
									<Input
										aria-invalid={Boolean(error)}
										aria-describedby={error ? `${nameId}-error` : undefined}
										onBlur={field.handleBlur}
										id={nameId}
										value={field.state.value}
										disabled={pending}
										required
										onChange={(event) => {
											field.handleChange(event.currentTarget.value)
											setSubmitError(null)
										}}
									/>
									<AnimatedCollapse show={Boolean(error)}>
										<p id={`${nameId}-error`} role="alert" className="text-xs text-destructive">
											{error}
										</p>
									</AnimatedCollapse>
								</>
							)
						}}
					</form.Field>
				</div>

				<div className="grid min-w-0 gap-3 @md:grid-cols-2">
					<div className="flex min-w-0 flex-col gap-1.5">
						<label htmlFor={coreId}>
							{t("servers.creatorModal.coreLabel", { defaultValue: "Server core" })}
						</label>
						<Select<ServerCoreType>
							value={core}
							disabled={pending}
							onValueChange={(value) => {
								if (value) {
									form.setFieldValue("core", value)
									form.resetField("version")
									form.resetField("port")
									setSubmitError(null)
								}
							}}
						>
							<SelectTrigger id={coreId} className="w-full min-w-0">
								<SelectValue>
									<LoaderIcon loader={core} size={18} alt="" />
									<span>{SERVER_CORE_LABELS[core]}</span>
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{SERVER_CORES.map((item) => {
									return (
										<SelectItem key={item} value={item}>
											<span className="inline-flex items-center gap-2">
												<LoaderIcon loader={item} size={18} alt="" />
												{SERVER_CORE_LABELS[item]}
											</span>
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
					</div>

					<div className="flex min-w-0 flex-col gap-1.5">
						<span id={versionId}>{versionLabel}</span>
						<SearchableSelect
							ariaLabelledBy={versionId}
							value={gameVersion}
							options={versionOptions}
							placeholder={versionLabel}
							disabled={pending || versionsQuery.isError || versionOptions.length === 0}
							onValueChange={(value) => {
								form.setFieldValue("version", value)
							}}
						/>
					</div>
				</div>

				<AnimatedCollapse show={!coreSupported && platformQuery.isPending}>
					<p role="status" className="text-xs text-muted-foreground">
						{t("servers.creatorModal.checkingPlatform", {
							defaultValue: "Checking platform support…",
						})}
					</p>
				</AnimatedCollapse>
				<AnimatedCollapse show={!coreSupported && platformQuery.isError}>
					<CreationQueryError
						message={getApiErrorMessage(
							platformQuery.error,
							t("servers.creatorModal.platformError", {
								defaultValue: "Could not check platform support.",
							}),
						)}
						retrying={platformQuery.isFetching || pending}
						onRetry={() => {
							void platformQuery.refetch()
						}}
					/>
				</AnimatedCollapse>
				<AnimatedCollapse show={!coreSupported && platformQuery.isSuccess}>
					<p role="alert" className="text-xs text-destructive">
						{t("servers.creatorModal.unsupportedCore", {
							defaultValue: "{{core}} hosting is unavailable on this platform.",
							core: SERVER_CORE_LABELS[core],
						})}
					</p>
				</AnimatedCollapse>
				<AnimatedCollapse show={coreSupported && versionsQuery.isPending}>
					<p role="status" className="text-xs text-muted-foreground">
						{t("servers.creatorModal.loadingVersions", {
							defaultValue: "Loading available versions…",
						})}
					</p>
				</AnimatedCollapse>
				<AnimatedCollapse show={versionsQuery.isError}>
					<CreationQueryError
						message={getApiErrorMessage(
							versionsQuery.error,
							t("servers.creatorModal.versionsError", {
								defaultValue: "Could not load available versions.",
							}),
						)}
						retrying={versionsQuery.isFetching || pending}
						onRetry={() => {
							void versionsQuery.refetch()
						}}
					/>
				</AnimatedCollapse>
				<AnimatedCollapse
					show={coreSupported && versionsQuery.isSuccess && versionOptions.length === 0}
				>
					<p role="status" className="text-xs text-muted-foreground">
						{t("servers.creatorModal.noVersions", {
							defaultValue: "No versions are available for this core.",
						})}
					</p>
				</AnimatedCollapse>
				<AnimatedCollapse show={core === "pumpkin" && coreSupported}>
					<p className="text-xs text-muted-foreground">
						{t("servers.creatorModal.pumpkinVersionNote", {
							defaultValue: "Pumpkin uses the latest available runtime when first started.",
						})}
					</p>
				</AnimatedCollapse>

				<AnimatedCollapse show={desktopPlatform}>
					<div className="flex min-w-0 flex-col gap-1.5">
						<label htmlFor={portId}>
							{t("servers.creatorModal.portLabel", { defaultValue: "Port" })}
						</label>
						<form.Field name="port">
							{(field) => {
								const error = field.state.meta.errors.find((message) => {
									return typeof message === "string"
								})
								return (
									<>
										<Input
											aria-invalid={Boolean(error)}
											aria-describedby={error ? `${portId}-error` : undefined}
											onBlur={field.handleBlur}
											id={portId}
											inputMode="numeric"
											value={field.state.value}
											disabled={pending}
											placeholder={t("servers.creatorModal.automaticPort", {
												defaultValue: "Automatic (from {{port}})",
												port: startingPort,
											})}
											onChange={(event) => {
												field.handleChange(event.currentTarget.value)
												setSubmitError(null)
											}}
										/>
										<AnimatedCollapse show={Boolean(error)}>
											<p id={`${portId}-error`} role="alert" className="text-xs text-destructive">
												{error}
											</p>
										</AnimatedCollapse>
									</>
								)
							}}
						</form.Field>
					</div>
				</AnimatedCollapse>

				{nativeCore ? (
					<p className="text-xs text-muted-foreground">
						{t("servers.creatorModal.nativeMemory", {
							defaultValue: "This core manages its own memory.",
						})}
					</p>
				) : (
					<div className="flex min-w-0 flex-col gap-1.5">
						<label htmlFor={memoryId}>
							{t("servers.creatorModal.memoryLabel", {
								defaultValue: "Maximum JVM memory (MB)",
							})}
						</label>
						<form.Field name="memoryMb">
							{(field) => {
								const error = field.state.meta.errors.find((message) => {
									return typeof message === "string"
								})
								return (
									<>
										<Input
											aria-invalid={Boolean(error)}
											aria-describedby={error ? `${memoryId}-error` : undefined}
											onBlur={field.handleBlur}
											id={memoryId}
											inputMode="numeric"
											value={field.state.value}
											disabled={pending || memoryUnavailable}
											placeholder={defaultMemoryMb > 0 ? String(defaultMemoryMb) : undefined}
											onChange={(event) => {
												field.handleChange(event.currentTarget.value)
												setSubmitError(null)
											}}
										/>
										<AnimatedCollapse show={Boolean(error)}>
											<p id={`${memoryId}-error`} role="alert" className="text-xs text-destructive">
												{error}
											</p>
										</AnimatedCollapse>
									</>
								)
							}}
						</form.Field>
						<AnimatedCollapse show={memoryQuery.isPending}>
							<p role="status" className="text-xs text-muted-foreground">
								{t("servers.creatorModal.loadingMemory", {
									defaultValue: "Checking device memory…",
								})}
							</p>
						</AnimatedCollapse>
						<AnimatedCollapse
							show={memoryQuery.isError || (memoryQuery.isSuccess && memoryUnavailable)}
						>
							<CreationQueryError
								message={getApiErrorMessage(
									memoryQuery.error,
									t("servers.creatorModal.memoryError", {
										defaultValue: "Could not read device memory.",
									}),
								)}
								retrying={memoryQuery.isFetching || pending}
								onRetry={() => {
									void memoryQuery.refetch()
								}}
							/>
						</AnimatedCollapse>
					</div>
				)}

				<AnimatedCollapse show={Boolean(submitError)}>
					<p role="alert" className="text-xs text-destructive">
						{submitError}
					</p>
				</AnimatedCollapse>
			</div>

			<div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-background/40 p-3">
				<a
					href="https://www.minecraft.net/en-us/eula"
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex w-fit items-center gap-1 self-start rounded-sm text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
				>
					{t("servers.creatorModal.readEula", { defaultValue: "Read the Minecraft EULA" })}
					<ArrowUpRight aria-hidden="true" className="size-3 shrink-0" />
				</a>
				<form.Field name="acceptedEula">
					{(field) => {
						const error = field.state.meta.errors.find((message) => {
							return typeof message === "string"
						})
						return (
							<>
								<label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-sm pointer-coarse:min-h-11">
									<input
										id={eulaId}
										aria-invalid={Boolean(error)}
										aria-describedby={error ? `${eulaId}-error` : undefined}
										onBlur={field.handleBlur}
										type="checkbox"
										checked={field.state.value}
										disabled={pending}
										className="peer sr-only"
										onChange={(event) => {
											field.handleChange(event.currentTarget.checked)
											setSubmitError(null)
										}}
									/>
									<span
										aria-hidden="true"
										className="grid size-4 shrink-0 place-items-center rounded-sm border border-input bg-card text-transparent transition-colors peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:opacity-50"
									>
										<Check className="size-3" />
									</span>
									{t("servers.creatorModal.acceptEula", {
										defaultValue: "I agree to the Minecraft EULA.",
									})}
								</label>
								<AnimatedCollapse show={Boolean(error)}>
									<p id={`${eulaId}-error`} role="alert" className="text-xs text-destructive">
										{error}
									</p>
								</AnimatedCollapse>
							</>
						)
					}}
				</form.Field>
			</div>
			<footer className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
				<Button
					type="button"
					variant="outline"
					disabled={pending}
					onClick={close}
					className="min-h-11 pointer-fine:min-h-0"
				>
					{t("common.cancel")}
				</Button>
				<Button type="submit" disabled={createDisabled} className="min-h-11 pointer-fine:min-h-0">
					{pending
						? t("servers.creatorModal.creating", { defaultValue: "Creating server…" })
						: t("servers.creatorModal.create", { defaultValue: "Create server" })}
				</Button>
			</footer>
		</form>
	)
}

export default ServerCreationForm
