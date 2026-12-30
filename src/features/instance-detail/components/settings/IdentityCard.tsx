import { ChevronDown, Clock, Palette, RotateCcw, Upload } from "lucide-react"
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ModLoaderType } from "@/bindings"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import {
	PRESET_COLOR_TAGS,
	PRESET_ICONS,
	formatPlaytimeSeconds,
	getColorTagDefinition,
	processUploadedIconFile,
} from "@/features/play/instanceModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatLoaderLabel } from "@/shared/i18n/domainLabels"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { toast } from "@/shared/ui/sonner"

export interface IdentityCardValue {
	name: string
	group: string
	colorTag: string
	icon: string
	playtimeHours: number
	playtimeMinutes: number
}

interface IdentityCardProps {
	loader: ModLoaderType
	value: IdentityCardValue
	nameError: string | null
	existingGroups: readonly string[]
	disabled: boolean
	onChange: (patch: Partial<IdentityCardValue>) => void
	onNameBlur: () => void
}

const IdentityCard = ({
	loader,
	value,
	nameError,
	existingGroups,
	disabled,
	onChange,
	onNameBlur,
}: IdentityCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const fileInputRef = useRef<HTMLInputElement | null>(null)
	const [showPlaytimeEditor, setShowPlaytimeEditor] = useState(false)
	const [nameErrorSnapshot, setNameErrorSnapshot] = useState<string | null>(nameError)

	const { name, group, colorTag, icon, playtimeHours, playtimeMinutes } = value
	const resolvedColor = getColorTagDefinition(colorTag)
	const formattedPlaytime = formatPlaytimeSeconds(
		(playtimeHours * 60 + playtimeMinutes) * 60,
		t,
		locale,
	)
	const displayedNameError = nameError ?? nameErrorSnapshot

	const handleIconUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0]
		event.target.value = ""
		if (!file) {
			return
		}
		try {
			const dataUrl = await processUploadedIconFile(file)
			onChange({ icon: dataUrl })
		} catch (err) {
			toast.error(t("instanceSettings.identity.invalidIcon"), {
				description: getApiErrorMessage(err, t("instanceSettings.identity.invalidIcon")),
			})
		}
	}

	return (
		<section className="rounded-2xl border border-border bg-card p-4 @md:p-5">
			<div className="mb-4 flex min-w-0 items-start gap-2.5">
				<div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-primary">
					<Palette className="size-4" />
				</div>
				<div className="min-w-0">
					<h2 className="text-sm font-semibold text-foreground">
						{t("instanceSettings.identity.title")}
					</h2>
					<p className="mt-0.5 text-xs text-muted-foreground">
						{t("instanceSettings.identity.description")}
					</p>
				</div>
			</div>

			<div className="grid grid-cols-1 gap-4 @xl:grid-cols-2">
				<div className="flex min-w-0 flex-col gap-1.5">
					<div className="flex min-h-6 items-center">
						<label htmlFor="instance-settings-name" className="text-xs font-medium text-foreground">
							{t("instanceSettings.identity.nameLabel")}
						</label>
					</div>
					<Input
						id="instance-settings-name"
						value={name}
						onChange={(e) => {
							if (nameError !== null) {
								setNameErrorSnapshot(nameError)
							}
							onChange({ name: e.target.value })
						}}
						onBlur={() => {
							if (nameError !== null) {
								setNameErrorSnapshot(nameError)
							}
							onNameBlur()
						}}
						disabled={disabled}
						placeholder={t("instanceSettings.identity.namePlaceholder")}
					/>
					<AnimatedCollapse show={Boolean(nameError)} innerClassName="pt-1">
						<span className="text-[11px] text-destructive">{displayedNameError}</span>
					</AnimatedCollapse>
				</div>

				<div className="flex min-w-0 flex-col gap-1.5">
					<div className="flex min-h-6 items-center">
						<label
							htmlFor="instance-settings-group"
							className="text-xs font-medium text-foreground"
						>
							{t("instanceSettings.identity.groupLabel")}
						</label>
					</div>
					<Input
						id="instance-settings-group"
						value={group}
						disabled={disabled}
						onChange={(e) => {
							onChange({ group: e.target.value })
						}}
						placeholder={t("instanceSettings.identity.groupPlaceholder")}
					/>
					{existingGroups.length > 0 ? (
						<div className="flex max-w-full min-w-0 flex-wrap items-center gap-1 pt-0.5">
							{existingGroups.map((existingGroup) => {
								return (
									<Button
										key={existingGroup}
										type="button"
										variant="outline"
										size="xs"
										title={existingGroup}
										disabled={disabled}
										onClick={() => {
											onChange({ group: existingGroup })
										}}
										className={cn(
											"h-7 max-w-full min-w-0 overflow-hidden rounded-lg px-2.5 text-[11px] md:h-6",
											group === existingGroup
												? "border-primary/40 bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary"
												: "border-border bg-foreground/5 text-muted-foreground hover:text-foreground",
										)}
									>
										<span className="block min-w-0 truncate">{existingGroup}</span>
									</Button>
								)
							})}
						</div>
					) : null}
				</div>
			</div>

			<div className="mt-4 grid grid-cols-1 gap-4 @xl:grid-cols-2">
				<div className="flex flex-col gap-1.5">
					<div className="flex min-h-6 items-center">
						<span className="text-xs font-medium text-foreground">
							{t("instanceSettings.identity.colorTagLabel")}
						</span>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{PRESET_COLOR_TAGS.map((tag) => {
							const isSelected = resolvedColor.id === tag.id
							const tagLabel = t(tag.labelKey)
							return (
								<Button
									key={tag.id}
									type="button"
									variant="outline"
									size="icon"
									disabled={disabled}
									title={tagLabel}
									aria-label={tagLabel}
									onClick={() => {
										onChange({ colorTag: tag.id })
									}}
									className={cn(
										"size-8 rounded-full border border-border",
										tag.borderHoverClass,
										isSelected && tag.activeRingClass,
									)}
								>
									<span className={cn("size-4 rounded-full", tag.dotClass)} />
								</Button>
							)
						})}
						<label
							className={cn(
								"flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors",
								disabled && "pointer-events-none opacity-50",
								resolvedColor.isCustom
									? "border-primary/50 bg-primary/15 text-foreground"
									: "border-border bg-foreground/5 text-muted-foreground hover:text-foreground",
							)}
						>
							<input
								type="color"
								disabled={disabled}
								value={resolvedColor.hex}
								onChange={(e) => {
									onChange({ colorTag: e.target.value })
								}}
								className="sr-only"
							/>
							<span
								className="size-3.5 shrink-0 rounded-full border border-border/70"
								style={{ backgroundColor: resolvedColor.hex }}
							/>
							<span>{t("common.custom")}</span>
						</label>
					</div>
				</div>

				<div className="flex flex-col gap-1.5">
					<div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
						<span className="text-xs font-medium text-foreground">
							{t("instanceSettings.identity.iconLabel")}
						</span>
						<div className="flex items-center gap-1.5">
							<input
								ref={fileInputRef}
								type="file"
								accept="image/png,image/jpeg,image/webp,image/gif"
								disabled={disabled}
								onChange={(e) => {
									void handleIconUpload(e)
								}}
								className="hidden"
							/>
							<Button
								type="button"
								variant="outline"
								size="xs"
								disabled={disabled}
								onClick={() => {
									fileInputRef.current?.click()
								}}
								className="h-7 rounded-lg px-2.5 text-[11px]"
							>
								<Upload className="size-3" />
								<span>{t("common.upload")}</span>
							</Button>
							<Button
								type="button"
								variant="outline"
								size="xs"
								disabled={disabled}
								onClick={() => {
									onChange({ icon: "" })
								}}
								className="h-7 rounded-lg px-2.5 text-[11px]"
							>
								<RotateCcw className="size-3" />
								<span>{t("common.reset")}</span>
							</Button>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-1.5">
						<div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-foreground/5">
							<InstanceIcon icon={icon || null} loader={loader} size={18} />
						</div>
						<span className="mx-0.5 h-5 w-px bg-border/70" aria-hidden="true" />
						{PRESET_ICONS.map((preset) => {
							const isSelected = icon === preset.spec
							const presetLabel = formatLoaderLabel(preset.id, t)
							return (
								<Button
									key={preset.id}
									type="button"
									variant="outline"
									size="icon"
									disabled={disabled}
									title={presetLabel}
									aria-label={presetLabel}
									onClick={() => {
										onChange({ icon: preset.spec })
									}}
									className={cn(
										"size-8 rounded-lg border",
										isSelected
											? "border-primary/50 bg-primary/15 hover:bg-primary/20"
											: "border-border bg-foreground/5 hover:bg-foreground/10",
									)}
								>
									<InstanceIcon icon={preset.spec} loader={loader} size={16} />
								</Button>
							)
						})}
					</div>
				</div>
			</div>

			<div className="mt-4 border-t border-border/60 pt-3">
				<button
					type="button"
					onClick={() => {
						setShowPlaytimeEditor((prev) => {
							return !prev
						})
					}}
					className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-1 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
				>
					<span className="flex min-w-0 items-center gap-2">
						<Clock className="size-3.5 shrink-0" />
						<span className="min-w-0">
							{t("instanceSettings.identity.editPlaytime", {
								playtime: formattedPlaytime,
							})}
						</span>
					</span>
					<ChevronDown
						className={cn(
							"size-4 shrink-0 transition-transform duration-200",
							showPlaytimeEditor && "rotate-180",
						)}
					/>
				</button>

				<AnimatedCollapse show={showPlaytimeEditor} innerClassName="pt-3">
					<div className="flex flex-col gap-3 rounded-xl border border-border bg-foreground/3 p-3.5 @md:flex-row @md:items-end @md:justify-between">
						<div className="grid grid-cols-2 gap-3 @md:flex @md:items-end @md:gap-3">
							<div className="flex flex-col gap-1.5">
								<label
									htmlFor="instance-playtime-hours"
									className="text-xs font-medium text-foreground"
								>
									{t("instanceSettings.identity.playtimeHours")}
								</label>
								<Input
									id="instance-playtime-hours"
									type="number"
									min={0}
									disabled={disabled}
									value={playtimeHours}
									onChange={(e) => {
										onChange({ playtimeHours: Math.max(0, Number(e.target.value) || 0) })
									}}
									className="w-full @md:w-28"
								/>
							</div>
							<div className="flex flex-col gap-1.5">
								<label
									htmlFor="instance-playtime-minutes"
									className="text-xs font-medium text-foreground"
								>
									{t("instanceSettings.identity.playtimeMinutes")}
								</label>
								<Input
									id="instance-playtime-minutes"
									type="number"
									min={0}
									max={59}
									disabled={disabled}
									value={playtimeMinutes}
									onChange={(e) => {
										const next = Math.min(59, Math.max(0, Number(e.target.value) || 0))
										onChange({ playtimeMinutes: next })
									}}
									className="w-full @md:w-28"
								/>
							</div>
						</div>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={disabled}
							onClick={() => {
								onChange({ playtimeHours: 0, playtimeMinutes: 0 })
							}}
							className="h-8 w-full shrink-0 rounded-xl text-xs @md:w-auto"
						>
							<RotateCcw className="size-3.5" />
							<span>{t("instanceSettings.identity.resetPlaytime")}</span>
						</Button>
					</div>
				</AnimatedCollapse>
			</div>
		</section>
	)
}

export default IdentityCard
