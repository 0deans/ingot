package me.odean.ingot

import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent

internal fun handleGameBack(bridgeInitialized: Boolean, tapKey: (Int) -> Unit) {
  if (!bridgeInitialized) return
  tapKey(KeyEvent.KEYCODE_ESCAPE)
}

internal fun hasPenSource(sources: Int): Boolean {
  return sources and InputDevice.SOURCE_STYLUS == InputDevice.SOURCE_STYLUS ||
    sources and InputDevice.SOURCE_BLUETOOTH_STYLUS == InputDevice.SOURCE_BLUETOOTH_STYLUS
}

internal fun dropWouldUseCtrl(
  metaState: Int,
  sprintLatched: Boolean,
  autoSprint: Boolean,
  heldControls: Set<HorizonControl>,
  heldCustomIds: Set<String>,
  customButtons: List<HorizonCustomButton>,
): Boolean {
  if (metaState and KeyEvent.META_CTRL_MASK != 0) return true
  if (sprintLatched || autoSprint || HorizonControl.SPRINT in heldControls) return true
  return customButtons.any { it.action == HorizonCustomAction.CTRL && it.id in heldCustomIds }
}

internal fun isMouseTool(tool: Int, mouseSource: Boolean): Boolean {
  return tool == MotionEvent.TOOL_TYPE_MOUSE ||
    (tool == MotionEvent.TOOL_TYPE_UNKNOWN && mouseSource)
}

internal fun hotbarSlot(width: Int, height: Int, guiScale: Int, x: Int, y: Int): Int? {
  // Vanilla keeps at least 320 x 240 GUI units and centers nine 20-unit slots.
  val maximum = minOf(width / 320, height / 240).coerceAtLeast(1)
  val scale = if (guiScale > 0) minOf(guiScale, maximum) else maximum
  if (y !in (height - 22 * scale) until height) return null
  val offset = x - width / 2 + 90 * scale
  if (offset !in 0 until 180 * scale) return null
  return offset / (20 * scale)
}

internal const val DROP_HOLD_MS = 500L

internal class DropHold {
  private var owner: Int? = null
  private var startedAt = 0L

  fun start(pointer: Int, time: Long) {
    owner = pointer
    startedAt = time
  }

  fun cancel() {
    owner = null
  }

  fun finish(pointer: Int, time: Long): Boolean {
    val ready = owner == pointer && time - startedAt >= DROP_HOLD_MS
    cancel()
    return ready
  }
}

internal class HotbarTap {
  private var pointerId: Int? = null
  private var selectedSlot = 0

  fun start(pointer: Int, slot: Int) {
    pointerId = pointer
    selectedSlot = slot
  }

  fun cancel() {
    pointerId = null
  }

  fun owns(pointer: Int): Boolean = pointerId == pointer

  fun finish(pointer: Int, slot: Int?): Int? {
    if (!owns(pointer)) return null
    cancel()
    return slot?.takeIf { it == selectedSlot }
  }
}
