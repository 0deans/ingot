import { Check, ChevronDown, Folder, ImagePlus, RotateCcw } from "lucide-react"
import { type ChangeEvent, useCallback, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ModLoaderType } from "@/bindings"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import {
	getColorTagDefinition,
	PRESET_COLOR_TAGS,
	PRESET_ICONS,
	processUploadedIconFile,
} from "@/features/play/instanceModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { toast } from "@/shared/ui/sonner"

export interface InstanceCustomizationValue {
	group: string
	colorTag: string | null
	iconSpec: string | null
}

interface CreateInstanceCustomizationSectionProps {
	loader: ModLoaderType
	value: InstanceCustomizationValue
	existingGroups: readonly string[]
	onChange: (patch: Partial<InstanceCustomizationValue>) => void
}

interface CustomizationFieldsProps {
	loader: ModLoaderType
	value: InstanceCustomizationValue
	existingGroups: readonly string[]
	onChange: (patch: Partial<InstanceCustomizationValue>) => void
}

const CustomizationFields = ({
	loader,
	value,
	existingGroups,
	onChange,
}: CustomizationFieldsProps) => {
	const { t } = useTranslation()

	const iconFileInputRef = useRef<HTMLInputElement | null>(null)

	const { group, colorTag, iconSpec } = value
	const resolvedTag = getColorTagDefinition(colorTag)
	const isCustomUploadedIcon =
		iconSpec !== null &&
		!PRESET_ICONS.some((preset) => {
			return preset.spec === iconSpec
		})

	const handleUploadIconChange = useCallback(
		async (e: ChangeEvent<HTMLInputElement>) => {
			const file = e.target.files?.[0]
			e.target.value = ""
			if (!file) {
				return
			}
			try {
				const dataUrl = await processUploadedIconFile(file)
				onChange({ iconSpec: dataUrl })
			} catch (err: unknown) {
				toast.error(t("instances.create.iconError"), {
					description: getApiErrorMessage(err, t("play.create.iconProcessError")),
				})
			}
		},
		[onChange, t],
	)

	return (
		<div className="flex flex-col gap-4 rounded-xl border border-border/70 bg-foreground/3 p-3.5">
			<div className="flex flex-col gap-1.5">
				<label
					htmlFor="create-instance-group"
					className="flex items-center gap-1.5 text-xs font-medium text-foreground"
				>
					<Folder className="size-3.5 text-muted-foreground" />
					<span>{t("instances.create.groupLabel")}</span>
				</label>
				<Input
					id="create-instance-group"
					value={group}
					onChange={(e) => {
						onChange({ group: e.target.value })
					}}
					placeholder={t("instances.create.groupPlaceholder")}
				/>
				{existingGroups.length > 0 ? (
					<div className="flex max-w-full min-w-0 flex-wrap gap-1.5 pt-1">
						{existingGroups.map((existingGroup) => {
							return (
								<button
									key={existingGroup}
									type="button"
									title={existingGroup}
									onClick={() => {
										onChange({ group: existingGroup })
									}}
									className={cn(
										"inline-flex h-7 max-w-full min-w-0 cursor-pointer items-center rounded-full border px-2.5 text-xs whitespace-nowrap transition-colors md:h-6",
										group === existingGroup
											? "border-primary bg-primary/15 text-primary"
											: "border-border bg-background/50 text-muted-foreground hover:text-foreground",
									)}
								>
									<span className="min-w-0 truncate">{existingGroup}</span>
								</button>
							)
						})}
					</div>
				) : null}
			</div>

			<div className="flex flex-col gap-1.5">
				<span className="text-xs font-medium text-foreground">
					{t("instances.create.colorTagLabel")}
				</span>
				<div className="flex flex-wrap items-center gap-1.5">
					{PRESET_COLOR_TAGS.map((tag) => {
						const isSelected = resolvedTag.id === tag.id
						const tagLabel = t(tag.labelKey)
						return (
							<button
								key={tag.id}
								type="button"
								title={tagLabel}
								aria-label={tagLabel}
								onClick={() => {
									onChange({ colorTag: tag.id })
								}}
								className={cn(
									"flex size-7 cursor-pointer items-center justify-center rounded-full border border-border transition-transform hover:scale-105",
									isSelected && tag.activeRingClass,
								)}
								style={{ backgroundColor: tag.hex }}
							>
								{isSelected ? <Check className="size-3.5 text-white drop-shadow" /> : null}
							</button>
						)
					})}
					<label
						className={cn(
							"flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 text-xs font-medium whitespace-nowrap transition-colors",
							resolvedTag.isCustom
								? "border-primary/50 bg-primary/15 text-foreground"
								: "border-border text-muted-foreground hover:text-foreground",
						)}
					>
						<input
							type="color"
							value={colorTag?.startsWith("#") ? colorTag : "#10b981"}
							onChange={(e) => {
								onChange({ colorTag: e.target.value })
							}}
							className="sr-only"
						/>
						<span
							className="size-3 shrink-0 rounded-full border border-border/70"
							style={{ backgroundColor: resolvedTag.hex }}
						/>
						<span>{t("common.custom")}</span>
					</label>
				</div>
			</div>

			<div className="flex flex-col gap-2">
				<span className="text-xs font-medium text-foreground">
					{t("instances.create.iconLabel")}
				</span>
				<div className="flex flex-wrap items-center gap-2">
					{isCustomUploadedIcon ? (
						<div
							title={t("instances.create.iconPreview")}
							className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary bg-primary/15"
						>
							<InstanceIcon icon={iconSpec} loader={loader} size={22} />
						</div>
					) : null}

					<div className="flex flex-wrap items-center gap-1.5">
						{PRESET_ICONS.map((preset) => {
							const isSelected =
								iconSpec === preset.spec || (iconSpec === null && preset.id === loader)
							const presetLabel = formatLoaderLabel(preset.id, t)
							return (
								<button
									key={preset.id}
									type="button"
									title={presetLabel}
									aria-label={presetLabel}
									aria-pressed={isSelected}
									onClick={() => {
										onChange({ iconSpec: preset.spec })
									}}
									className={cn(
										"flex size-9 cursor-pointer items-center justify-center rounded-lg border transition-colors",
										isSelected
											? "border-primary bg-primary/15"
											: "border-border bg-background/40 hover:bg-muted/50",
									)}
								>
									<InstanceIcon icon={preset.spec} loader={loader} size={20} />
								</button>
							)
						})}
					</div>

					<input
						ref={iconFileInputRef}
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif"
						onChange={(e) => {
							void handleUploadIconChange(e)
						}}
						className="hidden"
					/>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							iconFileInputRef.current?.click()
						}}
						className="h-8 rounded-xl text-xs"
					>
						<ImagePlus className="size-3.5" />
						<span>{t("common.upload")}</span>
					</Button>
					{iconSpec !== null ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => {
								onChange({ iconSpec: null })
							}}
							className="h-8 rounded-xl text-xs"
						>
							<RotateCcw className="size-3.5" />
							<span>{t("common.reset")}</span>
						</Button>
					) : null}
				</div>
			</div>
		</div>
	)
}

