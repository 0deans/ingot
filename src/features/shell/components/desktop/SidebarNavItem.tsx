import { Link } from "@tanstack/react-router"
import { type LucideIcon } from "lucide-react"
import { memo, useCallback } from "react"
import { type AppRoutePath } from "@/features/shell/navigation"
import { cn } from "@/shared/lib/utils"

interface SidebarNavItemProps {
	path: AppRoutePath
	label: string
	icon: LucideIcon
	isActive: boolean
	hasPill: boolean
	isIconOnly: boolean
	onHover: (path: AppRoutePath) => void
	registerItem: (path: AppRoutePath, element: HTMLAnchorElement | null) => void
	badgeText?: string
	badgeHighlight?: boolean
	showCompactDot?: boolean
}

const SidebarNavItem = ({
	path,
	label,
	icon: Icon,
	isActive,
	hasPill,
	isIconOnly,
	onHover,
	registerItem,
	badgeText,
	badgeHighlight = false,
	showCompactDot = false,
}: SidebarNavItemProps) => {
	const badgeClass = badgeHighlight
		? "bg-primary/20 text-primary tabular-nums"
		: "bg-foreground/10 text-foreground/80"

	const handleRef = useCallback(
		(element: HTMLAnchorElement | null) => {
			registerItem(path, element)
		},
		[path, registerItem],
	)

	const handlePointerEnter = useCallback(
		(event: React.PointerEvent<HTMLAnchorElement>) => {
			if (event.pointerType !== "touch") {
				onHover(path)
			}
		},
		[onHover, path],
	)

	return (
		<Link
			to={path}
			ref={handleRef}
			title={isIconOnly ? label : undefined}
			data-highlighted={hasPill || undefined}
			onPointerEnter={handlePointerEnter}
			className={cn(
				"relative flex h-9 items-center rounded-xl",
				isIconOnly ? "justify-center px-2" : "gap-2.5 px-2.5",
				"text-muted-foreground data-highlighted:text-sidebar-foreground",
				isActive && "text-sidebar-foreground",
			)}
		>
			<Icon className={cn("relative z-10 size-4 shrink-0", isActive && "text-sidebar-primary")} />

			{!isIconOnly ? (
				<>
					<span className="relative z-10 min-w-0 flex-1 truncate text-[12.5px] font-medium whitespace-nowrap">
						{label}
					</span>
					{badgeText ? (
						<span
							className={cn(
								"relative z-10 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap",
								badgeClass,
							)}
						>
							{badgeText}
						</span>
					) : null}
				</>
			) : null}

			{isIconOnly && showCompactDot ? (
				<span className="absolute top-1.5 right-1.5 z-10 size-1.5 rounded-full bg-primary" />
			) : null}
		</Link>
	)
}

SidebarNavItem.displayName = "SidebarNavItem"

export default memo(SidebarNavItem)
