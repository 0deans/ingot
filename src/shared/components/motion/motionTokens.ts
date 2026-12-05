import type { Transition } from "motion/react"

export const SMOOTH_EASE = [0.22, 1, 0.36, 1] as const

export const INSTANT_TRANSITION: Transition = { duration: 0 }

export const NAV_PILL_TRANSITION: Transition = {
	type: "spring",
	stiffness: 440,
	damping: 34,
	mass: 0.85,
}
