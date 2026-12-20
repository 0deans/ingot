import type { LucideIcon } from "lucide-react"
import { cn } from "@/shared/lib/utils"

interface SettingsChoiceCardProps {
	icon: LucideIcon
	title: string
	description: string
	isSelected: boolean
	disabled?: boolean
	onSelect: () => void
}
const SettingsChoiceCard = ({
	icon: Icon,
	title,
	description,
	isSelected,
	disabled = false,
	onSelect,
}: SettingsChoiceCardProps) => {
	return (
		<button
			aria-label={title}
			type="button"
			role="radio"
			aria-checked={isSelected}
			disabled={disabled}
			onClick={onSelect}
			className={cn(
				"flex cursor-pointer flex-col gap-1.5 rounded-xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
				isSelected
					? "border-primary/50 bg-primary/10"
					: "border-border bg-foreground/3 hover:bg-foreground/6",
			)}
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<Icon
						className={cn("size-4 shrink-0", isSelected ? "text-primary" : "text-muted-foreground")}
					/>
					<span className="text-[12.5px] font-semibold text-foreground">{title}</span>
				</div>

				<span
					aria-hidden="true"
					className={cn(
						"flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
						isSelected ? "border-primary bg-primary" : "border-border bg-transparent",
					)}
				>
					{isSelected ? <span className="size-1.5 rounded-full bg-primary-foreground" /> : null}
				</span>
			</div>

			<p className="text-[11px] leading-relaxed text-muted-foreground">{description}</p>
		</button>
	)
}
export default SettingsChoiceCard
