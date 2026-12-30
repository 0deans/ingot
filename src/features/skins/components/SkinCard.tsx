import { Check, Users } from "lucide-react"
import { memo } from "react"
import { useTranslation } from "react-i18next"
import SkinPreviewCanvas from "@/features/skins/components/SkinPreviewCanvas"
import type { SkinDisplayItem } from "@/features/skins/skinsModel"
import { formatCompactNumber, formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"

interface SkinCardProps {
	skin: SkinDisplayItem
	isSelected: boolean
	onSelect: (skin: SkinDisplayItem) => void
}

const SkinCard = ({ skin, isSelected, onSelect }: SkinCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()

	const cardClassName = cn(
		"group relative flex flex-col overflow-hidden rounded-2xl border transition-colors",
		isSelected
			? "border-primary bg-card ring-1 ring-primary/40"
			: "border-border bg-card/65 hover:border-foreground/20 hover:bg-card",
	)

	const modelBadgeLabel = skin.isSlim ? t("skins.slimBadge") : t("skins.classicBadge")
	const exactWearers = skin.countWearers !== null ? formatNumber(skin.countWearers, locale) : null
	const compactWearers =
		skin.countWearers !== null ? formatCompactNumber(skin.countWearers, locale) : null

	return (
		<article className={cardClassName}>
			<button
				type="button"
				aria-pressed={isSelected}
				onClick={() => {
					onSelect(skin)
				}}
				className="flex flex-1 cursor-pointer flex-col text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				<div className="relative flex h-40 w-full items-center justify-center overflow-hidden border-b border-border/70 bg-foreground/3 px-3 pt-8 pb-3">
					<SkinPreviewCanvas
						skinUrl={skin.skinUrl}
						isSlim={skin.isSlim}
						alt={skin.title}
						className="h-full"
					/>

					{isSelected ? (
						<span className="absolute top-2 right-2 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-xs">
							<Check className="size-3 stroke-[2.5]" />
						</span>
					) : null}

					{skin.isCurrentAccountSkin ? (
						<span
							title={t("skins.currentSkinBadge")}
							className={cn(
								"absolute top-2 left-2 truncate rounded-md border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-emerald-400",
								isSelected ? "max-w-[calc(100%-3rem)]" : "max-w-[calc(100%-1rem)]",
							)}
						>
							{t("skins.currentSkinBadge")}
						</span>
					) : null}
				</div>

				<div className="flex w-full min-w-0 flex-col gap-1.5 p-3">
					<p title={skin.title} className="truncate text-xs font-semibold text-foreground">
						{skin.title}
					</p>

					<div className="flex min-w-0 flex-nowrap items-center justify-between gap-1.5 text-[10.5px] text-muted-foreground">
						<span
							title={modelBadgeLabel}
							className="min-w-0 truncate rounded-md border border-border/80 bg-foreground/4 px-1.5 py-0.5 font-medium whitespace-nowrap"
						>
							{modelBadgeLabel}
						</span>
						{compactWearers !== null && exactWearers !== null ? (
							<span
								title={exactWearers}
								className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums"
							>
								<Users className="size-3 shrink-0" />
								<span>{compactWearers}</span>
							</span>
						) : null}
					</div>
				</div>
			</button>
		</article>
	)
}

SkinCard.displayName = "SkinCard"

export default memo(SkinCard)
