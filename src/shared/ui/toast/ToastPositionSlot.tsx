import { AnimatePresence } from "motion/react"
import { type Ref, useCallback, useState, useSyncExternalStore } from "react"
import { toast, type ToasterProps, type ToastT } from "sonner"
import { cn } from "@/shared/lib/utils"
import ToastCard from "@/shared/ui/toast/ToastCard"

export type ToastPosition = NonNullable<ToasterProps["position"]>

export interface ToastStackPlacement {
	y: number
	scale: number
	opacity: number
	blurred: boolean
	zIndex: number
	interactive: boolean
}

export const ALL_POSITIONS: ToastPosition[] = [
	"top-left",
	"top-center",
	"top-right",
	"bottom-left",
	"bottom-center",
	"bottom-right",
]

const POSITION_CONTAINER_CLASS: Record<ToastPosition, string> = {
	"top-left": "top-12 left-3 md:left-4",
	"top-center": "top-12 left-1/2 -translate-x-1/2",
	"top-right": "top-12 right-3 md:right-4",
	"bottom-left": "bottom-20 left-3 md:bottom-4 md:left-4",
	"bottom-center": "bottom-20 left-1/2 -translate-x-1/2 md:bottom-4",
	"bottom-right": "bottom-20 right-3 md:bottom-4 md:right-4",
}

const DEFAULT_CARD_HEIGHT_PX = 58
const COLLAPSED_PEEK_OFFSET_PX = 9

const subscribeVisibilityChange = (onStoreChange: () => void): (() => void) => {
	if (typeof document === "undefined") {
		return () => {}
	}
	document.addEventListener("visibilitychange", onStoreChange)
	return () => {
		document.removeEventListener("visibilitychange", onStoreChange)
	}
}

const getDocumentHiddenSnapshot = (): boolean => {
	if (typeof document === "undefined") {
		return false
	}
	return document.hidden
}

const getDocumentHiddenServerSnapshot = (): boolean => {
	return false
}

const useDocumentHidden = (): boolean => {
	return useSyncExternalStore(
		subscribeVisibilityChange,
		getDocumentHiddenSnapshot,
		getDocumentHiddenServerSnapshot,
	)
}

const splitPositionAxes = (
	pos: ToastPosition,
): { yPosition: "top" | "bottom"; xPosition: "left" | "right" | "center" } => {
	const [yRaw, xRaw] = pos.split("-")
	const yPosition = yRaw === "top" ? "top" : "bottom"

	let xPosition: "left" | "right" | "center" = "right"
	if (xRaw === "left") {
		xPosition = "left"
	} else if (xRaw === "center") {
		xPosition = "center"
	}

	return { yPosition, xPosition }
}

const computeStackLayout = (
	items: ToastT[],
	heightsById: Record<string, number>,
	expanded: boolean,
	visibleLimit: number,
	gap: number,
	yPosition: "top" | "bottom",
): { stackHeight: number; placements: ToastStackPlacement[] } => {
	if (items.length === 0) {
		return { stackHeight: 0, placements: [] }
	}

	const isTop = yPosition === "top"

	if (expanded) {
		let cumulative = 0
		const placements = items.map((item, index) => {
			const offset = cumulative
			const cardHeight = heightsById[String(item.id)] ?? DEFAULT_CARD_HEIGHT_PX
			cumulative += cardHeight + gap
			return {
				y: isTop ? offset : -offset,
				scale: 1,
				opacity: 1,
				blurred: false,
				zIndex: Math.max(1, 60 - index),
				interactive: true,
			}
		})
		return { stackHeight: cumulative - gap, placements }
	}

	const frontItem = items[0]
	const frontHeight = frontItem
		? (heightsById[String(frontItem.id)] ?? DEFAULT_CARD_HEIGHT_PX)
		: DEFAULT_CARD_HEIGHT_PX

	const placements = items.map((item, index) => {
		const selfHeight = heightsById[String(item.id)] ?? DEFAULT_CARD_HEIGHT_PX
		const scale = Math.max(0.84, 1 - index * 0.045)
		const targetTopAboveFront = frontHeight + index * COLLAPSED_PEEK_OFFSET_PX
		const offset =
			index === 0
				? 0
				: Math.max(index * COLLAPSED_PEEK_OFFSET_PX, targetTopAboveFront - selfHeight * scale)
		const isWithinCollapsedLimit = index < visibleLimit
		return {
			y: isTop ? offset : -offset,
			scale,
			opacity: isWithinCollapsedLimit ? Math.max(0.55, 1 - index * 0.17) : 0,
			blurred: index > 0,
			zIndex: Math.max(1, 60 - index),
			interactive: isWithinCollapsedLimit,
		}
	})

	const peekCount = Math.max(0, Math.min(items.length, visibleLimit) - 1)
	const stackHeight = frontHeight + peekCount * COLLAPSED_PEEK_OFFSET_PX

	return { stackHeight, placements }
}

