import { AppWindow, Layers, Minimize2, Power, type LucideIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useLauncherBehavior, useSetLauncherBehavior } from "@/features/settings/api/settingsApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { type LauncherBehavior } from "@/shared/stores/useLauncherPrefsStore"
import { Button } from "@/shared/ui/button"
import SettingsChoiceCard from "./SettingsChoiceCard"

interface BehaviorOptionDef {
	id: LauncherBehavior
	icon: LucideIcon
	titleKey:
		| "settings.general.behavior.options.keepOpen.title"
		| "settings.general.behavior.options.hideToTray.title"
		| "settings.general.behavior.options.close.title"
	descriptionKey:
		| "settings.general.behavior.options.keepOpen.description"
		| "settings.general.behavior.options.hideToTray.description"
		| "settings.general.behavior.options.close.description"
}

const BEHAVIOR_OPTIONS: readonly BehaviorOptionDef[] = [
	{
		id: "keepOpen",
		icon: AppWindow,
		titleKey: "settings.general.behavior.options.keepOpen.title",
		descriptionKey: "settings.general.behavior.options.keepOpen.description",
	},
	{
		id: "hideToTray",
		icon: Minimize2,
		titleKey: "settings.general.behavior.options.hideToTray.title",
		descriptionKey: "settings.general.behavior.options.hideToTray.description",
	},
	{
		id: "close",
		icon: Power,
		titleKey: "settings.general.behavior.options.close.title",
		descriptionKey: "settings.general.behavior.options.close.description",
	},
]

const LauncherBehaviorCard = () => {
	const { t } = useTranslation()
	const behaviorQuery = useLauncherBehavior()
	const updateBehavior = useSetLauncherBehavior()

	const launcherBehavior = behaviorQuery.data ?? "keepOpen"
	const isDisabled = behaviorQuery.isPending || behaviorQuery.isError || updateBehavior.isPending
	const activeError = updateBehavior.error ?? behaviorQuery.error

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={Layers}
					title={t("settings.general.behavior.title")}
					description={t("settings.general.behavior.description")}
				/>
			</SettingsSectionCard.Header>

			<SettingsSectionCard.Body className="flex flex-col gap-3">
				<div
					role="radiogroup"
					aria-label={t("settings.general.behavior.title")}
					className="grid grid-cols-1 gap-2.5 @lg:grid-cols-3"
				>
					{BEHAVIOR_OPTIONS.map((option) => {
						const Icon = option.icon
						const isSelected = launcherBehavior === option.id

						return (
							<SettingsChoiceCard
								key={option.id}
								icon={Icon}
								title={t(option.titleKey)}
								description={t(option.descriptionKey)}
								isSelected={isSelected}
								disabled={isDisabled}
								onSelect={() => {
									if (isDisabled || isSelected) {
										return
									}
									updateBehavior.mutate(option.id)
								}}
							/>
						)
					})}
				</div>

				{activeError ? (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{getApiErrorMessage(activeError, t("common.unknownError"))}
						</p>
						{behaviorQuery.isError ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								onClick={() => {
									void behaviorQuery.refetch()
								}}
							>
								{t("common.retry")}
							</Button>
						) : null}
					</div>
				) : null}
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default LauncherBehaviorCard
