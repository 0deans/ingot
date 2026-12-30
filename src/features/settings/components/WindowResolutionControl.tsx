import { RotateCcw } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { DEFAULT_WINDOW_PREFS } from "@/shared/stores/useLauncherPrefsStore"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"

type ResolutionPresetTagKey =
	| "settings.general.window.resolutionPresets.ratio4x3"
	| "settings.general.window.resolutionPresets.hd720"
	| "settings.general.window.resolutionPresets.fhd1080"
	| "settings.general.window.resolutionPresets.qhd1440"

interface ResolutionPreset {
	width: number
	height: number
	tagKey?: ResolutionPresetTagKey
	isDefault?: boolean
}

const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
	{ width: 854, height: 480, isDefault: true },
	{ width: 1024, height: 768, tagKey: "settings.general.window.resolutionPresets.ratio4x3" },
	{ width: 1280, height: 720, tagKey: "settings.general.window.resolutionPresets.hd720" },
	{ width: 1920, height: 1080, tagKey: "settings.general.window.resolutionPresets.fhd1080" },
	{ width: 2560, height: 1440, tagKey: "settings.general.window.resolutionPresets.qhd1440" },
]

const MIN_WIDTH = 320
const MAX_WIDTH = 7680
const MIN_HEIGHT = 240
const MAX_HEIGHT = 4320

const clampDimension = (raw: string, min: number, max: number, fallback: number): number => {
	const parsed = Number.parseInt(raw, 10)
	if (!Number.isFinite(parsed)) {
		return fallback
	}
	return Math.min(max, Math.max(min, parsed))
}

interface DimensionInputProps {
	label: string
	value: string
	min: number
	max: number
	disabled: boolean
	ariaLabel: string
	onChange: (next: string) => void
	onCommit: () => void
}

const DimensionInput = ({
	label,
	value,
	min,
	max,
	disabled,
	ariaLabel,
	onChange,
	onCommit,
}: DimensionInputProps) => {
	return (
		<label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
			<span>{label}</span>
			<Input
				type="number"
				min={min}
				max={max}
				disabled={disabled}
				value={value}
				aria-label={ariaLabel}
				onChange={(event) => {
					onChange(event.target.value)
				}}
				onBlur={onCommit}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault()
						onCommit()
					}
				}}
				className="w-18 [appearance:textfield] rounded-md text-center font-mono text-[12px] font-medium sm:w-20 md:text-[12px] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
			/>
		</label>
	)
}

interface WindowResolutionControlProps {
	width: number
	height: number
	disabled: boolean
	onResolutionChange: (width: number, height: number) => void
}

