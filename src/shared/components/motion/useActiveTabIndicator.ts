import { useCallback, useLayoutEffect, useRef, useState } from "react"

export interface ActiveTabIndicatorState {
	left: number
	width: number
	shouldAnimate: boolean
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
