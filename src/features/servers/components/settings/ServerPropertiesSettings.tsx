import { ChevronDown } from "lucide-react"
import { type FormEvent, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import {
	useServerPropertiesAll,
	useSetServerPropertiesAll,
} from "@/features/servers/api/serverConfigApi"
import ServerPropertyField from "@/features/servers/components/settings/ServerPropertyField"
import {
	getAdditionalServerPropertyControl,
	SERVER_PROPERTY_CATEGORIES,
	SERVER_PROPERTY_GROUPS,
	type ServerPropertyDefinition,
} from "@/features/servers/components/settings/serverPropertySchema"
import SettingsDraftGuard from "@/features/servers/components/settings/SettingsDraftGuard"
import SettingsSection from "@/features/servers/components/settings/SettingsSection"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import SearchInput from "@/shared/ui/search-input"
import { toast } from "@/shared/ui/sonner"

interface ServerPropertiesSettingsProps {
	server: ServerConfig
	editable: boolean
}

interface PropertyEdit {
	current: string
	baseline?: string
}

const SERVER_PROPERTIES_NOT_EDITABLE_HERE = new Set(["server-port", "server-ip"])

const isJsonObject = (value: string) => {
	try {
		const parsed: unknown = JSON.parse(value)
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
	} catch {
		return false
	}
}

const ServerPropertiesSettings = ({ server, editable }: ServerPropertiesSettingsProps) => {
	const { t } = useTranslation()
	const properties = useServerPropertiesAll(server.id)
	const saveProperties = useSetServerPropertiesAll()

	const inFlight = useRef(false)

	const [search, setSearch] = useState("")
	const [openGroups, setOpenGroups] = useState(() => {
		return new Set(["presentation", "players"])
	})
	const [draft, setDraft] = useState<Map<string, PropertyEdit>>(() => {
		return new Map()
	})
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string | null>(null)

	const entries = properties.data ?? []
	const values = new Map(
		entries.map((entry) => {
			return [entry.key, entry.value]
		}),
	)
	const query = search.trim().toLowerCase()
	const bedrock = server.core === "bedrock"
	const available = new Map<string, ServerPropertyDefinition>()
	for (const group of SERVER_PROPERTY_GROUPS) {
		for (const property of group.properties) {
			if (SERVER_PROPERTIES_NOT_EDITABLE_HERE.has(property.key)) {
				continue
			}
			if (property.key === "allow-list" && !bedrock && !values.has(property.key)) {
				continue
			}
			if (bedrock && property.key !== "allow-list" && !values.has(property.key)) {
				continue
			}
			const control = getAdditionalServerPropertyControl(property.key, bedrock)
			available.set(property.key, control ? { ...property, control } : property)
		}
	}
	for (const [key, value] of values) {
		if (!available.has(key) && !SERVER_PROPERTIES_NOT_EDITABLE_HERE.has(key)) {
			const control = getAdditionalServerPropertyControl(key, bedrock)
			available.set(key, { key, defaultValue: value, control: control ?? { type: "text" } })
		}
	}
	if (!values.has("motd") && !bedrock) {
		available.set("motd", { key: "motd", defaultValue: "", control: { type: "text" } })
	}
	const groups = SERVER_PROPERTY_CATEGORIES.map(({ id, title, keys }) => {
		const fields: ServerPropertyDefinition[] = []
		for (const key of keys) {
			const field = available.get(key)
			if (field) {
				fields.push(field)
				available.delete(key)
			}
		}
		return {
			id,
			title: t(`servers.settings.propertyGroups.${id}`, { defaultValue: title }),
			properties: fields,
		}
	})
	groups.push({
		id: "other",
		title: t("servers.settings.otherProperties", { defaultValue: "Other properties" }),
		properties: [...available.values()],
	})
	const visibleGroups = groups
		.map((group) => {
			const matching = group.properties.filter(({ key }) => {
				return (
					key.toLowerCase().includes(query) ||
					key.toLowerCase().replaceAll("-", " ").includes(query)
				)
			})
			return { ...group, properties: matching }
		})
		.filter((group) => {
			return group.properties.length > 0
		})
	const disabled = saving || !editable || !properties.isSuccess
	const fieldErrors = new Map<string, string>()
	for (const group of groups) {
		for (const { key, control } of group.properties) {
			const edit = draft.get(key)
			if (!edit) {
				continue
			}
			if (edit.current.includes("\0")) {
				fieldErrors.set(
					key,
					t("servers.settings.propertyInvalidCharacter", {
						defaultValue: "Remove null characters from this value.",
					}),
				)
				continue
			}
			if (control.type === "boolean" && edit.current !== "true" && edit.current !== "false") {
				fieldErrors.set(
					key,
					t("servers.settings.propertyBoolean", { defaultValue: "Enter true or false." }),
				)
				continue
			}
			if (control.type === "text" && edit.current !== "") {
				if (control.format === "sha1" && !/^[\da-f]{40}$/i.test(edit.current)) {
					fieldErrors.set(
						key,
						t("servers.settings.propertySha1", {
							defaultValue: "Enter a 40-character hexadecimal SHA-1 hash.",
						}),
					)
				}
				if (
					control.format === "uuid" &&
					!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(edit.current)
				) {
					fieldErrors.set(
						key,
						t("servers.settings.propertyUuid", {
							defaultValue: "Enter a UUID in 8-4-4-4-12 format.",
						}),
					)
				}
				if (control.format === "json-object" && !isJsonObject(edit.current)) {
					fieldErrors.set(
						key,
						t("servers.settings.propertyJson", {
							defaultValue: "Enter a valid JSON object.",
						}),
					)
				}
			}
			if (control.type !== "number") {
				continue
			}

			const input = edit.current.trim()
			if (input === control.specialValue) {
				continue
			}

			const value = Number(input)
			const validNumber = control.decimal
				? /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(input) && Number.isFinite(value)
				: /^-?\d+$/.test(input) && Number.isSafeInteger(value)
			if (!validNumber) {
				const message = control.decimal
					? t("servers.settings.propertyDecimal", { defaultValue: "Enter a decimal number." })
					: t("servers.settings.propertyWholeNumber", { defaultValue: "Enter a whole number." })
				fieldErrors.set(key, message)
			} else if (control.min !== undefined && value < control.min) {
				fieldErrors.set(
					key,
					t("servers.settings.propertyMinimum", {
						defaultValue: "Enter {{min}} or more.",
						min: control.min,
					}),
				)
			} else if (control.max !== undefined && value > control.max) {
				fieldErrors.set(
					key,
					t("servers.settings.propertyMaximum", {
						defaultValue: "Enter {{max}} or less.",
						max: control.max,
					}),
				)
			}
		}
	}

	const changeProperty = (property: ServerPropertyDefinition, current: string) => {
		const persisted = values.get(property.key)
		setDraft((previous) => {
			const next = new Map(previous)
			const previousEdit = next.get(property.key)
			const baseline = previousEdit ? previousEdit.baseline : persisted
			if (current === (baseline ?? property.defaultValue)) {
				next.delete(property.key)
			} else {
				next.set(property.key, { baseline, current })
			}
			return next
		})
		setError(null)
	}

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (disabled || draft.size === 0 || inFlight.current) {
			return
		}
		if (fieldErrors.size > 0) {
			setSearch("")
			setOpenGroups((current) => {
				const next = new Set(current)
				for (const group of groups) {
					if (
						group.properties.some(({ key }) => {
							return fieldErrors.has(key)
						})
					) {
						next.add(group.id)
					}
				}
				return next
			})
			return
		}

		inFlight.current = true
		setSaving(true)
		setError(null)
		try {
			const latest = await properties.refetch({ throwOnError: true })
			if (!latest.data) {
				throw new Error(
					t("servers.settings.propertiesLoadFailed", {
						defaultValue: "Could not read server properties.",
					}),
				)
			}
			const fresh = new Map(
				latest.data.map((entry) => {
					return [entry.key, entry.value]
				}),
			)
			const updates = []
			for (const [key, edit] of draft) {
				if (fresh.get(key) !== edit.baseline) {
					setError(
						t("servers.settings.concurrentChange", {
							defaultValue:
								"These settings changed elsewhere. Discard your draft and review the current settings before editing again.",
						}),
					)
					return
				}
				updates.push({ key, value: edit.current })
			}
			await saveProperties.mutateAsync({ serverId: server.id, entries: updates })
			await properties.refetch()
			setDraft(new Map())
			toast.success(t("servers.settings.saved", { defaultValue: "Server settings saved" }))
		} catch (failure: unknown) {
			setError(
				getApiErrorMessage(
					failure,
					t("servers.settings.saveFailed", { defaultValue: "Could not save server settings." }),
				),
			)
		} finally {
			inFlight.current = false
			setSaving(false)
		}
	}

	return (
		<SettingsSection
			title={t("servers.settings.properties", { defaultValue: "Server properties" })}
			description={t("servers.settings.propertiesDescription", {
				defaultValue: "Changes take effect the next time you start the server.",
			})}
		>
			{properties.isPending && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{properties.isError && (
				<div className="flex flex-wrap items-center gap-2">
					<p role="alert" className="text-xs text-destructive">
						{getApiErrorMessage(
							properties.error,
							t("servers.settings.propertiesLoadFailed", {
								defaultValue: "Could not read server properties.",
							}),
						)}
					</p>
					<Button
						type="button"
						variant="outline"
						onClick={() => {
							void properties.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{properties.isSuccess && (
				<>
					<SearchInput
						className="w-full"
						value={search}
						onChange={setSearch}
						placeholder={t("servers.settings.searchProperties", {
							defaultValue: "Find a property",
						})}
					/>
					<form
						noValidate
						className="flex min-w-0 flex-col gap-4"
						onSubmit={(event) => {
							void save(event)
						}}
					>
						{visibleGroups.length === 0 && (
							<p className="text-xs text-muted-foreground">{t("common.noResults")}</p>
						)}
						{visibleGroups.length > 0 && (
							<div className="grid min-w-0 gap-2.5">
								{visibleGroups.map((group) => {
									const expanded = Boolean(query) || openGroups.has(group.id)
									return (
										<section
											key={group.id}
											className="min-w-0 overflow-clip rounded-xl border border-border bg-background/35"
										>
											<h4>
												{query ? (
													<span className="block bg-muted/45 px-4 py-2.5 text-sm font-semibold">
														{group.title}
													</span>
												) : (
													<button
														type="button"
														aria-expanded={expanded}
														className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-muted/55 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-expanded:bg-muted/45 motion-reduce:transition-none"
														onClick={() => {
															setOpenGroups((current) => {
																const next = new Set(current)
																if (next.has(group.id)) {
																	next.delete(group.id)
																} else {
																	next.add(group.id)
																}
																return next
															})
														}}
													>
														{group.title}
														<ChevronDown
															aria-hidden="true"
															className={cn(
																"size-4 shrink-0 text-muted-foreground motion-safe:transition-transform",
																expanded && "rotate-180",
															)}
														/>
													</button>
												)}
											</h4>
											<AnimatedCollapse
												show={expanded}
												innerClassName="divide-y divide-border/70 border-t border-border px-1"
											>
												{group.properties.map((property) => {
													const value =
														draft.get(property.key)?.current ??
														values.get(property.key) ??
														property.defaultValue
													return (
														<ServerPropertyField
															key={property.key}
															property={property}
															value={value}
															error={fieldErrors.get(property.key)}
															disabled={disabled}
															onChange={(current) => {
																changeProperty(property, current)
															}}
														/>
													)
												})}
											</AnimatedCollapse>
										</section>
									)
								})}
							</div>
						)}
						{error && (
							<p className="text-xs text-destructive" role="alert">
								{error}
							</p>
						)}
						<div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
							<Button
								type="button"
								variant="outline"
								disabled={draft.size === 0 || saving}
								onClick={() => {
									setDraft(new Map())
									setError(null)
								}}
							>
								{t("common.discard")}
							</Button>
							<Button type="submit" disabled={draft.size === 0 || disabled}>
								{t("common.saveChanges")}
							</Button>
						</div>
					</form>
				</>
			)}
			<SettingsDraftGuard dirty={draft.size > 0} saving={saving} />
		</SettingsSection>
	)
}

export default ServerPropertiesSettings
