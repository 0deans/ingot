import { useEffect, useState } from "react"

interface UseListScrollMarginOptions {
	enabled: boolean
	listContainerEl: HTMLDivElement | null
	scrollContainerEl: HTMLElement | null
	headerStackEl: HTMLDivElement | null
	remeasureTrigger: unknown
}

export const useListScrollMargin = ({
	enabled,
	listContainerEl,
	scrollContainerEl,
	headerStackEl,
	remeasureTrigger,
}: UseListScrollMarginOptions): number => {
	const [scrollMargin, setScrollMargin] = useState(0)

	useEffect(() => {
		if (!enabled || !listContainerEl || !scrollContainerEl) {
			return
		}

		let rafId: number | null = null
		const scheduleMeasure = () => {
			if (rafId !== null) {
				cancelAnimationFrame(rafId)
			}
			rafId = requestAnimationFrame(() => {
				rafId = null
				const next =
					listContainerEl.getBoundingClientRect().top -
					scrollContainerEl.getBoundingClientRect().top +
					scrollContainerEl.scrollTop
				setScrollMargin((prev) => {
					const rounded = Math.max(0, Math.round(next))
					return Math.abs(prev - rounded) > 1 ? rounded : prev
				})
			})
		}

		scheduleMeasure()
		if (typeof ResizeObserver === "undefined") {
			return () => {
				if (rafId !== null) {
					cancelAnimationFrame(rafId)
				}
			}
		}

		const observer = new ResizeObserver(scheduleMeasure)
		observer.observe(scrollContainerEl)
		if (headerStackEl) {
			observer.observe(headerStackEl)
		}

		return () => {
			if (rafId !== null) {
				cancelAnimationFrame(rafId)
			}
			observer.disconnect()
		}
	}, [enabled, listContainerEl, scrollContainerEl, headerStackEl, remeasureTrigger])

	return scrollMargin
}
