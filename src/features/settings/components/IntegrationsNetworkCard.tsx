import { Sliders } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { AssetWorkers } from "@/bindings"
import {
	useIntegrationPreferences,
	useSetIntegrationPreferences,
} from "@/features/settings/api/settingsApi"
import DiscordPresenceAppearance from "@/features/settings/components/DiscordPresenceAppearance"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { Button } from "@/shared/ui/button"
import { Switch } from "@/shared/ui/switch"

const WORKER_OPTIONS: Record<AssetWorkers, number> = { four: 4, eight: 8, twelve: 12 }
const WORKER_PRESETS: AssetWorkers[] = ["four", "eight", "twelve"]

const IntegrationsNetworkCard = () => {
	const { t } = useTranslation()
	const preferences = useIntegrationPreferences()
	const update = useSetIntegrationPreferences()

	const settings = preferences.data?.settings
	const presenceEnabled = settings?.discordPresence ?? false

	const busy = update.isPending
	const error = update.error ?? preferences.error
	let discordDescription = t("settings.network.discordDescription")
	if (preferences.data && !preferences.data.discordSupported) {
		discordDescription = t("settings.network.discordDesktopOnly", {
			defaultValue: "Discord presence is available in the desktop launcher.",
		})
	} else if (preferences.data && !preferences.data.discordConfigured) {
		discordDescription = t("settings.network.discordUnavailable", {
			defaultValue: "Discord presence is unavailable in this build.",
		})
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading icon={Sliders} title={t("settings.network.title")} />
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body className="grid gap-3">
				<SettingsSectionCard.Row
					title={t("settings.network.discordTitle")}
					description={discordDescription}
					footer={
						settings &&
						preferences.data?.discordConfigured && (
							<AnimatedCollapse show={presenceEnabled} innerClassName="pt-3">
								<DiscordPresenceAppearance
									appearance={settings.discordAppearance}
									disabled={busy}
									onChange={(discordAppearance) => {
										update.mutate({ ...settings, discordAppearance })
									}}
								/>
							</AnimatedCollapse>
						)
					}
				>
					<Switch
						checked={presenceEnabled}
						disabled={
							!settings ||
							busy ||
							!preferences.data?.discordSupported ||
							(!preferences.data.discordConfigured && !presenceEnabled)
						}
						onCheckedChange={(discordPresence) => {
							if (settings) {
								update.mutate({ ...settings, discordPresence })
							}
						}}
						aria-label={t("settings.network.discordTitle")}
					/>
				</SettingsSectionCard.Row>
				<SettingsSectionCard.Row
					title={t("settings.network.workersTitle")}
					description={t("settings.network.workersDescription")}
				>
					<div className="flex shrink-0 items-center gap-1.5">
						{WORKER_PRESETS.map((preset) => {
							const isSelected = settings?.assetWorkers === preset
							return (
								<Button
									key={preset}
									type="button"
									variant={isSelected ? "default" : "secondary"}
									size="xs"
									aria-pressed={isSelected}
									disabled={!settings || busy}
									onClick={() => {
										if (settings && !isSelected) {
											update.mutate({ ...settings, assetWorkers: preset })
										}
									}}
									className="cursor-pointer rounded-md px-2.5 text-[11px] font-semibold"
								>
									{WORKER_OPTIONS[preset]}
								</Button>
							)
						})}
					</div>
				</SettingsSectionCard.Row>
				{error && (
					<div className="flex flex-wrap items-center gap-2">
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{getApiErrorMessage(
								error,
								t("settings.network.preferencesFailed", {
									defaultValue: "Could not update integration settings.",
								}),
							)}
						</p>
						{preferences.isError && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => {
									void preferences.refetch()
								}}
							>
								{t("common.retry")}
							</Button>
						)}
					</div>
				)}
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default IntegrationsNetworkCard
