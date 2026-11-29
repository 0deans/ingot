import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual"
import { Check, ChevronDown, Search } from "lucide-react"
import { type CSSProperties, useDeferredValue, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "@/shared/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover"

export interface SearchableSelectOption {
	value: string
	label: string
	group?: string
	badge?: string
	keywords?: string[]
}

interface SearchableSelectProps {
	id?: string
	ariaLabelledBy?: string
	value: string
	options: readonly SearchableSelectOption[]
	onValueChange: (value: string) => void
	placeholder?: string
	searchPlaceholder?: string
	emptyLabel?: string
	disabled?: boolean
	className?: string
}

type FlatRow =
	| { kind: "heading"; key: string; label: string }
	| { kind: "option"; key: string; option: SearchableSelectOption }

interface SearchableSelectRowProps {
	row: FlatRow
	virtualRow: VirtualItem
	selectedValue: string
	onSelect: (value: string) => void
}

const DEFAULT_GROUP_KEY = "__default__"
const EMPTY_FLAT_ROWS: FlatRow[] = []

const scoreSearchableOption = (option: SearchableSelectOption, query: string): number => {
	if (query.length === 0) {
		return 1
	}

	const normalizedValue = option.value.toLowerCase()
	const normalizedLabel = option.label.toLowerCase()
	if (normalizedValue === query || normalizedLabel === query) {
		return 1
	}
	if (normalizedValue.startsWith(query) || normalizedLabel.startsWith(query)) {
		return 0.85
	}
	if (normalizedValue.includes(query) || normalizedLabel.includes(query)) {
		return 0.65
	}

	const keywords = option.keywords
	if (!keywords || keywords.length === 0) {
		return 0
	}

	let bestKeywordScore = 0
	for (const keyword of keywords) {
		const normalizedKeyword = keyword.toLowerCase()
		if (normalizedKeyword === query) {
			return 0.9
		}
		if (normalizedKeyword.startsWith(query) && bestKeywordScore < 0.75) {
			bestKeywordScore = 0.75
		} else if (normalizedKeyword.includes(query) && bestKeywordScore < 0.5) {
			bestKeywordScore = 0.5
		}
	}

	return bestKeywordScore
}

const SearchableSelectRow = ({
	row,
	virtualRow,
	selectedValue,
	onSelect,
}: SearchableSelectRowProps) => {
	const rowStyle: CSSProperties = {
		position: "absolute",
		top: 0,
		left: 0,
		width: "100%",
		height: `${virtualRow.size}px`,
		transform: `translateY(${virtualRow.start}px)`,
	}

	if (row.kind === "heading") {
		return (
			<div
				style={rowStyle}
				className="flex items-center px-2 text-[10.5px] font-semibold text-muted-foreground"
			>
				<span className="truncate">{row.label}</span>
			</div>
		)
	}

	const isSelected = row.option.value === selectedValue
	return (
		<button
			type="button"
			onClick={() => {
				onSelect(row.option.value)
			}}
			style={rowStyle}
			className={cn(
				"flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 text-left text-xs transition-colors",
				isSelected
					? "bg-primary/12 font-medium text-foreground"
					: "text-foreground/85 hover:bg-foreground/8",
			)}
		>
			<div className="flex min-w-0 items-center gap-1.5">
				<span className="truncate">{row.option.label}</span>
				{row.option.badge ? (
					<span className="shrink-0 rounded bg-foreground/8 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
						{row.option.badge}
					</span>
				) : null}
			</div>
			{isSelected ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
		</button>
	)
}

const SearchableSelect = ({
	id,
	ariaLabelledBy,
	value,
	options,
	onValueChange,
	placeholder,
	searchPlaceholder,
	emptyLabel,
	disabled = false,
	className,
}: SearchableSelectProps) => {
	const { t } = useTranslation()

	const [open, setOpen] = useState(false)
	const [search, setSearch] = useState("")
	const [listParentEl, setListParentEl] = useState<HTMLDivElement | null>(null)
	const deferredSearch = useDeferredValue(search)

	const selectedOption = useMemo(() => {
		return options.find((option) => {
			return option.value === value
		})
	}, [options, value])

	const flatRows = useMemo<FlatRow[]>(() => {
		if (!open) {
			return EMPTY_FLAT_ROWS
		}
		const query = deferredSearch.trim().toLowerCase()
		const filtered =
			query.length === 0
				? options
				: options.filter((option) => {
						return scoreSearchableOption(option, query) > 0
					})

		const groups = new Map<string, SearchableSelectOption[]>()
		for (const option of filtered) {
			const groupKey = option.group ?? DEFAULT_GROUP_KEY
			const existing = groups.get(groupKey)
			if (existing) {
				existing.push(option)
			} else {
				groups.set(groupKey, [option])
			}
		}

		const rows: FlatRow[] = []
		for (const [groupKey, items] of groups.entries()) {
			if (groupKey !== DEFAULT_GROUP_KEY) {
				rows.push({ kind: "heading", key: `heading:${groupKey}`, label: groupKey })
			}
			for (const option of items) {
				rows.push({ kind: "option", key: `option:${option.value}`, option })
			}
		}
		return rows
	}, [deferredSearch, open, options])

	const rowVirtualizer = useVirtualizer({
		count: open ? flatRows.length : 0,
		getScrollElement: () => {
			return listParentEl
		},
		getItemKey: (index) => {
			return flatRows[index]?.key ?? index
		},
		estimateSize: (index) => {
			const row = flatRows[index]
			return row?.kind === "heading" ? 24 : 30
		},
		overscan: 10,
	})

	useEffect(() => {
		if (open && listParentEl) {
			rowVirtualizer.measure()
		}
	}, [flatRows.length, listParentEl, open, rowVirtualizer])

	const resolvedPlaceholder = placeholder ?? t("common.selectPlaceholder")
	const resolvedSearchPlaceholder = searchPlaceholder ?? t("common.searchPlaceholder")
	const resolvedEmptyLabel = emptyLabel ?? t("common.noResults")

	let triggerLabel = resolvedPlaceholder
	if (selectedOption) {
		triggerLabel = selectedOption.label
	} else if (value.length > 0) {
		triggerLabel = value
	}

	const virtualItems = rowVirtualizer.getVirtualItems()
	const handleSelectRow = (nextValue: string) => {
		onValueChange(nextValue)
		setOpen(false)
	}

	return (
		<Popover
			open={open}
			onOpenChange={(nextOpen) => {
				setOpen(nextOpen)
				if (!nextOpen) {
					setSearch("")
				}
			}}
		>
			<PopoverTrigger
				render={
					<button
						id={id}
						aria-labelledby={ariaLabelledBy}
						type="button"
						disabled={disabled}
						aria-expanded={open}
						className={cn(
							"flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-input bg-background/80 px-3 text-xs whitespace-nowrap transition-colors outline-none select-none hover:bg-foreground/6 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 dark:hover:bg-input/50",
							className,
						)}
					>
						<span className={cn("truncate text-left", !selectedOption && "text-muted-foreground")}>
							{triggerLabel}
						</span>
						<ChevronDown
							className={cn(
								"size-4 shrink-0 text-muted-foreground transition-transform",
								open && "rotate-180",
							)}
						/>
					</button>
				}
			/>
			<PopoverContent
				align="start"
				sideOffset={6}
				className="w-(--anchor-width) max-w-[calc(100vw-2rem)] min-w-52 rounded-xl border border-border bg-popover/95 p-1 shadow-xl backdrop-blur-xl"
			>
				<div className="flex items-center gap-2 border-b border-border/60 px-2 pb-1.5">
					<Search className="size-3.5 shrink-0 text-muted-foreground" />
					<input
						type="text"
						value={search}
						onChange={(event) => {
							setSearch(event.target.value)
						}}
						placeholder={resolvedSearchPlaceholder}
						className="h-7 w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
					/>
				</div>

				<div ref={setListParentEl} className="custom-scrollbar mt-1 max-h-60 overflow-y-auto">
					{flatRows.length === 0 ? (
						<div className="py-5 text-center text-xs text-muted-foreground">
							{resolvedEmptyLabel}
						</div>
					) : (
						<div
							style={{
								height: `${rowVirtualizer.getTotalSize()}px`,
								width: "100%",
								position: "relative",
							}}
						>
							{virtualItems.map((virtualRow) => {
								const row = flatRows[virtualRow.index]
								if (!row) {
									return null
								}

								return (
									<SearchableSelectRow
										key={row.key}
										row={row}
										virtualRow={virtualRow}
										selectedValue={value}
										onSelect={handleSelectRow}
									/>
								)
							})}
						</div>
					)}
				</div>
			</PopoverContent>
		</Popover>
	)
}

export default SearchableSelect
