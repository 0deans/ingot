import { PhysicalPosition } from "@tauri-apps/api/dpi"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef } from "react"

const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, [role='button'], [data-no-drag]"
const DRAG_THRESHOLD_PX = 6

interface TouchDragSession {
	pointerId: number
	startClientX: number
	startClientY: number
	windowX: number
	windowY: number
	scaleFactor: number
	dragging: boolean
	ready: boolean
	inFlight: boolean
	targetElement: HTMLElement
}

const isInteractiveTarget = (target: EventTarget): boolean => {
	return target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null
}

const releaseCaptureSafely = (target: Element, pointerId: number) => {
	try {
		if (target.hasPointerCapture(pointerId)) {
			target.releasePointerCapture(pointerId)
		}
	} catch {
		// Pointer capture may already be released by the browser.
	}
}

export const useTouchWindowDrag = () => {
	const sessionRef = useRef<TouchDragSession | null>(null)
	const frameIdRef = useRef<number | null>(null)

	const cancelPendingFrame = useCallback(() => {
		if (frameIdRef.current !== null) {
			cancelAnimationFrame(frameIdRef.current)
			frameIdRef.current = null
		}
	}, [])

	const finishDrag = useCallback(
		(event: ReactPointerEvent<HTMLElement>) => {
			const session = sessionRef.current
			if (!session || session.pointerId !== event.pointerId) {
				return
			}
			cancelPendingFrame()
			sessionRef.current = null
			releaseCaptureSafely(session.targetElement, event.pointerId)
		},
		[cancelPendingFrame],
	)

	const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
		if (event.pointerType !== "touch" || !event.isPrimary) {
			return
		}
		if (isInteractiveTarget(event.target)) {
			return
		}

		const targetElement = event.currentTarget
		const session: TouchDragSession = {
			pointerId: event.pointerId,
			startClientX: event.clientX,
			startClientY: event.clientY,
			windowX: 0,
			windowY: 0,
			scaleFactor: window.devicePixelRatio || 1,
			dragging: false,
			ready: false,
			inFlight: false,
			targetElement,
		}
		sessionRef.current = session

		try {
			targetElement.setPointerCapture(event.pointerId)
		} catch {
			sessionRef.current = null
			return
		}

		const appWindow = getCurrentWindow()
		void Promise.all([appWindow.outerPosition(), appWindow.scaleFactor(), appWindow.isMaximized()])
			.then(([origin, scaleFactor, isMaximized]) => {
				if (sessionRef.current !== session) {
					return
				}
				if (isMaximized) {
					sessionRef.current = null
					releaseCaptureSafely(targetElement, session.pointerId)
					return
				}
				session.windowX = origin.x
				session.windowY = origin.y
				session.scaleFactor = scaleFactor
				session.ready = true
			})
			.catch(() => {
				if (sessionRef.current === session) {
					sessionRef.current = null
					releaseCaptureSafely(targetElement, session.pointerId)
				}
			})
	}, [])

	const onPointerMove = useCallback(
		(event: ReactPointerEvent<HTMLElement>) => {
			const session = sessionRef.current
			if (!session || session.pointerId !== event.pointerId || !session.ready) {
				return
			}
			if (session.inFlight) {
				return
			}

			// Use window-relative client coordinates rather than screenX/screenY because
			// WebView2 recomputes screenX asynchronously during SetWindowPos, which causes
			// oscillation feedback loops on Windows touchscreens.
			const deltaX = event.clientX - session.startClientX
			const deltaY = event.clientY - session.startClientY

			if (!session.dragging) {
				if (Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) {
					return
				}
				session.dragging = true
			}

			const currentScale = window.devicePixelRatio || session.scaleFactor
			session.scaleFactor = currentScale
			const targetX = Math.round(session.windowX + deltaX * currentScale)
			const targetY = Math.round(session.windowY + deltaY * currentScale)
			if (targetX === session.windowX && targetY === session.windowY) {
				return
			}

			session.inFlight = true
			const appWindow = getCurrentWindow()
			void appWindow
				.setPosition(new PhysicalPosition(targetX, targetY))
				.then(() => {
					if (sessionRef.current !== session) {
						return
					}
					session.windowX = targetX
					session.windowY = targetY
				})
				.catch(() => {
					// Ignore transient platform window move errors during drag.
				})
				.finally(() => {
					if (sessionRef.current !== session) {
						return
					}
					cancelPendingFrame()
					frameIdRef.current = requestAnimationFrame(() => {
						frameIdRef.current = null
						if (sessionRef.current !== session) {
							return
						}
						session.inFlight = false
					})
				})
		},
		[cancelPendingFrame],
	)

	useEffect(() => {
		return () => {
			cancelPendingFrame()
			const session = sessionRef.current
			sessionRef.current = null
			if (session) {
				releaseCaptureSafely(session.targetElement, session.pointerId)
			}
		}
	}, [cancelPendingFrame])

	return {
		onPointerDown,
		onPointerMove,
		onPointerUp: finishDrag,
		onPointerCancel: finishDrag,
	}
}