export interface ToastPositionSlotProps {
	ref?: Ref<HTMLOListElement>
	position: ToastPosition
	items: ToastT[]
	forceExpanded: boolean
	visibleToasts: number
	gap: number
	duration: number
	closeButton: boolean
	className?: string
}

const ToastPositionSlot = ({
	ref,
	position,
	items,
	forceExpanded,
	visibleToasts,
	gap,
	duration,
	closeButton,
	className,
}: ToastPositionSlotProps) => {
	const isDocumentHidden = useDocumentHidden()

	const [isHovered, setIsHovered] = useState(false)
	const [prevHasItems, setPrevHasItems] = useState(items.length > 0)
	const [heightsById, setHeightsById] = useState<Record<string, number>>({})

	const handleHeightChange = useCallback((toastId: string | number, height: number) => {
		const key = String(toastId)
		setHeightsById((prev) => {
			const current = prev[key]
			if (current !== undefined && Math.abs(current - height) < 0.5) {
				return prev
			}
			return { ...prev, [key]: height }
		})
	}, [])

	const handleDismiss = useCallback((toastId: string | number) => {
		const key = String(toastId)
		toast.dismiss(toastId)
		setHeightsById((prev) => {
			if (!(key in prev)) {
				return prev
			}
			const next = { ...prev }
			delete next[key]
			return next
		})
	}, [])

	const hasItems = items.length > 0
	if (prevHasItems !== hasItems) {
		setPrevHasItems(hasItems)
		if (!hasItems && isHovered) {
			setIsHovered(false)
		}
	}

	const activeHovered = isHovered && hasItems
	const isExpanded = forceExpanded || (activeHovered && items.length > 1)
	const isStackPaused = activeHovered || isDocumentHidden
	const maxRendered = isExpanded ? Math.max(visibleToasts, 5) : visibleToasts + 1
	const renderedItems = items.slice(0, maxRendered)
	const { yPosition, xPosition } = splitPositionAxes(position)
	const { stackHeight, placements } = computeStackLayout(
		renderedItems,
		heightsById,
		isExpanded,
		visibleToasts,
		gap,
		yPosition,
	)

	return (
		<ol
			ref={ref}
			tabIndex={hasItems ? -1 : undefined}
			onMouseEnter={() => {
				if (hasItems) {
					setIsHovered(true)
				}
			}}
			onMouseLeave={() => {
				setIsHovered(false)
			}}
			style={{
				height: `${stackHeight}px`,
			}}
			className={cn(
				"fixed m-0 w-88 max-w-[calc(100vw-1.5rem)] list-none p-0 outline-none",
				POSITION_CONTAINER_CLASS[position],
				hasItems ? "pointer-events-auto" : "pointer-events-none",
				className,
			)}
		>
			<AnimatePresence initial={true}>
				{renderedItems.map((toastItem, stackIndex) => {
					const placement = placements[stackIndex]
					if (!placement) {
						return null
					}
					return (
						<ToastCard
							key={String(toastItem.id)}
							toastItem={toastItem}
							placement={placement}
							yPosition={yPosition}
							xPosition={xPosition}
							defaultDuration={duration}
							isStackPaused={isStackPaused}
							closeButtonVisible={closeButton}
							onHeightChange={handleHeightChange}
							onDismiss={handleDismiss}
						/>
					)
				})}
			</AnimatePresence>
		</ol>
	)
}

export default ToastPositionSlot
