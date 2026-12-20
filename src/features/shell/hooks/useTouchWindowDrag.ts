import { PhysicalPosition } from "@tauri-apps/api/dpi"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef } from "react"

const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, [role='button'], [data-no-drag]"
const DRAG_THRESHOLD_PX = 6

interface Position {
	x: number
	y: number
}

interface TouchDragSession {
	pointerId: number
	startClientX: number
	startClientY: number
	windowX: number
	windowY: number
	scaleFactor: number
	dragging: boolean
	ready: boolean
	ipcInFlight: boolean
	frameActive: boolean
	appliedTarget: Position | null
	pendingTarget: Position | null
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

interface DragLoopRefs {
	sessionRef: { current: TouchDragSession | null }
	frameIdRef: { current: number | null }
}

const cancelDragFrame = (refs: DragLoopRefs) => {
	if (refs.frameIdRef.current !== null) {
		cancelAnimationFrame(refs.frameIdRef.current)
		refs.frameIdRef.current = null
	}
}

const startMoveCycle = (session: TouchDragSession, target: Position, refs: DragLoopRefs) => {
	if (target.x === session.windowX && target.y === session.windowY) {
		return
	}

	session.ipcInFlight = true
	session.frameActive = true
	session.appliedTarget = null

	const completeCycleIfReady = () => {
		if (refs.sessionRef.current !== session || session.ipcInFlight || session.frameActive) {
			return
		}
		if (session.appliedTarget) {
			session.windowX = session.appliedTarget.x
			session.windowY = session.appliedTarget.y
			session.appliedTarget = null
		}
		const nextTarget = session.pendingTarget
		session.pendingTarget = null
		if (nextTarget) {
			startMoveCycle(session, nextTarget, refs)
		}
	}

	cancelDragFrame(refs)
	refs.frameIdRef.current = requestAnimationFrame(() => {
		refs.frameIdRef.current = null
		session.frameActive = false
		completeCycleIfReady()
	})

	const appWindow = getCurrentWindow()
	void appWindow
		.setPosition(new PhysicalPosition(target.x, target.y))
		.then(() => {
			if (refs.sessionRef.current !== session) {
				return
			}
			session.appliedTarget = target
		})
		.catch(() => {
			// Ignore transient platform window move errors during drag.
		})
		.finally(() => {
			if (refs.sessionRef.current !== session) {
				return
			}
			session.ipcInFlight = false
			completeCycleIfReady()
		})
}

export const useTouchWindowDrag = () => {
	const sessionRef = useRef<TouchDragSession | null>(null)
	const frameIdRef = useRef<number | null>(null)

	const cancelPendingFrame = useCallback(() => {
		cancelDragFrame({ sessionRef, frameIdRef })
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
			ipcInFlight: false,
			frameActive: false,
			appliedTarget: null,
			pendingTarget: null,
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

	const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
		const session = sessionRef.current
		if (!session || session.pointerId !== event.pointerId || !session.ready) {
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
		const target: Position = {
			x: Math.round(session.windowX + deltaX * currentScale),
			y: Math.round(session.windowY + deltaY * currentScale),
		}

		// Keep session.windowX/Y anchored until both IPC and the display frame finish so
		// coalesced moves computed against uncommitted clientX never double-count deltas.
		if (session.ipcInFlight || session.frameActive) {
			session.pendingTarget = target
			return
		}

		startMoveCycle(session, target, { sessionRef, frameIdRef })
	}, [])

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
