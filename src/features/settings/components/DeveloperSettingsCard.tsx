import { Code2, RotateCcw } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { isAndroidApp } from "@/shared/lib/platform"
import { useLauncherPrefsStore } from "@/shared/stores/useLauncherPrefsStore"
import { Button } from "@/shared/ui/button"
import { Switch } from "@/shared/ui/switch"

const DeveloperSettingsCard = () => {
	const { t } = useTranslation()
	const isAndroid = isAndroidApp()
	const {
		showDeveloperPages,
		setShowDeveloperPages,
		enableDevContextMenu,
		setEnableDevContextMenu,
		setOnboardingCompleted,
	} = useLauncherPrefsStore(
		useShallow((s) => {
			return {
				showDeveloperPages: s.showDeveloperPages,
				setShowDeveloperPages: s.setShowDeveloperPages,
				enableDevContextMenu: s.enableDevContextMenu,
				setEnableDevContextMenu: s.setEnableDevContextMenu,
				setOnboardingCompleted: s.setOnboardingCompleted,
			}
		}),
	)

	const handleToggleDeveloperPages = () => {
		setShowDeveloperPages(!showDeveloperPages)
	}

	const handleToggleContextMenu = () => {
		setEnableDevContextMenu(!enableDevContextMenu)
	}

	const handleReplayOnboarding = () => {
		setOnboardingCompleted(false)
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading icon={Code2} title={t("settings.developer.title")} />
			</SettingsSectionCard.Header>

			<SettingsSectionCard.Body className="grid gap-3">
				<SettingsSectionCard.Row
					layout="inline"
					title={t("settings.developer.showPagesTitle")}
					description={t("settings.developer.showPagesDescription")}
				>
					<Switch
						checked={showDeveloperPages}
						onCheckedChange={handleToggleDeveloperPages}
						aria-label={t("settings.developer.showPagesTitle")}
					/>
				</SettingsSectionCard.Row>

				{!isAndroid && (
					<SettingsSectionCard.Row
						layout="inline"
						title={t("settings.developer.contextMenuTitle")}
						description={t("settings.developer.contextMenuDescription")}
					>
						<Switch
							checked={enableDevContextMenu}
							onCheckedChange={handleToggleContextMenu}
							aria-label={t("settings.developer.contextMenuTitle")}
						/>
					</SettingsSectionCard.Row>
				)}

				<SettingsSectionCard.Row
					layout="stack"
					title={t("settings.developer.replayOnboardingTitle")}
					description={t("settings.developer.replayOnboardingDescription")}
				>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={handleReplayOnboarding}
						className="w-full shrink-0 cursor-pointer @md:w-auto"
					>
						<RotateCcw className="size-3.5" />
						<span>{t("settings.developer.replayAction")}</span>
					</Button>
				</SettingsSectionCard.Row>
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default DeveloperSettingsCard
