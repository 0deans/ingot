import { useId } from "react"
import { useTranslation } from "react-i18next"
import ServerMotd from "@/features/servers/components/ServerMotd"
import type { ServerPropertyDefinition } from "@/features/servers/components/settings/serverPropertySchema"
import { cn } from "@/shared/lib/utils"
import { Input } from "@/shared/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { Switch } from "@/shared/ui/switch"
import { Textarea } from "@/shared/ui/textarea"

interface ServerPropertyFieldProps {
	property: ServerPropertyDefinition
	value: string
	disabled: boolean
	error?: string
	onChange: (value: string) => void
}

const fieldClass = "grid min-w-0 items-start gap-x-4 gap-y-1.5 px-3 py-2.5"
const fieldColumns = "@lg:grid-cols-[minmax(0,1fr)_min(50%,26rem)]"
const labelClass = "self-center text-sm font-medium wrap-anywhere first-letter:uppercase"
const secretProperties = new Set([
	"management-server-secret",
	"management-server-tls-keystore-password",
	"rcon.password",
	"script-debugger-passcode",
])

const ServerPropertyField = ({
	property,
	value,
	disabled,
	error,
	onChange,
}: ServerPropertyFieldProps) => {
	const { t } = useTranslation()
	const id = useId()
	const { control, key } = property
	const label = t(`servers.settings.propertyLabels.${key}`, {
		defaultValue: key === "motd" ? "MOTD" : key.replaceAll("-", " "),
	})

	if (control.type === "boolean" && (value === "true" || value === "false")) {
		return (
			<div className="flex min-w-0 items-center justify-between gap-4 px-3 py-2.5">
				<label className={labelClass} htmlFor={id}>
					{label}
				</label>
				<div className="flex shrink-0 items-center">
					<Switch
						id={id}
						checked={value === "true"}
						disabled={disabled}
						onCheckedChange={(checked) => {
							onChange(String(checked))
						}}
					/>
				</div>
			</div>
		)
	}

	if (control.type === "select" || control.type === "boolean") {
		const invalidBoolean = control.type === "boolean"
		const knownOptions = invalidBoolean
			? ["true", "false"]
			: control.options.map((option) => {
					return option.value
				})
		const knownValue = knownOptions.includes(value)
		const invalidValue = !knownValue && key !== "level-type"
		const options = invalidValue || knownValue ? knownOptions : [value, ...knownOptions]
		const placeholder = invalidBoolean
			? t("servers.settings.propertyBooleanPlaceholder", { defaultValue: "Choose true or false" })
			: t("servers.settings.propertyChoicePlaceholder", { defaultValue: "Choose a value" })
		return (
			<div className={cn(fieldClass, fieldColumns)}>
				<label className={labelClass} htmlFor={id}>
					{label}
				</label>
				<Select
					value={invalidValue ? null : value}
					disabled={disabled}
					onValueChange={(next) => {
						if (next !== null) {
							onChange(next)
						}
					}}
				>
					<SelectTrigger
						id={id}
						aria-invalid={invalidValue || undefined}
						aria-describedby={invalidValue ? `${id}-error` : undefined}
						className="min-h-11 w-full min-w-0 pointer-fine:min-h-0"
					>
						<SelectValue placeholder={placeholder} />
					</SelectTrigger>
					<SelectContent>
						{options.map((option) => {
							return (
								<SelectItem value={option} key={option}>
									{option}
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
				{invalidValue && (
					<p id={`${id}-error`} className="text-xs text-destructive @lg:col-start-2">
						{t("servers.settings.invalidSavedChoice", {
							defaultValue: "The saved value is invalid. Choose an available option.",
						})}
					</p>
				)}
			</div>
		)
	}

	let inputMode: "decimal" | "numeric" | undefined
	if (control.type === "number" && control.specialValue === undefined) {
		inputMode = control.decimal ? "decimal" : "numeric"
	}

	const isMotd = key === "motd"

	return (
		<div className={cn(fieldClass, !isMotd && fieldColumns)}>
			<label className={labelClass} htmlFor={id}>
				{label}
			</label>
			{isMotd ? (
				<div className="grid min-w-0 gap-2 @lg:grid-cols-2">
					<Textarea
						id={id}
						aria-invalid={Boolean(error)}
						aria-describedby={error ? `${id}-error` : undefined}
						value={value}
						disabled={disabled}
						onChange={(event) => {
							onChange(event.currentTarget.value)
						}}
					/>
					<div className="grid gap-1 rounded-lg border border-border bg-background p-2">
						<p className="text-xs text-muted-foreground">
							{t("servers.settings.motdPreview", { defaultValue: "MOTD preview" })}
						</p>
						{value.trim() ? (
							<ServerMotd motd={value} />
						) : (
							<p className="text-xs text-muted-foreground">
								{t("servers.settings.motdEmpty", { defaultValue: "No message" })}
							</p>
						)}
					</div>
				</div>
			) : (
				<Input
					id={id}
					type={secretProperties.has(key) ? "password" : "text"}
					aria-invalid={Boolean(error)}
					aria-describedby={error ? `${id}-error` : undefined}
					inputMode={inputMode}
					value={value}
					disabled={disabled}
					className="min-h-11 pointer-fine:min-h-0"
					onChange={(event) => {
						onChange(event.currentTarget.value)
					}}
				/>
			)}
			{error && (
				<p
					id={`${id}-error`}
					role="alert"
					className={cn("text-xs text-destructive", !isMotd && "@lg:col-start-2")}
				>
					{error}
				</p>
			)}
		</div>
	)
}

export default ServerPropertyField
