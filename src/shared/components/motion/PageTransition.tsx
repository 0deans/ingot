import { motion, type Transition } from "motion/react"
import type { ReactNode } from "react"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"

interface PageTransitionProps {
	routeKey: string
	children: ReactNode
}

const INITIAL_STATE = { opacity: 0, y: 4 }
const ANIMATE_TARGET = { opacity: 1, y: 0 }
const PAGE_TRANSITION: Transition = { duration: 0.16, ease: SMOOTH_EASE }

const PageTransition = ({ routeKey, children }: PageTransitionProps) => {
	return (
		<motion.div
			key={routeKey}
			initial={INITIAL_STATE}
			animate={ANIMATE_TARGET}
			transition={PAGE_TRANSITION}
			className="flex min-h-full w-full flex-col"
		>
			{children}
		</motion.div>
	)
}

export default PageTransition
