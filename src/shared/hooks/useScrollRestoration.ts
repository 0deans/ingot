import { useLayoutEffect, type RefObject } from "react"

const MAX_SCROLL_CACHE_ENTRIES = 64
const scrollPositionCache = new Map<string, number>()

export const useScrollRestoration = (
	scrollRef: RefObject<HTMLElement | null>,
	scrollKey: string,
): void => {
	useLayoutEffect(() => {
		const element = scrollRef.current
		if (!element) {
			return
		}

		const savedTop = scrollPositionCache.get(scrollKey) ?? 0
		if (element.scrollTop !== savedTop) {
			element.scrollTop = savedTop
		}

		return () => {
			if (scrollPositionCache.has(scrollKey)) {
				scrollPositionCache.delete(scrollKey)
			} else if (scrollPositionCache.size >= MAX_SCROLL_CACHE_ENTRIES) {
				const oldestKey = scrollPositionCache.keys().next().value
				if (oldestKey !== undefined) {
					scrollPositionCache.delete(oldestKey)
				}
			}
			scrollPositionCache.set(scrollKey, element.scrollTop)
		}
	}, [scrollKey, scrollRef])
}
