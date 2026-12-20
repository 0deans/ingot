import { Box, Check, Gamepad2, Gem, ImageIcon } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { DiscordAppearance, DiscordIcon } from "@/bindings"
import { getLoaderIconAsset } from "@/features/play/components/LoaderIcon"
import { useSelectedInstance } from "@/features/play/hooks/useInstanceRuntime"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import SettingsChoiceCard from "./SettingsChoiceCard"

const artworkIcons = { ingot: Gem, instance: Box, custom: ImageIcon } satisfies Record<
	DiscordIcon,
	typeof Gem
>
const artworkChoices = ["ingot", "instance", "custom"] as const

const shareableImage = (source?: string | null) => {
	if (!source || !URL.canParse(source)) return null
	const url = new URL(source)
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.href.length > 256
	)
		return null
	return url.href
}

interface DiscordPresenceAppearanceProps {
	appearance?: DiscordAppearance
	disabled: boolean
	onChange: (appearance: DiscordAppearance) => void
}

const DiscordPresenceAppearance = ({
	appearance,
	disabled,
	onChange,
}: DiscordPresenceAppearanceProps) => {
	const { t } = useTranslation()
	const { selectedInstance } = useSelectedInstance()
	const [draftUrl, setDraftUrl] = useState<string | null>(null)
	const [failedImage, setFailedImage] = useState<string | null>(null)
	const icon = appearance?.icon ?? "ingot"
	const savedUrl = appearance?.customIconUrl ?? ""
	const inputUrl = draftUrl ?? savedUrl
	const validUrl = shareableImage(inputUrl)
	let imageUrl: string | null = null
	if (icon === "instance") imageUrl = shareableImage(selectedInstance?.icon)
	if (icon === "custom") imageUrl = shareableImage(savedUrl)
	const presetLoader = selectedInstance?.icon
		?.trim()
		.match(/^(?:preset|loader):(.+)$/)?.[1]
		?.trim()
	const exampleLoader = presetLoader || selectedInstance?.loader || "vanilla"
	const exampleIcon = icon === "instance" ? getLoaderIconAsset(exampleLoader).src : "/ingot.svg"
	const previewImage = imageUrl && failedImage !== imageUrl ? imageUrl : exampleIcon

	const fields = [
		{
			key: "hideInstanceName",
			label: t("settings.network.instanceName", { defaultValue: "Instance name" }),
		},
		{
			key: "hideGameVersion",
			label: t("settings.network.gameVersion", { defaultValue: "Minecraft version" }),
		},
		{
			key: "hideElapsedTime",
			label: t("settings.network.elapsedTime", { defaultValue: "Elapsed time" }),
		},
	] as const

	return (
		<div className="grid min-w-0 gap-3">
			<div
				role="group"
				aria-label={t("settings.network.activityDetails", { defaultValue: "Activity details" })}
				className="grid gap-2"
			>
				<p className="text-xs font-medium text-muted-foreground">
					{t("settings.network.activityDetails", { defaultValue: "Activity details" })}
				</p>
				<div className="-mx-2 flex flex-wrap gap-x-1 gap-y-1">
					{fields.map(({ key, label }) => {
						const visible = !appearance?.[key]
						return (
							<Button
								key={key}
								type="button"
								variant="ghost"
								className="h-auto min-h-8 max-w-full gap-2 px-2 py-1 text-left text-xs whitespace-normal"
								aria-pressed={visible}
								disabled={disabled}
								onClick={() => {
									onChange({ ...appearance, [key]: visible })
								}}
							>
								<span
									aria-hidden="true"
									className="grid size-4 shrink-0 place-items-center rounded-sm border border-muted-foreground/60 text-primary-foreground transition-colors group-aria-pressed/button:border-primary group-aria-pressed/button:bg-primary motion-reduce:transition-none"
								>
									<Check
										strokeWidth={3}
										className="size-3 opacity-0 transition-opacity group-aria-pressed/button:opacity-100 motion-reduce:transition-none"
									/>
								</span>
								{label}
							</Button>
						)
					})}
				</div>
			</div>

			<fieldset disabled={disabled} className="@container min-w-0">
				<legend className="mb-2 text-xs font-medium text-muted-foreground">
					{t("settings.network.activityIcon")}
				</legend>
				<div
					role="radiogroup"
					aria-label={t("settings.network.activityIcon")}
					className="grid grid-cols-1 gap-2 @xl:grid-cols-2 @min-[52rem]:grid-cols-3 @xl:@max-[52rem]:[&>:last-child:nth-child(odd)]:col-span-2"
				>
					{artworkChoices.map((choice) => {
						return (
							<SettingsChoiceCard
								key={choice}
								icon={artworkIcons[choice]}
								title={t(`settings.network.iconChoices.${choice}`)}
								description={t(`settings.network.iconDescriptions.${choice}`)}
								isSelected={icon === choice}
								onSelect={() => {
									onChange({ ...appearance, icon: choice })
								}}
							/>
						)
					})}
				</div>
			</fieldset>
			<AnimatedCollapse show={icon === "custom"}>
				<form
					className="grid gap-1"
					onSubmit={(event) => {
						event.preventDefault()
						if (validUrl) {
							onChange({ ...appearance, customIconUrl: validUrl })
							setDraftUrl(null)
						}
					}}
				>
					<label htmlFor="discord-icon-url" className="text-xs">
						{t("settings.network.imageUrl")}
					</label>
					<div className="flex items-center gap-2">
						<Input
							disabled={disabled}
							id="discord-icon-url"
							type="url"
							value={inputUrl}
							placeholder="https://example.com/icon.png"
							aria-invalid={Boolean(inputUrl && !validUrl)}
							onChange={(event) => {
								setDraftUrl(event.target.value)
							}}
						/>
						<Button
							type="submit"
							size="sm"
							disabled={disabled || !validUrl || validUrl === savedUrl}
						>
							{t("settings.network.applyIcon")}
						</Button>
					</div>
					{inputUrl && !validUrl && (
						<p className="text-xs text-destructive">{t("settings.network.invalidIconUrl")}</p>
					)}
				</form>
			</AnimatedCollapse>
			<figure className="grid w-full min-w-0 gap-2">
				<figcaption className="text-xs font-medium text-muted-foreground">
					{t("settings.network.discordPreview", { defaultValue: "Example activity" })}
				</figcaption>
				<div className="grid min-w-0 gap-3 rounded-xl border border-border bg-muted/35 p-3 font-['Segoe_UI',system-ui,sans-serif]">
					<p className="text-[0.75rem] leading-4 font-semibold">
						{t("settings.network.discordPlaying", { defaultValue: "Playing" })}
					</p>
					<div className="flex min-w-0 items-center gap-3">
						<img
							src={previewImage}
							referrerPolicy="no-referrer"
							onError={() => {
								setFailedImage(imageUrl)
							}}
							alt=""
							className="aspect-square w-[clamp(3.5rem,30%,6.25rem)] shrink-0 object-contain"
						/>
						<div className="grid min-w-0 flex-1 text-[0.75rem] leading-4 font-normal wrap-anywhere text-foreground">
							<p className="text-[0.875rem] leading-4.5 font-semibold">Ingot</p>
							<AnimatedCollapse show={!appearance?.hideInstanceName}>
								<p>
									{t("settings.network.discordExampleInstance", {
										defaultValue: "Fabric 26.2",
									})}
								</p>
							</AnimatedCollapse>
							<AnimatedCollapse show={!appearance?.hideGameVersion}>
								<p>Minecraft 26.2</p>
							</AnimatedCollapse>
							<AnimatedCollapse show={!appearance?.hideElapsedTime}>
								<p className="mt-0.5 flex items-center gap-1 font-mono text-[0.6875rem] text-primary tabular-nums">
									<Gamepad2 aria-hidden="true" className="size-3.5 shrink-0" />
									3:45
								</p>
							</AnimatedCollapse>
						</div>
					</div>
				</div>
			</figure>
		</div>
	)
}

export default DiscordPresenceAppearance
