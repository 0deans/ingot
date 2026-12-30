import type { TFunction } from "i18next"
import { Tag, X } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { getColorTagDefinition, type PresetColorTagId } from "@/features/play/instanceModel"
import {
	isTagFilter,
	TAG_LABEL_KEYS,
	type EngineFilter,
	type TagFilter,
} from "@/features/play/types"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

export const PRESET_TAG_IDS: readonly PresetColorTagId[] = [
	"emerald",
	"amber",
	"rose",
	"violet",
	"cyan",
]

export interface EngineOptionItem {
	value: EngineFilter
	label: string
}

export interface TagOptionItem {
	value: TagFilter
	label: string
	dotClass?: string
	hex?: string
}

export const buildEngineOptions = (t: TFunction): EngineOptionItem[] => {
	return [
		{ value: "all", label: t("play.engines.all") },
		{ value: "Java", label: t("play.engines.java") },
		{ value: "Horizon", label: t("play.engines.horizon") },
		{ value: "Bedrock", label: t("play.engines.bedrock") },
	]
}

export const buildTagOptions = (t: TFunction, customTags: readonly string[]): TagOptionItem[] => {
	const mappedPresets: TagOptionItem[] = PRESET_TAG_IDS.map((tagId) => {
		const meta = getColorTagDefinition(tagId)
		return {
			value: tagId,
			label: t(TAG_LABEL_KEYS[tagId]),
			dotClass: meta.dotClass,
		}
	})

	const mappedCustom: TagOptionItem[] = []
	if (customTags.length > 0) {
		mappedCustom.push({
			value: "custom",
			label: t("play.tags.custom"),
			dotClass: "bg-foreground/40",
		})
		for (const hexTag of customTags) {
			if (isTagFilter(hexTag)) {
				mappedCustom.push({
					value: hexTag,
					label: hexTag.toUpperCase(),
					hex: hexTag,
				})
			}
		}
	}

	return [
		{
			value: "all",
			label: t("play.toolbar.allTagsShort"),
		},
		...mappedPresets,
		...mappedCustom,
	]
}

interface TagSwatchProps {
	option?: { dotClass?: string; hex?: string }
}

export const TagSwatch = ({ option }: TagSwatchProps) => {
	if (option?.hex) {
		return (
			<span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: option.hex }} />
		)
	}
	if (option?.dotClass) {
		return <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", option.dotClass)} />
	}
	return <Tag className="size-3.5 shrink-0 text-muted-foreground" />
}

interface PopoverSectionProps {
	label: string
	bordered?: boolean
	onReset?: () => void
	children: ReactNode
}

export const PopoverSection = ({
	label,
	bordered = true,
	onReset,
	children,
}: PopoverSectionProps) => {
	const { t } = useTranslation()

	return (
		<div className={cn("space-y-1.5", bordered && "border-t border-border/70 pt-2.5")}>
			<div className="flex items-center justify-between gap-2">
				<span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
					{label}
				</span>
				{onReset ? (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={onReset}
						className="h-5 rounded-md px-1.5 text-[10.5px] text-muted-foreground hover:text-foreground"
					>
						{t("common.reset")}
					</Button>
				) : null}
			</div>
			{children}
		</div>
	)
}

interface FilterOptionButtonProps {
	isActive: boolean
	title?: string
	className?: string
	onClick: () => void
	children: ReactNode
}

export const FilterOptionButton = ({
	isActive,
	title,
	className,
	onClick,
	children,
}: FilterOptionButtonProps) => {
	return (
		<button
			type="button"
			title={title}
			onClick={onClick}
			className={cn(
				"flex h-7.5 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
				isActive
					? "border-primary/45 bg-primary/15 text-foreground"
					: "border-border bg-foreground/4 text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
				className,
			)}
		>
			{children}
		</button>
	)
}

interface ActiveFilterChipProps {
	ariaLabel: string
	onClear: () => void
	children: ReactNode
}

export const ActiveFilterChip = ({ ariaLabel, onClear, children }: ActiveFilterChipProps) => {
	return (
		<button
			type="button"
			onClick={onClear}
			aria-label={ariaLabel}
			className="inline-flex h-7 max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-2.5 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-primary/15"
		>
			{children}
			<X className="size-3 shrink-0 text-muted-foreground" />
		</button>
	)
}
