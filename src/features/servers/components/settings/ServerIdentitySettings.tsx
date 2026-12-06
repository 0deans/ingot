import { useForm, useStore } from "@tanstack/react-form"
import { useQueryClient } from "@tanstack/react-query"
import { useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { serversQueryOptions, useUpdateServer } from "@/features/servers/api/serversApi"
import SettingsDraftGuard from "@/features/servers/components/settings/SettingsDraftGuard"
import SettingsSection from "@/features/servers/components/settings/SettingsSection"
import { isNativeServerCore } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { toast } from "@/shared/ui/sonner"

interface ServerIdentitySettingsProps {
	server: ServerConfig
	editable: boolean
}

interface IdentityValues {
	name: string
	port: string
	memoryMinMb: string
	memoryMaxMb: string
}

const getIdentity = (server: ServerConfig): IdentityValues => {
	return {
		name: server.name,
		port: String(server.port),
		memoryMinMb: String(server.memoryMinMb),
		memoryMaxMb: String(server.memoryMaxMb),
	}
}

const ServerIdentitySettings = ({ server, editable }: ServerIdentitySettingsProps) => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const update = useUpdateServer()
	const fieldId = useId()

	const inFlight = useRef(false)

	const [baseline, setBaseline] = useState<IdentityValues | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)

	const native = isNativeServerCore(server.core)
	const disabled = !editable || saving
	const fields: { key: keyof IdentityValues; label: string; numeric?: boolean }[] = [
		{ key: "name", label: t("servers.settings.name", { defaultValue: "Server name" }) },
		{
			key: "port",
			label: t("servers.settings.port", { defaultValue: "Server port" }),
			numeric: true,
		},
	]
	if (!native) {
		fields.push(
			{
				key: "memoryMinMb",
				label: t("servers.settings.minimumMemory", { defaultValue: "Minimum memory (MB)" }),
				numeric: true,
			},
			{
				key: "memoryMaxMb",
				label: t("servers.settings.maximumMemory", { defaultValue: "Maximum memory (MB)" }),
				numeric: true,
			},
		)
	}
	const form = useForm({
		defaultValues: getIdentity(server),
		validators: {
			onSubmit: ({ value }) => {
				const errors: Partial<Record<keyof IdentityValues, string>> = {}
				const port = Number(value.port)
				const minimum = Number(value.memoryMinMb)
				const maximum = Number(value.memoryMaxMb)
				const isMemoryValid = (text: string, amount: number) => {
					return /^\d+$/.test(text.trim()) && amount >= 1 && amount <= 4294967295
				}
				if (!value.name.trim()) {
					errors.name = t("servers.settings.nameRequired", { defaultValue: "Enter a server name." })
				}
				if (!/^\d+$/.test(value.port.trim()) || port < 1024 || port > 65534) {
					errors.port = t("servers.settings.invalidPort", {
						defaultValue: "Enter a port between 1024 and 65534.",
					})
				}
				if (!native) {
					const memoryError = t("servers.settings.wholeMemory", {
						defaultValue: "Enter a positive whole number in MB.",
					})
					if (!isMemoryValid(value.memoryMinMb, minimum)) {
						errors.memoryMinMb = memoryError
					}
					if (!isMemoryValid(value.memoryMaxMb, maximum)) {
						errors.memoryMaxMb = memoryError
					} else if (!errors.memoryMinMb && maximum < minimum) {
						errors.memoryMaxMb = t("servers.settings.memoryOrder", {
							defaultValue: "Maximum memory must be at least the minimum.",
						})
					}
				}
				if (Object.keys(errors).length > 0) {
					return { fields: errors }
				}
			},
		},
		onSubmit: async ({ value }) => {
			await save(value)
		},
	})
	const values = useStore(form.store, (state) => {
		return state.values
	})
	const dirty =
		baseline !== null &&
		fields.some(({ key }) => {
			return values[key] !== baseline[key]
		})

	const save = async (changed: IdentityValues) => {
		if (!baseline || !dirty || disabled || inFlight.current) {
			return
		}

		const name = changed.name.trim()
		const port = Number(changed.port)
		const memoryMinMb = Number(changed.memoryMinMb)
		const memoryMaxMb = Number(changed.memoryMaxMb)

		inFlight.current = true
		setSaving(true)
		setError(null)

		try {
			const list = await queryClient.fetchQuery({ ...serversQueryOptions(), staleTime: 0 })
			const latest = list.find((item) => {
				return item.id === server.id
			})
			if (!latest) {
				setError(
					t("servers.settings.serverMissing", {
						defaultValue: "This server is no longer registered.",
					}),
				)
				return
			}
			const current = getIdentity(latest)
			const changedElsewhere = fields.some(({ key }) => {
				return changed[key] !== baseline[key] && current[key] !== baseline[key]
			})
			if (changedElsewhere || latest.core !== server.core) {
				setError(
					t("servers.settings.concurrentChange", {
						defaultValue:
							"These settings changed elsewhere. Discard your draft and review the current settings before editing again.",
					}),
				)
				return
			}

			const next = { ...latest }
			if (changed.name !== baseline.name) {
				next.name = name
			}
			if (changed.port !== baseline.port) {
				next.port = port
			}
			if (!native && changed.memoryMinMb !== baseline.memoryMinMb) {
				next.memoryMinMb = memoryMinMb
			}
			if (!native && changed.memoryMaxMb !== baseline.memoryMaxMb) {
				next.memoryMaxMb = memoryMaxMb
			}

			await update.mutateAsync(next)
			await queryClient.invalidateQueries({ queryKey: serversQueryOptions().queryKey })
			setBaseline(null)
			form.reset(getIdentity(next))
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
			title={t("servers.settings.identity", { defaultValue: "Identity and runtime" })}
		>
			<form
				className="flex min-w-0 flex-1 flex-col gap-3"
				onSubmit={(event) => {
					event.preventDefault()
					void form.handleSubmit()
				}}
			>
				<div className="grid min-w-0 gap-3 @lg:grid-cols-2">
					{fields.map((field) => {
						const id = fieldId + field.key
						return (
							<div className="grid min-w-0 gap-1.5" key={field.key}>
								<label className="text-xs font-medium" htmlFor={id}>
									{field.label}
								</label>
								<form.Field name={field.key}>
									{(input) => {
										const error = input.state.meta.errors.find((message) => {
											return typeof message === "string"
										})
										return (
											<>
												<Input
													disabled={disabled}
													id={id}
													inputMode={field.numeric ? "numeric" : undefined}
													value={input.state.value}
													onBlur={input.handleBlur}
													aria-invalid={Boolean(error)}
													aria-describedby={error ? `${id}-error` : undefined}
													onChange={(event) => {
														if (!baseline) {
															setBaseline(getIdentity(server))
														}
														input.handleChange(event.currentTarget.value)
														setError(null)
													}}
													className="min-h-11 pointer-fine:min-h-0"
												/>
												{error && (
													<p id={`${id}-error`} className="text-xs text-destructive" role="alert">
														{error}
													</p>
												)}
											</>
										)
									}}
								</form.Field>
							</div>
						)
					})}
				</div>
				{error && (
					<p className="text-xs text-destructive" role="alert">
						{error}
					</p>
				)}
				<div className="mt-auto flex flex-wrap justify-end gap-2 border-t border-border pt-3">
					<Button
						type="button"
						variant="outline"
						disabled={!dirty || saving}
						onClick={() => {
							setBaseline(null)
							form.reset(getIdentity(server))
							setError(null)
						}}
					>
						{t("common.discard")}
					</Button>
					<Button type="submit" disabled={!dirty || disabled}>
						{t("common.saveChanges")}
					</Button>
				</div>
			</form>
			<SettingsDraftGuard dirty={dirty} saving={saving} />
		</SettingsSection>
	)
}

export default ServerIdentitySettings
