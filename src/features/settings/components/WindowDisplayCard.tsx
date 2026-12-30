import { Maximize2, Monitor } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useSetWindowSettings, useWindowSettings } from "@/features/settings/api/settingsApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import WindowResolutionControl from "@/features/settings/components/WindowResolutionControl"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { DEFAULT_WINDOW_PREFS, type WindowPrefs } from "@/shared/stores/useLauncherPrefsStore"
import { Button } from "@/shared/ui/button"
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
			<div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1.5 rounded-xl border border-border bg-foreground/3 px-3 py-2.5 @sm:gap-x-3 @sm:gap-y-0.5 @sm:px-3.5">
				<div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-foreground/5 text-primary @sm:row-span-2">
					<Maximize2 className="size-4" />
				</div>
				<p className="min-w-0 text-[12.5px] font-medium text-foreground">
					{t("settings.general.window.fullscreenTitle")}
				</p>
				<div className="shrink-0 @sm:row-span-2">
					<Switch
						checked={value.fullscreen}
						disabled={disabled}
						onCheckedChange={handleToggleFullscreen}
						aria-label={t("settings.general.window.fullscreenTitle")}
					/>
				</div>
				<p className="col-span-3 text-[11px] leading-relaxed text-muted-foreground @sm:col-span-1 @sm:col-start-2">
					{t("settings.general.window.fullscreenDescription")}
				</p>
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

interface GlobalWindowDisplayCardProps {
	disabled: boolean
}

const GlobalWindowDisplayCard = ({ disabled }: GlobalWindowDisplayCardProps) => {
	const { t } = useTranslation()
	const windowQuery = useWindowSettings()
	const updateWindow = useSetWindowSettings()

	const windowSettings = windowQuery.data ?? DEFAULT_WINDOW_PREFS
	const controlsDisabled =
		disabled || windowQuery.isPending || windowQuery.isError || updateWindow.isPending
	const activeError = updateWindow.error ?? windowQuery.error

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={Monitor}
					title={t("settings.general.window.title")}
					description={t("settings.general.window.description")}
				/>
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body className="flex flex-col gap-3">
				<WindowDisplayControls
					value={windowSettings}
					onChange={(next) => {
						updateWindow.mutate(next)
					}}
					disabled={controlsDisabled}
				/>
				{activeError ? (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{getApiErrorMessage(activeError, t("common.unknownError"))}
						</p>
						{windowQuery.isError ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								onClick={() => {
									void windowQuery.refetch()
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

const WindowDisplayCard = ({ value, onChange, disabled = false }: WindowDisplayCardProps) => {
	const { t } = useTranslation()

	if (value === undefined || onChange === undefined) {
		return <GlobalWindowDisplayCard disabled={disabled} />
	}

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
				<WindowDisplayControls value={value} onChange={onChange} disabled={disabled} />
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default WindowDisplayCard
