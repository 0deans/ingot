import { Search, X } from "lucide-react"
import { useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "@/shared/lib/utils"
import { Input } from "@/shared/ui/input"

interface SearchInputProps {
	value: string
	onChange: (value: string) => void
	placeholder: string
	ariaLabel?: string
	className?: string
	inputClassName?: string
	clearLabel?: string
}

const SearchInput = ({
	value,
	onChange,
	placeholder,
	ariaLabel,
	className,
	inputClassName,
	clearLabel,
}: SearchInputProps) => {
	const { t } = useTranslation()

	const hint = useRef<HTMLSpanElement>(null)

	const [compact, setCompact] = useState(false)

	useLayoutEffect(() => {
		const text = hint.current
		const space = text?.parentElement
		if (!text || !space || typeof ResizeObserver === "undefined") {
			return
		}
		const measure = () => {
			setCompact(text.offsetWidth > space.clientWidth)
		}
		const observer = new ResizeObserver(measure)
		observer.observe(space)
		observer.observe(text)
		measure()
		return () => {
			observer.disconnect()
		}
	}, [placeholder])

	return (
		<div className={cn("relative min-w-0 flex-1", className)}>
			<span
				aria-hidden="true"
				className="pointer-events-none invisible absolute inset-y-0 right-3 left-8 overflow-hidden"
			>
				<span ref={hint} className="inline-block w-max text-xs whitespace-nowrap">
					{placeholder}
				</span>
			</span>
			<Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
			<Input
				type="text"
				value={value}
				onChange={(event) => {
					onChange(event.target.value)
				}}
				placeholder={compact ? t("common.searchPlaceholder") : placeholder}
				title={compact ? placeholder : undefined}
				aria-label={ariaLabel ?? placeholder}
				className={cn(
					"h-9 rounded-xl bg-background/80 pr-8 pl-8 text-xs placeholder-shown:pr-2.5 md:h-8 md:text-xs",
					inputClassName,
				)}
			/>
			{value.length > 0 ? (
				<button
					type="button"
					onClick={() => {
						onChange("")
					}}
					aria-label={clearLabel ?? t("common.clearSearch")}
					className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
				>
					<X className="size-3.5" />
				</button>
			) : null}
		</div>
	)
}

export default SearchInput