const WindowResolutionControl = ({
	width,
	height,
	disabled,
	onResolutionChange,
}: WindowResolutionControlProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const [prevWidth, setPrevWidth] = useState(width)
	const [prevHeight, setPrevHeight] = useState(height)
	const [draftWidth, setDraftWidth] = useState<string | null>(null)
	const [draftHeight, setDraftHeight] = useState<string | null>(null)

	if (prevWidth !== width) {
		setPrevWidth(width)
		if (draftWidth !== null) {
			setDraftWidth(null)
		}
	}

	if (prevHeight !== height) {
		setPrevHeight(height)
		if (draftHeight !== null) {
			setDraftHeight(null)
		}
	}

	const widthInput = draftWidth ?? String(width)
	const heightInput = draftHeight ?? String(height)
	const isDefaultResolution =
		width === DEFAULT_WINDOW_PREFS.width && height === DEFAULT_WINDOW_PREFS.height

	const commitDimensions = (nextWidthRaw: string, nextHeightRaw: string) => {
		const nextWidth = clampDimension(nextWidthRaw, MIN_WIDTH, MAX_WIDTH, width)
		const nextHeight = clampDimension(nextHeightRaw, MIN_HEIGHT, MAX_HEIGHT, height)
		setDraftWidth(null)
		setDraftHeight(null)
		if (nextWidth !== width || nextHeight !== height) {
			onResolutionChange(nextWidth, nextHeight)
		}
	}

	const handleSelectPreset = (preset: ResolutionPreset) => {
		setDraftWidth(null)
		setDraftHeight(null)
		onResolutionChange(preset.width, preset.height)
	}

	const handleResetResolution = () => {
		setDraftWidth(null)
		setDraftHeight(null)
		onResolutionChange(DEFAULT_WINDOW_PREFS.width, DEFAULT_WINDOW_PREFS.height)
	}

	return (
		<div className="flex flex-col gap-3 rounded-xl border border-border bg-foreground/3 p-3.5">
			<div className="flex flex-col gap-3 @lg:flex-row @lg:items-center @lg:justify-between">
				<div className="min-w-0 flex-1">
					<p className="text-[12.5px] font-medium text-foreground">
						{t("settings.general.window.resolutionTitle")}
					</p>
					<p className="text-[11px] leading-relaxed text-muted-foreground">
						{t("settings.general.window.resolutionDescription")}
					</p>
				</div>

				<div className="flex flex-nowrap items-center gap-2">
					<div className="flex items-center gap-1.5">
						<DimensionInput
							label={t("settings.general.window.widthShort")}
							value={widthInput}
							min={MIN_WIDTH}
							max={MAX_WIDTH}
							disabled={disabled}
							ariaLabel={t("settings.general.window.widthAriaLabel")}
							onChange={setDraftWidth}
							onCommit={() => {
								commitDimensions(widthInput, heightInput)
							}}
						/>

						<span className="text-[11px] text-muted-foreground">×</span>

						<DimensionInput
							label={t("settings.general.window.heightShort")}
							value={heightInput}
							min={MIN_HEIGHT}
							max={MAX_HEIGHT}
							disabled={disabled}
							ariaLabel={t("settings.general.window.heightAriaLabel")}
							onChange={setDraftHeight}
							onCommit={() => {
								commitDimensions(widthInput, heightInput)
							}}
						/>
					</div>

					<Button
						type="button"
						variant="outline"
						size="icon"
						disabled={disabled || isDefaultResolution}
						onClick={handleResetResolution}
						aria-label={t("settings.general.window.resetAriaLabel")}
						title={t("settings.general.window.resetAriaLabel")}
						className="shrink-0 cursor-pointer rounded-md"
					>
						<RotateCcw className="size-3.5" />
					</Button>
				</div>
			</div>

			<div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
				<span className="text-[11px] font-medium text-muted-foreground">
					{t("settings.general.window.presetsLabel")}
				</span>

				<div className="grid grid-cols-2 gap-2 @md:grid-cols-3 @2xl:grid-cols-5">
					{RESOLUTION_PRESETS.map((preset) => {
						const isSelected = width === preset.width && height === preset.height
						let tagLabel: string | null = null
						if (preset.isDefault) {
							tagLabel = t("settings.general.window.presetDefault")
						} else if (preset.tagKey) {
							tagLabel = t(preset.tagKey)
						}

						return (
							<button
								key={`${preset.width}x${preset.height}`}
								type="button"
								disabled={disabled}
								onClick={() => {
									handleSelectPreset(preset)
								}}
								className={cn(
									"flex cursor-pointer flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors last:col-span-2 disabled:cursor-not-allowed disabled:opacity-50 @md:last:col-span-1",
									isSelected
										? "border-primary/50 bg-primary/12 text-foreground"
										: "border-border bg-foreground/4 text-foreground/85 hover:bg-foreground/8",
								)}
							>
								<span className="font-mono text-[12px] font-semibold">
									{t("settings.general.window.dimensionsPair", {
										width: formatNumber(preset.width, locale, { useGrouping: false }),
										height: formatNumber(preset.height, locale, { useGrouping: false }),
									})}
								</span>
								{tagLabel ? (
									<span
										className={cn(
											"text-[10.5px]",
											isSelected ? "text-primary" : "text-muted-foreground",
										)}
									>
										{tagLabel}
									</span>
								) : null}
							</button>
						)
					})}
				</div>
			</div>
		</div>
	)
}

export default WindowResolutionControl
