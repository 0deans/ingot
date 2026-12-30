import { motion, type PanInfo } from "motion/react"
import { isValidElement, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react"
import { type Action, type ToastT } from "sonner"
import { cn } from "@/shared/lib/utils"
import {
	TOAST_GLASS_SURFACE_CLASS,
	TONE_STYLES,
	ToastDismissButton,
	ToastGlassBackdrop,
	ToastIconMedallion,
	type ToastTone,
	resolveToastTone,
} from "@/shared/ui/toast/ToastGlyph"
import { type ToastStackPlacement } from "@/shared/ui/toast/ToastPositionSlot"
import { useToastTimer } from "@/shared/ui/toast/useToastTimer"

const TOAST_SPRING = {
	type: "spring",
	stiffness: 450,
	damping: 30,
	mass: 0.8,
} as const

const HORIZONTAL_ANCHOR_CLASS: Record<"left" | "right" | "center", string> = {
	left: "left-0",
	center: "left-1/2 -translate-x-1/2",
	right: "right-0",
}

const DEFAULT_EXIT_X: Record<"left" | "right" | "center", number> = {
	left: -32,
	center: 0,
	right: 32,
}

const resolveRenderableNode = (value: (() => ReactNode) | ReactNode): ReactNode => {
	if (typeof value === "function") {
		return value()
	}
	return value
}

const isToastAction = (candidate: Action | ReactNode): candidate is Action => {
	if (typeof candidate !== "object" || candidate === null || isValidElement(candidate)) {
		return false
	}
	return "label" in candidate && "onClick" in candidate && typeof candidate.onClick === "function"
}

interface ToastActionButtonProps {
	value: Action | ReactNode
	variant: "action" | "cancel"
	actionClass: string
	dismissible: boolean
	onTriggered: () => void
}

const ToastActionButton = ({
	value,
	variant,
	actionClass,
	dismissible,
	onTriggered,
}: ToastActionButtonProps) => {
	if (isValidElement(value)) {
		return value
	}
	if (!isToastAction(value)) {
		return null
	}

	const buttonClass =
		variant === "cancel"
			? "shrink-0 cursor-pointer rounded-full border border-border/70 bg-foreground/7 px-3 py-1 text-[11px] font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-foreground/14 hover:text-foreground"
			: cn(
					"shrink-0 cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors",
					actionClass,
				)

	return (
		<button
			type="button"
			style={value.actionButtonStyle}
			onClick={(event) => {
				if (variant === "cancel") {
					if (!dismissible) {
						return
					}
					value.onClick(event)
					onTriggered()
					return
				}
				value.onClick(event)
				if (!event.defaultPrevented) {
					onTriggered()
				}
			}}
			className={buttonClass}
		>
			{value.label}
		</button>
	)
}

interface ToastCardBodyProps {
	toastItem: ToastT
	tone: ToastTone
	dismissible: boolean
	closeButtonVisible: boolean
	onManualDismiss: () => void
}

const ToastCardBody = ({
	toastItem,
	tone,
	dismissible,
	closeButtonVisible,
	onManualDismiss,
}: ToastCardBodyProps) => {
	const toneStyle = TONE_STYLES[tone]
	const titleNode = resolveRenderableNode(toastItem.title)
	const descriptionNode = resolveRenderableNode(toastItem.description)
	const hasAction = isValidElement(toastItem.action) || isToastAction(toastItem.action)
	const hasCancel = isValidElement(toastItem.cancel) || isToastAction(toastItem.cancel)
	const useFooterActions = hasAction && hasCancel
	const hasDescription = descriptionNode !== undefined && descriptionNode !== null
	const hasExpandedBody = hasDescription || useFooterActions
	const headerAlignClass = hasExpandedBody ? "items-start" : "items-center"

	const handleDismissClick = (event: MouseEvent<HTMLButtonElement>) => {
		event.stopPropagation()
		if (!dismissible) {
			return
		}
		onManualDismiss()
	}

	return (
		<motion.div
			key={tone === "error" ? `error-shake-${String(toastItem.id)}` : "steady"}
			initial={tone === "error" ? { x: 0 } : false}
			animate={tone === "error" ? { x: [0, -5, 5, -3, 2, 0] } : undefined}
			transition={tone === "error" ? { duration: 0.36, ease: "easeOut" } : undefined}
			role={tone === "error" ? "alert" : "status"}
			className={cn(TOAST_GLASS_SURFACE_CLASS, toastItem.className)}
		>
			<ToastGlassBackdrop auraClass={toneStyle.auraClass} />

			<div className="relative z-10 flex flex-col">
				<div className={cn("flex gap-3", headerAlignClass)}>
					{toastItem.icon !== null ? (
						<ToastIconMedallion
							toastId={toastItem.id}
							tone={tone}
							customIcon={toastItem.icon}
							hasExpandedBody={hasExpandedBody}
						/>
					) : null}

					<div className={cn("min-w-0 flex-1", hasExpandedBody && "pt-0.5")}>
						<div className="flex items-center justify-between gap-2">
							{titleNode !== undefined && titleNode !== null ? (
								<p
									title={typeof titleNode === "string" ? titleNode : undefined}
									className="min-w-0 flex-1 truncate text-[12.5px] leading-snug font-semibold tracking-tight text-popover-foreground"
								>
									{titleNode}
								</p>
							) : (
								<span className="flex-1" />
							)}

							<div
								className="flex shrink-0 items-center gap-1.5"
								onPointerDown={(event) => {
									event.stopPropagation()
								}}
							>
								{!useFooterActions ? (
									<ToastActionButton
										value={toastItem.action}
										variant="action"
										actionClass={toneStyle.actionClass}
										dismissible={dismissible}
										onTriggered={onManualDismiss}
									/>
								) : null}

								{dismissible ? (
									<ToastDismissButton visible={closeButtonVisible} onClick={handleDismissClick} />
								) : null}
							</div>
						</div>

						{hasDescription ? (
							<p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug wrap-anywhere text-muted-foreground">
								{descriptionNode}
							</p>
						) : null}
					</div>
				</div>

				{useFooterActions ? (
					<div
						className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-border/50 pt-2"
						onPointerDown={(event) => {
							event.stopPropagation()
						}}
					>
						<ToastActionButton
							value={toastItem.cancel}
							variant="cancel"
							actionClass={toneStyle.actionClass}
							dismissible={dismissible}
							onTriggered={onManualDismiss}
						/>
						<ToastActionButton
							value={toastItem.action}
							variant="action"
							actionClass={toneStyle.actionClass}
							dismissible={dismissible}
							onTriggered={onManualDismiss}
						/>
					</div>
				) : null}
			</div>
		</motion.div>
	)
}

export interface ToastCardProps {
	toastItem: ToastT
	placement: ToastStackPlacement
	yPosition: "top" | "bottom"
	xPosition: "left" | "right" | "center"
	defaultDuration: number
	isStackPaused: boolean
	closeButtonVisible: boolean
	onHeightChange: (id: string | number, height: number) => void
	onDismiss: (id: string | number) => void
}

const ToastCard = ({
	toastItem,
	placement,
	yPosition,
	xPosition,
	defaultDuration,
	isStackPaused,
	closeButtonVisible,
	onHeightChange,
	onDismiss,
}: ToastCardProps) => {
	const cardRef = useRef<HTMLLIElement | null>(null)

	const [isDragging, setIsDragging] = useState(false)
	const [exitOffsetX, setExitOffsetX] = useState(0)

	const tone = resolveToastTone(toastItem.type)

	useEffect(() => {
		const element = cardRef.current
		if (!element) {
			return
		}
		const reportHeight = () => {
			onHeightChange(toastItem.id, element.getBoundingClientRect().height)
		}
		reportHeight()
		if (typeof ResizeObserver === "undefined") {
			return
		}
		const observer = new ResizeObserver(reportHeight)
		observer.observe(element)
		return () => {
			observer.disconnect()
		}
	}, [onHeightChange, toastItem.id])

	useToastTimer({
		toastItem,
		tone,
		defaultDuration,
		isPaused: isStackPaused || isDragging,
		onExpire: (latest) => {
			latest.onAutoClose?.(latest)
			onDismiss(latest.id)
		},
	})

	const dismissible = toastItem.dismissible !== false
	const isCustomCard =
		toastItem.type === undefined && toastItem.jsx !== undefined && toastItem.jsx !== null
	const isTop = yPosition === "top"
	const initialY = isTop ? -20 : 20
	const defaultExitX = DEFAULT_EXIT_X[xPosition]
	const exitX = exitOffsetX !== 0 ? exitOffsetX : defaultExitX

	const handleManualDismiss = () => {
		toastItem.onDismiss?.(toastItem)
		onDismiss(toastItem.id)
	}

	const handleDragEnd = (
		_event: globalThis.MouseEvent | TouchEvent | PointerEvent,
		info: PanInfo,
	) => {
		setIsDragging(false)
		if (!dismissible) {
			return
		}
		const swipedFar = Math.abs(info.offset.x) > 72
		const flickedFast = Math.abs(info.velocity.x) > 360
		if (swipedFar || flickedFast) {
			const direction = info.offset.x >= 0 ? 110 : -110
			setExitOffsetX(direction)
			handleManualDismiss()
		}
	}

	return (
		<motion.li
			ref={cardRef}
			layout={false}
			initial={{ opacity: 0, y: initialY, scale: 0.9, filter: "blur(6px)" }}
			animate={{
				opacity: placement.opacity,
				y: placement.y,
				scale: placement.scale,
				filter: placement.blurred ? "blur(0.45px)" : "blur(0px)",
			}}
			exit={{
				opacity: 0,
				x: exitX,
				y: isTop ? -10 : 10,
				scale: 0.92,
				filter: "blur(5px)",
			}}
			transition={TOAST_SPRING}
			drag={dismissible ? "x" : false}
			dragConstraints={{ left: 0, right: 0 }}
			dragElastic={0.42}
			onDragStart={() => {
				setIsDragging(true)
			}}
			onDragEnd={handleDragEnd}
			whileTap={dismissible ? { scale: 0.985 } : undefined}
			style={{ zIndex: placement.zIndex }}
			data-testid={toastItem.testId}
			className={cn(
				"group/toast pointer-events-auto absolute w-88 max-w-[calc(100vw-1.5rem)] list-none select-none",
				isTop ? "top-0 origin-top" : "bottom-0 origin-bottom",
				HORIZONTAL_ANCHOR_CLASS[xPosition],
				!placement.interactive && "pointer-events-none",
			)}
		>
			{isCustomCard ? (
				<div className="w-full">{toastItem.jsx}</div>
			) : (
				<ToastCardBody
					toastItem={toastItem}
					tone={tone}
					dismissible={dismissible}
					closeButtonVisible={closeButtonVisible}
					onManualDismiss={handleManualDismiss}
				/>
			)}
		</motion.li>
	)
}

export default ToastCard
