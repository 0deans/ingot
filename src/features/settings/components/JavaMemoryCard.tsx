import { Cpu } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { cn } from "@/shared/lib/utils"
import { useLauncherPrefsStore } from "@/shared/stores/useLauncherPrefsStore"
import { Button } from "@/shared/ui/button"

const RAM_PRESETS = [4, 6, 8, 12, 16]

export interface JavaMemoryRangeValue {
	minRamMb: number
	maxRamMb: number
}

export interface JavaMemoryRangeControlsProps {
	rangeValue: JavaMemoryRangeValue
	maxSystemRamMb?: number
	onRangeChange: (next: JavaMemoryRangeValue) => void
	customJvmArgsText?: string
	disabled?: boolean
}

export interface JavaMemoryCardProps {
	disabled?: boolean
}

const formatRamLabel = (mb: number): string => {
	if (mb >= 1024 && mb % 1024 === 0) {
		return `${mb / 1024} GB (${mb} MB)`
	}
	return `${(mb / 1024).toFixed(1)} GB (${mb} MB)`
}

interface MemoryRangeSliderProps {
	label: string
	valueMb: number
	maxMb: number
	disabled: boolean
	onChange: (nextMb: number) => void
}

const MemoryRangeSlider = ({
	label,
	valueMb,
	maxMb,
	disabled,
	onChange,
}: MemoryRangeSliderProps) => {
	return (
		<div className="flex flex-col gap-1.5 rounded-xl border border-border bg-foreground/3 p-3">
			<div className="flex items-center justify-between text-xs">
				<span className="font-medium text-foreground">{label}</span>
				<span className="font-mono text-[11px] text-muted-foreground">
					{formatRamLabel(valueMb)}
				</span>
			</div>
			<input
				type="range"
				min={256}
				max={maxMb}
				step={256}
				disabled={disabled}
				value={valueMb}
				onChange={(event) => {
					onChange(Number(event.target.value))
				}}
				aria-label={label}
				className="w-full accent-primary"
			/>
		</div>
	)
}

export const JavaMemoryRangeControls = ({
	rangeValue,
	maxSystemRamMb = 16384,
	onRangeChange,
	customJvmArgsText,
	disabled = false,
}: JavaMemoryRangeControlsProps) => {
	const { t } = useTranslation()

	const safeMaxSystem = Math.max(1024, maxSystemRamMb)
	const currentMin = Math.min(rangeValue.minRamMb, rangeValue.maxRamMb)
	const currentMax = Math.max(rangeValue.minRamMb, rangeValue.maxRamMb)
	const availablePresets = RAM_PRESETS.filter((gb) => {
		return gb * 1024 <= safeMaxSystem
	})

	const handleMinChange = (nextMinRaw: number) => {
		const clampedMin = Math.max(256, Math.min(safeMaxSystem, nextMinRaw))
		onRangeChange({
			minRamMb: clampedMin,
			maxRamMb: Math.max(clampedMin, currentMax),
		})
	}

	const handleMaxChange = (nextMaxRaw: number) => {
		const clampedMax = Math.max(256, Math.min(safeMaxSystem, nextMaxRaw))
		onRangeChange({
			minRamMb: Math.min(currentMin, clampedMax),
			maxRamMb: clampedMax,
		})
	}

	const handlePresetGb = (gb: number) => {
		const maxMb = gb * 1024
		const minMb = Math.max(512, Math.floor(maxMb / 2))
		onRangeChange({ minRamMb: minMb, maxRamMb: maxMb })
	}

	const extraArgs = customJvmArgsText?.trim() ? ` ${customJvmArgsText.trim()}` : ""

	return (
		<div className="flex flex-col gap-4">
			{availablePresets.length > 0 ? (
				<div className="flex flex-wrap gap-2">
					{availablePresets.map((presetGb) => {
						const isSelected = currentMax === presetGb * 1024
						return (
							<Button
								key={presetGb}
								type="button"
								variant="outline"
								size="sm"
								disabled={disabled}
								onClick={() => {
									handlePresetGb(presetGb)
								}}
								className={cn(
									"h-8 rounded-lg text-xs",
									isSelected
										? "border-primary/45 bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary"
										: "bg-foreground/5 text-foreground/80 hover:bg-foreground/10",
								)}
							>
								{presetGb} GB
							</Button>
						)
					})}
				</div>
			) : null}

			<div className="grid grid-cols-1 gap-4 @xl:grid-cols-2">
				<MemoryRangeSlider
					label={t("instanceSettings.memory.minRam")}
					valueMb={currentMin}
					maxMb={safeMaxSystem}
					disabled={disabled}
					onChange={handleMinChange}
				/>
				<MemoryRangeSlider
					label={t("instanceSettings.memory.maxRam")}
					valueMb={currentMax}
					maxMb={safeMaxSystem}
					disabled={disabled}
					onChange={handleMaxChange}
				/>
			</div>

			<div className="rounded-xl border border-border bg-foreground/4 p-3 font-mono text-[11px] leading-relaxed wrap-break-word text-muted-foreground">
				-Xms{currentMin}M -Xmx{currentMax}M{extraArgs}
			</div>
		</div>
	)
}

const JavaMemoryCard = ({ disabled = false }: JavaMemoryCardProps) => {
	const { t } = useTranslation()
	const { ramGb, setRamGb } = useLauncherPrefsStore(
		useShallow((s) => {
			return {
				ramGb: s.ramGb,
				setRamGb: s.setRamGb,
			}
		}),
	)

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading icon={Cpu} title={t("settings.java.title", { ramGb })} />
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body>
				<div className="flex flex-col gap-4">
					<input
						type="range"
						min={2}
						max={32}
						step={1}
						value={ramGb}
						disabled={disabled}
						onChange={(event) => {
							setRamGb(Number(event.target.value))
						}}
						aria-label={t("settings.java.sliderAriaLabel")}
						className="w-full accent-primary"
					/>

					<div className="flex flex-wrap gap-2">
						{RAM_PRESETS.map((preset) => {
							const isSelected = ramGb === preset
							return (
								<Button
									key={preset}
									type="button"
									variant="outline"
									size="sm"
									disabled={disabled}
									onClick={() => {
										setRamGb(preset)
									}}
									className={cn(
										"cursor-pointer rounded-md text-[12px]",
										isSelected
											? "border-primary/45 bg-primary/18 text-primary hover:bg-primary/22 hover:text-primary"
											: "bg-foreground/5 text-foreground/80 hover:bg-foreground/10",
									)}
								>
									{preset} GB
								</Button>
							)
						})}
					</div>

					<div className="rounded-xl border border-border bg-foreground/4 p-3 font-mono text-[11px] leading-relaxed wrap-break-word text-muted-foreground">
						-XX:+UseG1GC -XX:+UnlockExperimentalVMOptions -Xms{Math.max(1, Math.floor(ramGb / 2))}G
						-Xmx{ramGb}G
					</div>
				</div>
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default JavaMemoryCard
