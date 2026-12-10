import { useSyncExternalStore } from "react"
import { isAndroidApp } from "@/shared/lib/platform"

export type BreakpointTier = "mobile" | "tablet" | "desktop"

const MOBILE_MAX_WIDTH = 640
const TABLET_MAX_WIDTH = 960
const BREAKPOINT_QUERIES = ["(max-width: 639.98px)", "(max-width: 959.98px)"] as const

const resolveBreakpoint = (width: number): BreakpointTier => {
	if (width < MOBILE_MAX_WIDTH) {
		return "mobile"
	}
	if (width < TABLET_MAX_WIDTH) {
		return "tablet"
	}
	return "desktop"
}

const getSnapshot = (): BreakpointTier => {
	if (typeof window === "undefined") {
		return "desktop"
	}
	if (isAndroidApp()) {
		return "mobile"
	}
	return resolveBreakpoint(window.innerWidth)
}

const getServerSnapshot = (): BreakpointTier => {
	return "desktop"
}

const subscribe = (onStoreChange: () => void): (() => void) => {
	if (typeof window === "undefined") {
		return () => {}
	}

	const notify = () => {
		onStoreChange()
	}

	if (typeof window.matchMedia !== "function") {
		window.addEventListener("resize", notify)
		return () => {
			window.removeEventListener("resize", notify)
		}
	}

	const queries = BREAKPOINT_QUERIES.map((query) => {
		return window.matchMedia(query)
	})
	for (const query of queries) {
		query.addEventListener("change", notify)
	}

	return () => {
		for (const query of queries) {
			query.removeEventListener("change", notify)
		}
	}
}

export const useBreakpoint = (): BreakpointTier => {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