const CreateInstanceCustomizationSection = ({
	loader,
	value,
	existingGroups,
	onChange,
}: CreateInstanceCustomizationSectionProps) => {
	const { t } = useTranslation()

	const [showMobile, setShowMobile] = useState(false)

	return (
		<>
			<div className="hidden @3xl:block">
				<CustomizationFields
					loader={loader}
					value={value}
					existingGroups={existingGroups}
					onChange={onChange}
				/>
			</div>

			<div className="@3xl:hidden">
				<button
					type="button"
					onClick={() => {
						setShowMobile((prev) => {
							return !prev
						})
					}}
					className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-border bg-foreground/3 px-3.5 py-2.5 text-left text-xs font-medium text-foreground"
				>
					<span className="min-w-0">{t("instances.create.customizeAppearance")}</span>
					<ChevronDown
						className={cn(
							"size-4 shrink-0 text-muted-foreground transition-transform duration-200",
							showMobile && "rotate-180",
						)}
					/>
				</button>
				<AnimatedCollapse show={showMobile} innerClassName="pt-3">
					<CustomizationFields
						loader={loader}
						value={value}
						existingGroups={existingGroups}
						onChange={onChange}
					/>
				</AnimatedCollapse>
			</div>
		</>
	)
}

export default CreateInstanceCustomizationSection
