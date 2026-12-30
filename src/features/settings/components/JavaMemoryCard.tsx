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
	getPlatformMaxAllocatableMemoryMb,
	RAM_PRESETS_GB,
	type JavaMemoryRangeValue,
} from "@/features/settings/lib/memoryAllocation"
import { getApiErrorMessage } from "@/shared/api/apiError"
import {
	formatGigabytes,
	formatGigabytesNumber,
	formatRamAllocation,
} from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Slider } from "@/shared/ui/slider"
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
	const { t } = useTranslation()
	const locale = useAppLocale()

	return (
		<div className="flex flex-col gap-1.5 rounded-xl border border-border bg-foreground/3 p-3">
			<div className="flex items-center justify-between gap-2 text-xs">
				<span title={label} className="min-w-0 truncate font-medium text-foreground">
					{label}
				</span>
				<span className="shrink-0 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
					{formatRamAllocation(valueMb, locale, t)}
				</span>
			</div>
			<Slider
				aria-valuetext={formatRamAllocation(valueMb, locale, t)}
				min={256}
				max={maxMb}
				step={256}
				disabled={disabled}
				value={valueMb}
				onValueChange={onChange}
				onCommit={onCommit}
				aria-label={label}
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
	const locale = useAppLocale()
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
								{formatGigabytes(presetGb, locale, { maximumFractionDigits: 0 }, t)}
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
	const locale = useAppLocale()
	const isAndroid = isAndroidApp()
	const systemMemoryQuery = useSystemMemory()
	const memorySettingsQuery = useMemorySettings()
	const updateMemorySettings = useSetMemorySettings()
	const [draftRange, setDraftRange] = useState<JavaMemoryRangeValue | null>(null)

	const maxSystemRamMb = getPlatformMaxAllocatableMemoryMb(
		systemMemoryQuery.data?.totalMb ?? 0,
		isAndroid,
	)
	const isMemoryReady = memorySettingsQuery.data !== undefined && maxSystemRamMb > 0
	const isLoading = systemMemoryQuery.isPending || memorySettingsQuery.isPending
	const isError = systemMemoryQuery.isError || memorySettingsQuery.isError || maxSystemRamMb === 0
	const defaultRange = isAndroid
		? { minRamMb: 512, maxRamMb: Math.min(2048, maxSystemRamMb || 2048) }
		: { minRamMb: 2048, maxRamMb: 4096 }
	const rangeValue =
		draftRange ??
		(memorySettingsQuery.data && maxSystemRamMb > 0
			? clampMemoryRange(memorySettingsQuery.data, maxSystemRamMb)
			: defaultRange)
	const title = t("onboarding.gameplay.ramLabel")
	const allocatedBadge = isMemoryReady
		? formatGigabytes(rangeValue.maxRamMb / 1024, locale, { maximumFractionDigits: 2 }, t)
		: t("common.notAvailableShort")
	const description = isAndroid ? t("settings.java.androidJavaDescription") : undefined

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
				toast.error(t("settings.java.memorySaveError"), {
					description: getApiErrorMessage(error, t("settings.java.memorySaveError")),
				})
			},
		})
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header
				className={cn(
					"flex-row justify-between gap-2",
					description ? "items-start" : "items-center",
				)}
			>
				<SettingsSectionCard.Heading icon={Cpu} title={title} description={description} />
				<span
					className={cn(
						"shrink-0 rounded-md bg-primary/15 px-2 py-0.5 font-mono text-xs font-semibold whitespace-nowrap text-primary tabular-nums",
						description && "mt-1",
					)}
				>
					{allocatedBadge}
				</span>
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body>
				{isLoading ? (
					<div role="status" className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
						<Loader2 className="size-3.5 animate-spin" />
						<span>{t("common.loading")}</span>
					</div>
				) : isError || !isMemoryReady ? (
					<p role="alert" className="py-2 text-xs text-destructive">
						{t("settings.java.memoryUnavailable")}
					</p>
				) : (
					<>
						<p className="mb-3 text-[11px] text-muted-foreground">
							{t("settings.java.deviceRamSummary", {
								deviceGb: formatGigabytesNumber(systemMemoryQuery.data?.totalMb ?? 0, locale),
								maxGb: formatGigabytesNumber(maxSystemRamMb, locale),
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
