import { Search, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { cn } from "@/shared/lib/utils"
import { Input } from "@/shared/ui/input"

interface InstanceSearchInputProps {
	value: string
	onChange: (value: string) => void
	placeholder: string
	ariaLabel?: string
	className?: string
}

const InstanceSearchInput = ({
	value,
	onChange,
	placeholder,
	ariaLabel,
	className,
}: InstanceSearchInputProps) => {
	const { t } = useTranslation()

	return (
		<div className={cn("relative min-w-0 flex-1", className)}>
			<Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
			<Input
				type="text"
				value={value}
				onChange={(event) => {
					onChange(event.target.value)
				}}
				placeholder={placeholder}
				aria-label={ariaLabel ?? placeholder}
				className="h-9 rounded-xl bg-background/80 pr-8 pl-8 text-xs md:h-8 md:text-xs"
			/>
			{value.length > 0 ? (
				<button
					type="button"
					onClick={() => {
						onChange("")
					}}
					aria-label={t("common.clearSearch")}
					className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
				>
					<X className="size-3.5" />
				</button>
			) : null}
		</div>
	)
}

export default InstanceSearchInput
