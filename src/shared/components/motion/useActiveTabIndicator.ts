import { useCallback, useLayoutEffect, useRef, useState } from "react"

export interface ActiveTabIndicatorState {
	left: number
	width: number
	shouldAnimate: boolean
}

const revealActiveTab = (container: HTMLElement, tab: HTMLElement, animate: boolean) => {
	const viewport = container.clientWidth
	if (!viewport || container.scrollWidth <= viewport) {
		return
	}

	// Keep the selected label clear of the scroll-fade mask on either edge.
	const inset = 14
	const start = tab.offsetLeft
	const end = start + tab.offsetWidth
	const visibleStart = container.scrollLeft + inset
	const visibleEnd = container.scrollLeft + viewport - inset
	if (start >= visibleStart && end <= visibleEnd) {
		return
	}

	const left = start - (viewport - tab.offsetWidth) / 2
	const smooth = animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
	container.scrollTo({ left, behavior: smooth ? "smooth" : "instant" })
}

export const useActiveTabIndicator = <E extends HTMLElement = HTMLDivElement>(
	activeKey: string,
) => {
	const containerRef = useRef<E | null>(null)
	const itemRefs = useRef<Map<string, HTMLElement>>(new Map())
	const prevKeyRef = useRef<string | null>(null)

	const [indicator, setIndicator] = useState<ActiveTabIndicatorState | null>(null)

	const registerItem = useCallback((key: string, element: HTMLElement | null) => {
		if (element) {
			itemRefs.current.set(key, element)
		} else {
			itemRefs.current.delete(key)
		}
	}, [])

	const activeKeyRef = useRef(activeKey)

	const measure = useCallback((animate: boolean) => {
		const activeEl = itemRefs.current.get(activeKeyRef.current)
		if (!activeEl) {
			setIndicator(null)
			return
		}
		const left = activeEl.offsetLeft
		const width = activeEl.offsetWidth
		if (containerRef.current) {
			revealActiveTab(containerRef.current, activeEl, animate)
		}
		setIndicator((prev) => {
			if (prev && prev.left === left && prev.width === width && prev.shouldAnimate === animate) {
				return prev
			}
			return { left, width, shouldAnimate: animate }
		})
	}, [])

	useLayoutEffect(() => {
		activeKeyRef.current = activeKey
		const isTabSwitch = prevKeyRef.current !== null && prevKeyRef.current !== activeKey
		prevKeyRef.current = activeKey
		measure(isTabSwitch)
	}, [activeKey, measure])

	useLayoutEffect(() => {
		const container = containerRef.current
		if (!container || typeof ResizeObserver === "undefined") {
			return
		}

		const observer = new ResizeObserver(() => {
			measure(false)
		})
		observer.observe(container)

		return () => {
			observer.disconnect()
		}
	}, [measure])

	return {
		containerRef,
		registerItem,
		indicator,
	}
}
