import { motion, type Transition } from "motion/react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { INSTANT_TRANSITION, SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"

interface AnimatedHeightProps {
	children: ReactNode
	className?: string
}

const HEIGHT_TRANSITION: Transition = { duration: 0.22, ease: SMOOTH_EASE }

// Use layout box height rather than getBoundingClientRect() so ancestor scale
// transitions (e.g. popover entrance scale: 0.96 -> 1) do not lock a clipped height.
const getUntransformedHeight = (entry: ResizeObserverEntry, element: HTMLElement): number => {
	const borderBoxSize = entry.borderBoxSize?.[0]
	if (borderBoxSize) {
		return Math.ceil(borderBoxSize.blockSize)
	}
	return element.offsetHeight
}

const getUntransformedWidth = (entry: ResizeObserverEntry, element: HTMLElement): number => {
	const borderBoxSize = entry.borderBoxSize?.[0]
	if (borderBoxSize) {
		return Math.ceil(borderBoxSize.inlineSize)
	}
	return element.offsetWidth
}

const AnimatedHeight = ({ children, className }: AnimatedHeightProps) => {
	const contentRef = useRef<HTMLDivElement | null>(null)
	const hasMeasuredRef = useRef(false)
	const lastWidthRef = useRef<number | null>(null)
	const lastHeightRef = useRef<number | null>(null)

	const [height, setHeight] = useState<number | "auto">("auto")
	const [shouldAnimate, setShouldAnimate] = useState(false)
	const [isAnimating, setIsAnimating] = useState(false)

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

			const nextHeight = getUntransformedHeight(firstEntry, element)
			const nextWidth = getUntransformedWidth(firstEntry, element)

			if (!hasMeasuredRef.current) {
				hasMeasuredRef.current = true
				lastWidthRef.current = nextWidth
				lastHeightRef.current = nextHeight
				setHeight(nextHeight)
				return
			}

			const prevWidth = lastWidthRef.current
			const prevHeight = lastHeightRef.current
			lastWidthRef.current = nextWidth
			lastHeightRef.current = nextHeight

			if (prevHeight === nextHeight) {
				return
			}

			if (prevWidth !== null && prevWidth !== nextWidth) {
				setShouldAnimate(false)
				setIsAnimating(false)
				setHeight("auto")
				return
			}

			setShouldAnimate(true)
			setIsAnimating(true)
			setHeight(nextHeight)
		})

		observer.observe(element)

		return () => {
			observer.disconnect()
		}
	}, [])

	const transition = shouldAnimate ? HEIGHT_TRANSITION : INSTANT_TRANSITION

	return (
		<motion.div
			initial={false}
			animate={{ height }}
			transition={transition}
			onAnimationComplete={() => {
				if (isAnimating) {
					setIsAnimating(false)
					setHeight("auto")
				}
			}}
			className={cn(isAnimating ? "overflow-hidden" : "overflow-visible", className)}
		>
			<div ref={contentRef}>{children}</div>
		</motion.div>
	)
}

export default AnimatedHeight
