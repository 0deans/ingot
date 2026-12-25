package me.odean.ingot

import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class JavaInputTest {
  @Test fun backSendsOneEscapeTapOnlyWhenTheGameIsReady() {
    val keys = mutableListOf<Int>()
    handleGameBack(false) { keys.add(it) }
    assertTrue(keys.isEmpty())
    handleGameBack(true) { keys.add(it) }
    assertEquals(listOf(KeyEvent.KEYCODE_ESCAPE), keys)
  }

  @get:Rule val instance = TemporaryFolder()

  @Test fun hotbarTracksSavedScaleChangesInOneSession() {
    val options = instance.newFile("options.txt")
    val scale = MinecraftGuiScale(options)
    fun slot() = hotbarSlot(2400, 1080, scale.value, 1040, 1060)

    options.writeText("guiScale:0\n")
    scale.refresh()
    assertEquals(2, slot())
    options.writeText("fullscreen:false\nguiScale:2\n")
    scale.refresh()
    assertEquals(0, slot())
    options.writeText("guiScale:1\n")
    scale.refresh()
    assertNull(slot())
    val replacement = instance.newFile("options.tmp")
    replacement.writeText("guiScale:0\n")
    java.nio.file.Files.move(replacement.toPath(), options.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
    scale.refresh()
    assertEquals(2, slot())
  }

  @Test fun incompleteOrInvalidOptionsKeepLastValidScale() {
    val options = instance.newFile("options.txt")
    val scale = MinecraftGuiScale(options)
    options.writeText("guiScale:3")
    scale.refresh()
    for (text in listOf("", "guiScale:", "guiScale:-1", "guiScale:invalid")) {
      options.writeText(text)
      assertFalse(scale.refresh())
      assertEquals(3, scale.value)
    }
  }

  @Test fun penAndFingerOverrideMouseSource() {
    for (tool in listOf(MotionEvent.TOOL_TYPE_FINGER, MotionEvent.TOOL_TYPE_STYLUS, MotionEvent.TOOL_TYPE_ERASER)) {
      assertFalse(isMouseTool(tool, mouseSource = true))
    }
    assertTrue(isMouseTool(MotionEvent.TOOL_TYPE_MOUSE, mouseSource = false))
    assertTrue(isMouseTool(MotionEvent.TOOL_TYPE_UNKNOWN, mouseSource = true))
  }

  @Test fun compositePenDevicesDoNotActivateDesktopMode() {
    assertTrue(hasPenSource(InputDevice.SOURCE_MOUSE or InputDevice.SOURCE_STYLUS))
    assertTrue(hasPenSource(InputDevice.SOURCE_BLUETOOTH_STYLUS or InputDevice.SOURCE_KEYBOARD))
    assertFalse(hasPenSource(InputDevice.SOURCE_MOUSE or InputDevice.SOURCE_KEYBOARD))
  }

  @Test fun sprintAndCtrlPreventStackDrops() {
    val ctrl = HorizonCustomButton.create(HorizonCustomAction.CTRL, 0)
    fun blocked(
      meta: Int = 0,
      latched: Boolean = false,
      auto: Boolean = false,
      held: Set<HorizonControl> = emptySet(),
      custom: Set<String> = emptySet(),
    ) = dropWouldUseCtrl(meta, latched, auto, held, custom, listOf(ctrl))

    assertFalse(blocked())
    assertTrue(blocked(meta = KeyEvent.META_CTRL_RIGHT_ON))
    assertTrue(blocked(latched = true))
    assertTrue(blocked(auto = true))
    assertTrue(blocked(held = setOf(HorizonControl.SPRINT)))
    assertTrue(blocked(custom = setOf(ctrl.id)))
  }

  @Test fun hotbarUsesActualSurfaceAndGuiScale() {
    for (slot in 0..8) {
      assertEquals(slot, hotbarSlot(2400, 1080, 0, 880 + slot * 80, 1040))
    }
    assertNull(hotbarSlot(2400, 1080, 0, 840 - 1, 1040))
    assertNull(hotbarSlot(2400, 1080, 0, 1560, 1040))
    assertNull(hotbarSlot(2400, 1080, 0, 1200, 991))
    assertEquals(0, hotbarSlot(2400, 1080, 2, 1040, 1060))
    assertEquals(8, hotbarSlot(2340, 930, 0, 1410, 910))
  }

  @Test fun hotbarIgnoresOtherFingersAndAbortedTaps() {
    val tap = HotbarTap()
    tap.start(7, 2)
    assertNull(tap.finish(1, 2))
    assertEquals(2, tap.finish(7, 2))
    assertNull(tap.finish(7, 2))
    tap.start(7, 2)
    assertNull(tap.finish(7, 3))
    tap.start(7, 2)
    tap.cancel()
    assertNull(tap.finish(7, 2))
  }

  @Test fun existingLayoutsKeepTheirSlots() {
    assertEquals(13, HorizonControl.SHIELD.ordinal)
    for (mode in HorizonControlMode.entries) {
      val settings = HorizonTouchSettings(mode = mode)
      assertTrue(settings.isVisible(HorizonControl.DROP))
      val custom = HorizonCustomButton.create(HorizonCustomAction.DROP, 0)
      assertFalse(settings.copy(customButtons = listOf(custom)).isVisible(HorizonControl.DROP))
      assertTrue(settings.placement(HorizonControl.DROP, 2f).size > 0f)
    }
  }

  @Test fun dropRequiresOneUninterruptedHold() {
    val hold = DropHold()
    hold.start(3, 100)
    assertFalse(hold.finish(3, 599))
    hold.start(3, 100)
    hold.cancel()
    assertFalse(hold.finish(3, 800))
    hold.start(3, 100)
    assertFalse(hold.finish(4, 800))
    hold.start(3, 100)
    assertTrue(hold.finish(3, 600))
    assertFalse(hold.finish(3, 900))
  }
}
