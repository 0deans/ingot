import { motion, type Transition } from "motion/react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"

interface AnimatedWidthProps {
	children: ReactNode
	className?: string
}

const WIDTH_TRANSITION: Transition = { duration: 0.2, ease: SMOOTH_EASE }

const getUntransformedWidth = (entry: ResizeObserverEntry, element: HTMLElement): number => {
	const borderBoxSize = entry.borderBoxSize?.[0]
	if (borderBoxSize) {
		return Math.ceil(borderBoxSize.inlineSize)
	}
	return element.offsetWidth
}

const AnimatedWidth = ({ children, className }: AnimatedWidthProps) => {
	const contentRef = useRef<HTMLSpanElement | null>(null)
	const hasMeasuredRef = useRef(false)
	const lastWidthRef = useRef<number | null>(null)

	const [width, setWidth] = useState<number | "auto">("auto")
	const [shouldAnimate, setShouldAnimate] = useState(false)

	useEffect(() => {
		const element = contentRef.current
		if (!element) {
			return
		}

		if (typeof ResizeObserver === "undefined") {
			return
		}

		const observer = new ResizeObserver((entries) => {
			const firstEntry = entries[0]
			if (!firstEntry) {
				return
			}

			const nextWidth = getUntransformedWidth(firstEntry, element)
			if (nextWidth <= 0) {
				return
			}

			if (!hasMeasuredRef.current) {
				hasMeasuredRef.current = true
				lastWidthRef.current = nextWidth
				setWidth(nextWidth)
				return
			}

			if (lastWidthRef.current === nextWidth) {
				return
			}

			lastWidthRef.current = nextWidth
			setShouldAnimate(true)
			setWidth(nextWidth)
		})

		observer.observe(element)

		return () => {
			observer.disconnect()
		}
	}, [])

	const transition = shouldAnimate ? WIDTH_TRANSITION : INSTANT_TRANSITION

	return (
		<motion.span
			animate={{ width }}
			transition={transition}
			className={cn("inline-flex items-center justify-center overflow-hidden", className)}
		>
			<span ref={contentRef} className="inline-flex shrink-0 items-center whitespace-nowrap">
				{children}
			</span>
		</motion.span>
	)
}

export default AnimatedWidth
