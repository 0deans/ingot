import { Cpu, Loader2 } from "lucide-react"
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
	useMemorySettings,
	useSetMemorySettings,
	useSystemMemory,
} from "@/features/settings/api/settingsApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import {
	clampMemoryRange,
	formatRamGb,
	getMaxAllocatableMemoryMb,
	RAM_PRESETS_GB,
	type JavaMemoryRangeValue,
} from "@/features/settings/lib/memoryAllocation"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

export interface JavaMemoryRangeControlsProps {
	rangeValue: JavaMemoryRangeValue
	maxSystemRamMb: number
	onRangeChange: (next: JavaMemoryRangeValue) => void
	onRangeCommit?: (next: JavaMemoryRangeValue) => void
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
	onCommit: () => void
}

const MemoryRangeSlider = ({
	label,
	valueMb,
	maxMb,
	disabled,
	onChange,
	onCommit,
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
				onPointerUp={onCommit}
				onKeyUp={onCommit}
				aria-label={label}
				className="w-full accent-primary"
			/>
		</div>
	)
}

export const JavaMemoryRangeControls = ({
	rangeValue,
	maxSystemRamMb,
	onRangeChange,
	onRangeCommit,
	customJvmArgsText,
	disabled = false,
}: JavaMemoryRangeControlsProps) => {
	const { t } = useTranslation()
	const latestRangeRef = useRef(rangeValue)

	const safeMaxSystem = Math.max(256, maxSystemRamMb)
	const clampedRange = clampMemoryRange(rangeValue, safeMaxSystem)
	const currentMin = clampedRange.minRamMb
	const currentMax = clampedRange.maxRamMb
	const availablePresets = RAM_PRESETS_GB.filter((gb) => {
		return gb * 1024 <= safeMaxSystem
	})

	const commitLatestRange = () => {
		onRangeCommit?.(latestRangeRef.current)
	}

	const handleMinChange = (nextMinRaw: number) => {
		const clampedMin = Math.max(256, Math.min(safeMaxSystem, nextMinRaw))
		const nextRange = {
			minRamMb: clampedMin,
			maxRamMb: Math.max(clampedMin, currentMax),
		}
		latestRangeRef.current = nextRange
		onRangeChange(nextRange)
	}

	const handleMaxChange = (nextMaxRaw: number) => {
		const clampedMax = Math.max(256, Math.min(safeMaxSystem, nextMaxRaw))
		const nextRange = {
			minRamMb: Math.min(currentMin, clampedMax),
			maxRamMb: clampedMax,
		}
		latestRangeRef.current = nextRange
		onRangeChange(nextRange)
	}

	const handlePresetGb = (gb: number) => {
		const maxRamMb = gb * 1024
		const minRamMb = Math.max(512, Math.floor(maxRamMb / 2))
		const nextRange = { minRamMb, maxRamMb }
		latestRangeRef.current = nextRange
		onRangeChange(nextRange)
		onRangeCommit?.(nextRange)
	}

	const extraArgs = customJvmArgsText?.trim() ? customJvmArgsText.trim().split(/\s+/) : []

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
					onCommit={commitLatestRange}
				/>
				<MemoryRangeSlider
					label={t("instanceSettings.memory.maxRam")}
					valueMb={currentMax}
					maxMb={safeMaxSystem}
					disabled={disabled}
					onChange={handleMaxChange}
					onCommit={commitLatestRange}
				/>
			</div>

			<div className="rounded-xl border border-border bg-foreground/4 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
				<code className="block break-all">-Xms{currentMin}M</code>
				<code className="block break-all">-Xmx{currentMax}M</code>
				{extraArgs.map((argument) => {
					return (
						<code key={argument} className="block break-all">
							{argument}
						</code>
					)
				})}
			</div>
		</div>
	)
}

const JavaMemoryCard = ({ disabled = false }: JavaMemoryCardProps) => {
	const { t } = useTranslation()
	const isAndroid = isAndroidApp()
	const systemMemoryQuery = useSystemMemory()
	const memorySettingsQuery = useMemorySettings(!isAndroid)
	const updateMemorySettings = useSetMemorySettings()
	const [draftRange, setDraftRange] = useState<JavaMemoryRangeValue | null>(null)

	const maxSystemRamMb = getMaxAllocatableMemoryMb(systemMemoryQuery.data?.totalMb ?? 0)
	const isMemoryReady = (isAndroid || memorySettingsQuery.data !== undefined) && maxSystemRamMb > 0
	const isLoading = systemMemoryQuery.isPending || (!isAndroid && memorySettingsQuery.isPending)
	const isError =
		systemMemoryQuery.isError || (!isAndroid && memorySettingsQuery.isError) || maxSystemRamMb === 0
	const rangeValue =
		draftRange ??
		(memorySettingsQuery.data && maxSystemRamMb > 0
			? clampMemoryRange(memorySettingsQuery.data, maxSystemRamMb)
			: { minRamMb: 2048, maxRamMb: 4096 })
	const title = isAndroid
		? t("settings.java.androidTitle", { defaultValue: "Device Memory" })
		: t("settings.java.title", {
				ramGb: isMemoryReady ? formatRamGb(rangeValue.maxRamMb) : "—",
			})
	const description = isAndroid
		? t("settings.java.androidManagedDescription", {
				defaultValue: "Horizon Android manages game memory automatically.",
			})
		: undefined

	const handleRangeCommit = (nextRange: JavaMemoryRangeValue) => {
		if (!isMemoryReady || disabled) {
			return
		}

		updateMemorySettings.mutate(nextRange, {
			onSuccess: () => {
				setDraftRange(null)
			},
			onError: (error) => {
				setDraftRange(null)
				toast.error(
					t("settings.java.memorySaveError", { defaultValue: "Could not save memory settings." }),
					{
						description: String(error),
					},
				)
			},
		})
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading icon={Cpu} title={title} description={description} />
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body>
				{isLoading ? (
					<div role="status" className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
						<Loader2 className="size-3.5 animate-spin" />
						<span>{t("common.loading")}</span>
					</div>
				) : isError || !isMemoryReady ? (
					<p role="alert" className="py-2 text-xs text-destructive">
						{t("settings.java.memoryUnavailable", {
							defaultValue: "Could not detect device memory. Memory settings are unavailable.",
						})}
					</p>
				) : isAndroid ? (
					<div className="flex flex-col gap-1 rounded-xl border border-border bg-foreground/3 p-3 text-xs">
						<p className="font-medium text-foreground">
							{t("settings.java.deviceRamLabel", { defaultValue: "Detected device RAM" })}:{" "}
							{formatRamGb(systemMemoryQuery.data?.totalMb ?? 0)} GB
						</p>
						<p className="text-muted-foreground">
							{t("settings.java.androidManagedDescription", {
								defaultValue: "Horizon Android manages game memory automatically.",
							})}
						</p>
					</div>
				) : (
					<>
						<p className="mb-3 text-[11px] text-muted-foreground">
							{t("settings.java.deviceRamSummary", {
								deviceGb: formatRamGb(systemMemoryQuery.data?.totalMb ?? 0),
								maxGb: formatRamGb(maxSystemRamMb),
								defaultValue:
									"Detected {{deviceGb}} GB device RAM. Up to {{maxGb}} GB can be assigned to Java.",
							})}
						</p>
						<JavaMemoryRangeControls
							rangeValue={rangeValue}
							maxSystemRamMb={maxSystemRamMb}
							disabled={disabled || updateMemorySettings.isPending}
							onRangeChange={setDraftRange}
							onRangeCommit={handleRangeCommit}
						/>
					</>
				)}
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default JavaMemoryCard
