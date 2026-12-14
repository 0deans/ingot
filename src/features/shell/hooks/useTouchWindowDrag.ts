import { PhysicalPosition } from "@tauri-apps/api/dpi"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef } from "react"

const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, [role='button'], [data-no-drag]"
const DRAG_THRESHOLD_PX = 6

interface TouchDragSession {
  pointerId: number
  startScreenX: number
  startScreenY: number
  windowOriginX: number
  windowOriginY: number
  scaleFactor: number
  dragging: boolean
  ready: boolean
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
  const nextPositionRef = useRef<PhysicalPosition | null>(null)

  const cancelScheduledMove = useCallback(() => {
    if (frameIdRef.current !== null) {
      cancelAnimationFrame(frameIdRef.current)
      frameIdRef.current = null
    }
    nextPositionRef.current = null
  }, [])

  const finishDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current
      if (!session || session.pointerId !== event.pointerId) {
        return
      }
      cancelScheduledMove()
      sessionRef.current = null
      releaseCaptureSafely(event.currentTarget, event.pointerId)
    },
    [cancelScheduledMove],
  )

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== "touch" || !event.isPrimary) {
      return
    }
    if (isInteractiveTarget(event.target)) {
      return
    }

    const session: TouchDragSession = {
      pointerId: event.pointerId,
      startScreenX: event.screenX,
      startScreenY: event.screenY,
      windowOriginX: 0,
      windowOriginY: 0,
      scaleFactor: window.devicePixelRatio || 1,
      dragging: false,
      ready: false,
    }
    sessionRef.current = session

    try {
      event.currentTarget.setPointerCapture(event.pointerId)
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
          return
        }
        session.windowOriginX = origin.x
        session.windowOriginY = origin.y
        session.scaleFactor = scaleFactor
        session.ready = true
      })
      .catch(() => {
        if (sessionRef.current === session) {
          sessionRef.current = null
        }
      })
  }, [])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current
    if (!session || session.pointerId !== event.pointerId || !session.ready) {
      return
    }

    const deltaX = event.screenX - session.startScreenX
    const deltaY = event.screenY - session.startScreenY

    if (!session.dragging) {
      if (Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) {
        return
      }
      session.dragging = true
    }

    const targetX = Math.round(session.windowOriginX + deltaX * session.scaleFactor)
    const targetY = Math.round(session.windowOriginY + deltaY * session.scaleFactor)
    nextPositionRef.current = new PhysicalPosition(targetX, targetY)

    if (frameIdRef.current !== null) {
      return
    }

    frameIdRef.current = requestAnimationFrame(() => {
      frameIdRef.current = null
      const position = nextPositionRef.current
      nextPositionRef.current = null
      if (!position || sessionRef.current !== session) {
        return
      }
      void getCurrentWindow()
        .setPosition(position)
        .catch(() => { })
    })
  }, [])

  useEffect(() => {
    return () => {
      cancelScheduledMove()
      sessionRef.current = null
    }
  }, [cancelScheduledMove])

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: finishDrag,
    onPointerCancel: finishDrag,
  }
}
