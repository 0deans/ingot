import { Cpu, Loader2, SlidersHorizontal } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import OnboardingStepIntro from "@/features/onboarding/components/OnboardingStepIntro"
import SelectionCheckBadge from "@/features/onboarding/components/SelectionCheckBadge"
import { ONBOARDING_BEHAVIORS } from "@/features/onboarding/onboardingSteps"
import {
	useLauncherBehavior,
	useMemorySettings,
	useSetLauncherBehavior,
	useSetMemorySettings,
	useSystemMemory,
} from "@/features/settings/api/settingsApi"
import {
	clampMemoryRange,
	formatRamGb,
	getMaxAllocatableMemoryMb,
	RAM_PRESETS_GB,
	type JavaMemoryRangeValue,
} from "@/features/settings/lib/memoryAllocation"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface GameplayStepProps {
	isMobile: boolean
}

const GameplayStep = ({ isMobile }: GameplayStepProps) => {
	const { t } = useTranslation()
	const isAndroid = isAndroidApp()
	const systemMemoryQuery = useSystemMemory()
	const memorySettingsQuery = useMemorySettings(!isAndroid)
	const updateMemorySettings = useSetMemorySettings()
	const behaviorQuery = useLauncherBehavior(!isMobile && !isAndroid)
	const updateBehavior = useSetLauncherBehavior()
	const launcherBehavior = behaviorQuery.data ?? "keepOpen"
	const isBehaviorDisabled =
		behaviorQuery.isPending || behaviorQuery.isError || updateBehavior.isPending
	const [draftRange, setDraftRange] = useState<JavaMemoryRangeValue | null>(null)
	const maxAllocatableMemoryMb = getMaxAllocatableMemoryMb(systemMemoryQuery.data?.totalMb ?? 0)
	const savedRange = memorySettingsQuery.data
	const isMemoryReady = (isAndroid || savedRange !== undefined) && maxAllocatableMemoryMb > 0
	const isMemoryLoading =
		systemMemoryQuery.isPending || (!isAndroid && memorySettingsQuery.isPending)
	const isMemoryError =
		systemMemoryQuery.isError ||
		(!isAndroid && memorySettingsQuery.isError) ||
		maxAllocatableMemoryMb === 0
	const rangeValue =
		draftRange ??
		(savedRange && maxAllocatableMemoryMb > 0
			? clampMemoryRange(savedRange, maxAllocatableMemoryMb)
			: { minRamMb: 2048, maxRamMb: 4096 })
	const availablePresets = RAM_PRESETS_GB.filter((preset) => {
		return preset * 1024 <= maxAllocatableMemoryMb
	})

	const handleRangeChange = (nextRange: JavaMemoryRangeValue) => {
		setDraftRange(nextRange)
	}

	const handleRangeCommit = (nextRange: JavaMemoryRangeValue) => {
		if (!isMemoryReady || updateMemorySettings.isPending) {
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
						description: getApiErrorMessage(
							error,
							t("settings.java.memorySaveError", {
								defaultValue: "Could not save memory settings.",
							}),
						),
					},
				)
			},
		})
	}

	const handlePresetSelect = (maxRamGb: number) => {
		const maxRamMb = maxRamGb * 1024
		const minRamMb = Math.max(512, Math.floor(maxRamMb / 2))
		const nextRange = { minRamMb, maxRamMb }
		handleRangeChange(nextRange)
		handleRangeCommit(nextRange)
	}

	const handleSliderChange = (nextMaxRamMb: number) => {
		const maxRamMb = Math.min(maxAllocatableMemoryMb, Math.max(256, nextMaxRamMb))
		const minRamMb = Math.min(rangeValue.minRamMb, maxRamMb)
		handleRangeChange({ minRamMb, maxRamMb })
	}

	const handleSliderCommit = () => {
		handleRangeCommit(rangeValue)
	}

	return (
		<div className="flex flex-col gap-5">
			<OnboardingStepIntro
				icon={Cpu}
				title={t("onboarding.gameplay.title")}
				subtitle={t("onboarding.gameplay.subtitle")}
			/>

			<div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card/55 p-3.5 backdrop-blur-md">
				{isMemoryLoading ? (
					<div role="status" className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
						<Loader2 className="size-3.5 animate-spin" />
						<span>{t("common.loading")}</span>
					</div>
				) : isMemoryError || !isMemoryReady ? (
					<p role="alert" className="py-2 text-xs text-destructive">
						{t("settings.java.memoryUnavailable", {
							defaultValue: "Could not detect device memory. Memory settings are unavailable.",
						})}
					</p>
				) : isAndroid ? (
					<div className="flex flex-col gap-1 rounded-lg border border-border bg-foreground/4 p-3 text-xs">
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
						<p className="text-[11px] text-muted-foreground">
							{t("settings.java.deviceRamSummary", {
								deviceGb: formatRamGb(systemMemoryQuery.data?.totalMb ?? 0),
								maxGb: formatRamGb(maxAllocatableMemoryMb),
								defaultValue:
									"Detected {{deviceGb}} GB device RAM. Up to {{maxGb}} GB can be assigned to Java.",
							})}
						</p>
						<div className="flex items-center justify-between gap-2">
							<span className="text-[12.5px] font-medium text-foreground">
								{t("onboarding.gameplay.ramLabel")}
							</span>
							<span className="rounded-md bg-primary/15 px-2 py-0.5 font-mono text-[12px] font-semibold text-primary">
								{(rangeValue.maxRamMb / 1024).toFixed(2).replace(/\.?0+$/, "")} GB
							</span>
						</div>

						<input
							type="range"
							min={256}
							max={maxAllocatableMemoryMb}
							step={256}
							value={rangeValue.maxRamMb}
							disabled={updateMemorySettings.isPending}
							aria-label={t("onboarding.gameplay.ramLabel")}
							onChange={(event) => {
								handleSliderChange(Number(event.target.value))
							}}
							onPointerUp={handleSliderCommit}
							onKeyUp={handleSliderCommit}
							className="h-1.5 w-full cursor-pointer accent-primary disabled:cursor-not-allowed"
						/>

						<div className="flex flex-wrap gap-1.5">
							{availablePresets.map((preset) => {
								const isSelected = rangeValue.maxRamMb === preset * 1024

								return (
									<Button
										key={preset}
										type="button"
										variant={isSelected ? "default" : "outline"}
										size="xs"
										disabled={updateMemorySettings.isPending}
										onClick={() => {
											handlePresetSelect(preset)
										}}
										className={cn(
											"h-7 cursor-pointer rounded-lg px-2.5 font-mono text-[11.5px]",
											!isSelected && "bg-foreground/4 text-muted-foreground hover:text-foreground",
										)}
									>
										{preset} GB
									</Button>
								)
							})}
						</div>
					</>
				)}
			</div>

			{!isMobile && !isAndroid ? (
				<div className="flex flex-col gap-2">
					<span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
						<SlidersHorizontal className="size-3" />
						{t("settings.general.behavior.title")}
					</span>

					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						{ONBOARDING_BEHAVIORS.map((option) => {
							const isSelected = launcherBehavior === option.id

							return (
								<button
									key={option.id}
									type="button"
									disabled={isBehaviorDisabled}
									onClick={() => {
										if (isBehaviorDisabled || isSelected) {
											return
										}
										updateBehavior.mutate(option.id, {
											onError: (error) => {
												toast.error(t("common.unknownError"), {
													description: getApiErrorMessage(error, t("common.unknownError")),
												})
											},
										})
									}}
									className={cn(
										"flex cursor-pointer flex-col gap-1 rounded-xl border p-3 text-left backdrop-blur-md outline-none disabled:cursor-not-allowed disabled:opacity-60",
										isSelected
											? "border-primary/50 bg-primary/14 text-foreground"
											: "border-border/80 bg-card/55 text-muted-foreground hover:bg-card/80 hover:text-foreground",
									)}
								>
									<div className="flex items-center justify-between gap-2">
										<span className="text-[12.5px] font-medium text-foreground">
											{t(option.titleKey)}
										</span>
										{isSelected ? <SelectionCheckBadge size="sm" /> : null}
									</div>
									<p className="text-[11px] leading-snug text-muted-foreground">
										{t(option.descriptionKey)}
									</p>
								</button>
							)
						})}
					</div>

					{behaviorQuery.isError ? (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p role="alert" className="text-xs wrap-anywhere text-destructive">
								{getApiErrorMessage(behaviorQuery.error, t("common.unknownError"))}
							</p>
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
						</div>
					) : null}
				</div>
			) : null}
		</div>
	)
}

export default GameplayStep
