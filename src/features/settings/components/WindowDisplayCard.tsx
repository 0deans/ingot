import { Maximize2, Monitor } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import WindowResolutionControl from "@/features/settings/components/WindowResolutionControl"
import { useLauncherPrefsStore, type WindowPrefs } from "@/shared/stores/useLauncherPrefsStore"
import { Switch } from "@/shared/ui/switch"

export interface WindowDisplayControlsProps {
	value: WindowPrefs
	onChange: (next: WindowPrefs) => void
	disabled?: boolean
}

export interface WindowDisplayCardProps {
	value?: WindowPrefs
	onChange?: (next: WindowPrefs) => void
	disabled?: boolean
}

export const WindowDisplayControls = ({
	value,
	onChange,
	disabled = false,
}: WindowDisplayControlsProps) => {
	const { t } = useTranslation()

	const handleToggleFullscreen = () => {
		onChange({
			...value,
			fullscreen: !value.fullscreen,
		})
	}

	const handleResolutionChange = (width: number, height: number) => {
		onChange({
			...value,
			width,
			height,
		})
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-foreground/3 px-3.5 py-2.5">
				<div className="flex min-w-0 flex-1 items-center gap-3">
					<div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-foreground/5 text-primary">
						<Maximize2 className="size-4" />
					</div>
					<div className="min-w-0">
						<p className="text-[12.5px] font-medium text-foreground">
							{t("settings.general.window.fullscreenTitle")}
						</p>
						<p className="text-[11px] leading-relaxed text-muted-foreground">
							{t("settings.general.window.fullscreenDescription")}
						</p>
					</div>
				</div>

				<Switch
					checked={value.fullscreen}
					disabled={disabled}
					onCheckedChange={handleToggleFullscreen}
					aria-label={t("settings.general.window.fullscreenTitle")}
				/>
			</div>

			<WindowResolutionControl
				width={value.width}
				height={value.height}
				disabled={disabled}
				onResolutionChange={handleResolutionChange}
			/>
		</div>
	)
}

const WindowDisplayCard = ({ value, onChange, disabled = false }: WindowDisplayCardProps) => {
	const { t } = useTranslation()
	const { storedSettings, setStoredSettings } = useLauncherPrefsStore(
		useShallow((s) => {
			return {
				storedSettings: s.windowSettings,
				setStoredSettings: s.setWindowSettings,
			}
		}),
	)

	const windowSettings = value ?? storedSettings
	const updateWindowSettings = onChange ?? setStoredSettings

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={Monitor}
					title={t("settings.general.window.title")}
					description={t("settings.general.window.description")}
				/>
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body>
				<WindowDisplayControls
					value={windowSettings}
					onChange={updateWindowSettings}
					disabled={disabled}
				/>
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default WindowDisplayCard
