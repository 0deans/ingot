import { useEffect, useRef } from "react"
import type { ToastT } from "sonner"
import type { ToastTone } from "@/shared/ui/toast/ToastGlyph"

interface UseToastTimerOptions {
	toastItem: ToastT
	tone: ToastTone
	defaultDuration: number
	isPaused: boolean
	onExpire: (toastItem: ToastT) => void
}

export const useToastTimer = ({
	toastItem,
	tone,
	defaultDuration,
	isPaused,
	onExpire,
}: UseToastTimerOptions): void => {
	const rawDuration = toastItem.duration ?? defaultDuration
	const durationMs = tone === "loading" ? Number.POSITIVE_INFINITY : rawDuration
	const enabled = Number.isFinite(durationMs) && durationMs > 0
	const titleResetPart =
		typeof toastItem.title === "string" || typeof toastItem.title === "number"
			? String(toastItem.title)
			: ""
	const descriptionResetPart =
		typeof toastItem.description === "string" || typeof toastItem.description === "number"
			? String(toastItem.description)
			: ""
	const resetKey = `${String(toastItem.id)}:${tone}:${titleResetPart}:${descriptionResetPart}`

	const remainingMsRef = useRef<number>(durationMs)
	const timerStartedAtRef = useRef<number>(0)
	const latestToastRef = useRef<ToastT>(toastItem)
	const onExpireRef = useRef(onExpire)

	useEffect(() => {
		latestToastRef.current = toastItem
		onExpireRef.current = onExpire
	}, [toastItem, onExpire])

	useEffect(() => {
		remainingMsRef.current = durationMs
		timerStartedAtRef.current = 0
	}, [durationMs, resetKey])

	useEffect(() => {
		if (!enabled) {
			return
		}
		if (isPaused) {
			if (timerStartedAtRef.current > 0) {
				const elapsed = Date.now() - timerStartedAtRef.current
				remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed)
				timerStartedAtRef.current = 0
			}
			return
		}

		const remaining = remainingMsRef.current
		if (remaining <= 0) {
			onExpireRef.current(latestToastRef.current)
			return
		}

		timerStartedAtRef.current = Date.now()
		const timerId = window.setTimeout(() => {
			onExpireRef.current(latestToastRef.current)
		}, remaining)

		return () => {
			window.clearTimeout(timerId)
			if (timerStartedAtRef.current > 0) {
				const elapsed = Date.now() - timerStartedAtRef.current
				remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed)
				timerStartedAtRef.current = 0
			}
		}
	}, [enabled, isPaused, durationMs, resetKey])
}
