import { useReducedMotion } from "motion/react"
import { type ReactNode, type TransitionEvent, useEffect, useState } from "react"
import { cn } from "@/shared/lib/utils"

interface AnimatedCollapseProps {
	show: boolean
	children: ReactNode
	className?: string
	innerClassName?: string
	keepMounted?: boolean
}

const AnimatedCollapse = ({
	show,
	children,
	className,
	innerClassName,
	keepMounted,
}: AnimatedCollapseProps) => {
	const shouldReduceMotion = useReducedMotion()
	const [prevShow, setPrevShow] = useState(show)
	const [isExpanded, setIsExpanded] = useState(show)
	const [isExiting, setIsExiting] = useState(false)

	if (prevShow !== show) {
		setPrevShow(show)
		if (show) {
			setIsExiting(false)
			if (shouldReduceMotion) {
				setIsExpanded(true)
			}
		} else {
			setIsExpanded(false)
			setIsExiting(!shouldReduceMotion)
		}
	}

	useEffect(() => {
		if (show) {
			if (shouldReduceMotion) {
				return
			}
			const frameId = requestAnimationFrame(() => {
				setIsExpanded(true)
			})
			return () => {
				cancelAnimationFrame(frameId)
			}
		}

		if (!isExiting) {
			return
		}

		const fallbackTimer = window.setTimeout(() => {
			setIsExiting(false)
		}, 240)
		return () => {
			window.clearTimeout(fallbackTimer)
		}
	}, [isExiting, shouldReduceMotion, show])

	const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
		if (event.target !== event.currentTarget) {
			return
		}
		if (event.propertyName === "grid-template-rows" && !show) {
			setIsExiting(false)
		}
	}

	const shouldRender = show || isExiting || keepMounted
	if (!shouldRender) {
		return null
	}

	return (
		<div
			onTransitionEnd={handleTransitionEnd}
			aria-hidden={!show}
			inert={!show}
			className={cn(
				"grid w-full min-w-0 grid-cols-1 ease-[cubic-bezier(0.22,1,0.36,1)]",
				shouldReduceMotion
					? "transition-none"
					: "transition-[grid-template-rows,opacity] duration-200",
				isExpanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
				className,
			)}
		>
			<div
				className={cn("min-h-0 min-w-0 overflow-clip", isExpanded && "[overflow-clip-margin:4px]")}
			>
				<div className={cn("min-w-0", innerClassName)}>{children}</div>
			</div>
		</div>
	)
}

export default AnimatedCollapse
