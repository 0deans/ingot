import { motion, useReducedMotion, type Transition } from "motion/react"
import type { ReactNode } from "react"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"

interface ContentStateTransitionProps {
	stateKey: string
	children: ReactNode
	className?: string
}

const CONTENT_TRANSITION: Transition = { duration: 0.12, ease: SMOOTH_EASE }

const ContentStateTransition = ({ stateKey, children, className }: ContentStateTransitionProps) => {
	const reducedMotion = useReducedMotion()
	return (
		<motion.div
			key={stateKey}
			initial={reducedMotion ? false : { opacity: 0 }}
			animate={{ opacity: 1 }}
			transition={CONTENT_TRANSITION}
			className={className}
		>
			{children}
		</motion.div>
	)
}

export default ContentStateTransition
