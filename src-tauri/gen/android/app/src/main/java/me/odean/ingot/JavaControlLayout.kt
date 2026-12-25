package me.odean.ingot

import android.content.Context
import android.util.AtomicFile
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import java.io.File
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Exact control schemes from Horizon Android's `crates/horizon-client-render/src/touch/layout.rs`.
 */
enum class HorizonControlMode(val index: Int, val title: String) {
  CROSSHAIR(0, "Joystick & aim crosshair"),
  TAP(1, "Joystick & tap to interact"),
  DPAD(2, "D-Pad & tap to interact");

  companion object {
    val SCHEMES = listOf(
      Triple(CROSSHAIR, false, "Joystick & aim crosshair"),
      Triple(TAP, false, "Joystick & tap to interact"),
      Triple(DPAD, false, "D-Pad & tap to interact"),
      Triple(DPAD, true, "D-Pad & aim crosshair"),
    )

    fun fromIndex(index: Int): HorizonControlMode {
      return entries.firstOrNull { it.index == index } ?: CROSSHAIR
    }
  }
}

enum class HorizonControl(val displayName: String) {
  MOVE("Movement"),
  SPRINT("Sprint"),
  JUMP("Jump / fly up"),
  SNEAK("Sneak / fly down"),
  ATTACK("Attack / mine"),
  USE("Use / place"),
  CHAT("Chat"),
  PAUSE("Pause"),
  SETTINGS("Touch settings"),
  INVENTORY("Inventory"),
  DEBUG("Debug overlay (F3)"),
  PERSPECTIVE("Camera perspective (F5)"),
  OFFHAND("Swap hands"),
  SHIELD("Raise shield"),
  DROP("Hold to drop (Q)"),
}

enum class HorizonCustomAction(
  val title: String,
  val shortLabel: String,
  val keyCode: Int = 0,
  val mouseButton: Int = 0,
) {
  DROP("Hold to drop (Q)", "Drop", keyCode = KeyEvent.KEYCODE_Q),
  SWAP_OFFHAND("Swap hands (F)", "Swap", keyCode = KeyEvent.KEYCODE_F),
  PICK_BLOCK("Pick block (Mid)", "Pick", mouseButton = MotionEvent.BUTTON_TERTIARY),
  HIDE_HUD("Hide HUD (F1)", "F1", keyCode = KeyEvent.KEYCODE_F1),
  SCREENSHOT("Screenshot (F2)", "F2", keyCode = KeyEvent.KEYCODE_F2),
  PLAYER_LIST("Player list (Tab)", "Tab", keyCode = KeyEvent.KEYCODE_TAB),
  COMMAND("Command (/)", "/", keyCode = KeyEvent.KEYCODE_SLASH),
  CHAT("Chat (T)", "Chat", keyCode = KeyEvent.KEYCODE_T),
  DEBUG("Debug (F3)", "F3", keyCode = KeyEvent.KEYCODE_F3),
  PERSPECTIVE("Perspective (F5)", "F5", keyCode = KeyEvent.KEYCODE_F5),
  FULLSCREEN("F11", "F11", keyCode = KeyEvent.KEYCODE_F11),
  INVENTORY("Inventory (E)", "Inv", keyCode = KeyEvent.KEYCODE_E),
  SHIFT("Shift", "Shift", keyCode = KeyEvent.KEYCODE_SHIFT_LEFT),
  CTRL("Ctrl", "Ctrl", keyCode = KeyEvent.KEYCODE_CTRL_LEFT),
  ADVANCEMENTS("Advancements (L)", "Adv", keyCode = KeyEvent.KEYCODE_L),
  ENTER("Enter", "Enter", keyCode = KeyEvent.KEYCODE_ENTER),
  HOTBAR_1("Hotbar 1", "1", keyCode = KeyEvent.KEYCODE_1),
  HOTBAR_2("Hotbar 2", "2", keyCode = KeyEvent.KEYCODE_2),
  HOTBAR_3("Hotbar 3", "3", keyCode = KeyEvent.KEYCODE_3),
  HOTBAR_4("Hotbar 4", "4", keyCode = KeyEvent.KEYCODE_4),
  HOTBAR_5("Hotbar 5", "5", keyCode = KeyEvent.KEYCODE_5),
  HOTBAR_6("Hotbar 6", "6", keyCode = KeyEvent.KEYCODE_6),
  HOTBAR_7("Hotbar 7", "7", keyCode = KeyEvent.KEYCODE_7),
  HOTBAR_8("Hotbar 8", "8", keyCode = KeyEvent.KEYCODE_8),
  HOTBAR_9("Hotbar 9", "9", keyCode = KeyEvent.KEYCODE_9),
}

data class HorizonPlacement(
  val centerX: Float,
  val centerY: Float,
  val size: Float,
  val opacity: Float = 0.65f,
) {
  fun sanitized(): HorizonPlacement {
    return HorizonPlacement(
      centerX = centerX.finiteOr(0.5f).coerceIn(0.025f, 0.975f),
      centerY = centerY.finiteOr(0.5f).coerceIn(0.025f, 0.975f),
      size = size.finiteOr(0.15f).coerceIn(0.045f, 0.45f),
      opacity = opacity.finiteOr(0.65f).coerceIn(0.0f, 1.0f),
    )
  }

  fun toJson(): JSONObject {
    return JSONObject()
      .put("center", JSONArray().put(centerX.toDouble()).put(centerY.toDouble()))
      .put("size", size.toDouble())
      .put("opacity", opacity.toDouble())
  }

  companion object {
    fun fromJson(json: JSONObject?, fallback: HorizonPlacement): HorizonPlacement {
      if (json == null) return fallback
      val center = json.optJSONArray("center")
      val cx = if (center != null && center.length() >= 2) center.optDouble(0, fallback.centerX.toDouble()).toFloat() else fallback.centerX
      val cy = if (center != null && center.length() >= 2) center.optDouble(1, fallback.centerY.toDouble()).toFloat() else fallback.centerY
      return HorizonPlacement(
        centerX = cx,
        centerY = cy,
        size = json.optDouble("size", fallback.size.toDouble()).toFloat(),
        opacity = json.optDouble("opacity", fallback.opacity.toDouble()).toFloat(),
      ).sanitized()
    }
  }
}

data class HorizonCustomButton(
  val id: String = UUID.randomUUID().toString(),
  val action: HorizonCustomAction,
  val layouts: List<HorizonPlacement>,
) {
  fun sanitized(): HorizonCustomButton {
    val cleanLayouts = if (layouts.size == 3) {
      layouts.map { it.sanitized() }
    } else {
      val first = layouts.firstOrNull()?.sanitized() ?: HorizonPlacement(0.68f, 0.35f, 0.105f)
      listOf(first, first, first)
    }
    return copy(layouts = cleanLayouts)
  }

  companion object {
    fun create(action: HorizonCustomAction, index: Int): HorizonCustomButton {
      val placement = HorizonPlacement(
        centerX = (0.68f + (index % 3) * 0.10f).coerceIn(0.1f, 0.9f),
        centerY = (0.35f + ((index / 3) % 3) * 0.12f).coerceIn(0.15f, 0.85f),
        size = 0.105f,
        opacity = 0.65f,
      )
      return HorizonCustomButton(action = action, layouts = listOf(placement, placement, placement))
    }
  }
}

data class HorizonTouchSettings(
  val mode: HorizonControlMode = HorizonControlMode.CROSSHAIR,
  val splitControls: Boolean = false,
  val leftHanded: Boolean = false,
  val sprintWithJoystick: Boolean = false,
  val sprintButton: Boolean = true,
  val sprintToggle: Boolean = false,
  val swapJumpSneak: Boolean = false,
  val offhandButton: Boolean = false,
  val shieldButton: Boolean = false,
  val sensitivity: Float = 1.0f,
  val sensitivityHorizontal: Float = 1.0f,
  val sensitivityVertical: Float = 1.0f,
  val tapHotbar: Boolean = true,
  val invertYLook: Boolean = false,
  val buttonScale: Float = 1.0f,
  val buttonVisibility: IntArray = IntArray(HorizonControl.entries.size),
  val layouts: List<List<HorizonPlacement>> = defaultHorizonLayouts(),
  val customButtons: List<HorizonCustomButton> = emptyList(),
) {
  fun crosshair(): Boolean {
    return mode == HorizonControlMode.CROSSHAIR || splitControls
  }

  fun isVisible(control: HorizonControl): Boolean {
    when (buttonVisibility.getOrNull(control.ordinal) ?: 0) {
      1 -> return true
      2 -> return false
    }
    return when (control) {
      HorizonControl.DROP -> customButtons.none { it.action == HorizonCustomAction.DROP }
      HorizonControl.OFFHAND -> offhandButton
      HorizonControl.SHIELD -> shieldButton
      HorizonControl.ATTACK, HorizonControl.USE -> crosshair()
      HorizonControl.SPRINT -> sprintButton && mode != HorizonControlMode.DPAD && !sprintWithJoystick
      else -> true
    }
  }

  fun slot(control: HorizonControl): Int {
    if (mode == HorizonControlMode.DPAD && swapJumpSneak) {
      if (control == HorizonControl.JUMP) return HorizonControl.SNEAK.ordinal
      if (control == HorizonControl.SNEAK) return HorizonControl.JUMP.ordinal
    }
    return control.ordinal
  }

  fun placement(control: HorizonControl, aspect: Float): HorizonPlacement {
    val base = layouts[mode.index][slot(control)]
    return fitPlacement(base, aspect)
  }

  fun customPlacement(button: HorizonCustomButton, aspect: Float): HorizonPlacement {
    val base = button.layouts[mode.index]
    return fitPlacement(base, aspect)
  }

  private fun fitPlacement(raw: HorizonPlacement, aspect: Float): HorizonPlacement {
    val safeAspect = aspect.coerceAtLeast(0.1f)
    val scaledSize = (raw.size * buttonScale).coerceAtMost(safeAspect).coerceAtMost(1.0f)
    val halfX = scaledSize / safeAspect / 2.0f
    val halfY = scaledSize / 2.0f
    val rawCenterX = if (leftHanded) 1.0f - raw.centerX else raw.centerX
    val cx = if (halfX >= 0.5f) 0.5f else rawCenterX.coerceIn(halfX, 1.0f - halfX)
    val cy = if (halfY >= 0.5f) 0.5f else raw.centerY.coerceIn(halfY, 1.0f - halfY)
    return HorizonPlacement(cx, cy, scaledSize, raw.opacity)
  }

  fun withUpdatedPlacement(control: HorizonControl, updated: HorizonPlacement, applyAll: Boolean): HorizonTouchSettings {
    val targetSlot = slot(control)
    val nextLayouts = layouts.mapIndexed { modeIdx, row ->
      if (modeIdx != mode.index) {
        row
      } else {
        row.mapIndexed { controlIdx, existing ->
          if (applyAll) {
            existing.copy(size = updated.size, opacity = updated.opacity).sanitized()
          } else if (controlIdx == targetSlot) {
            updated.sanitized()
          } else {
            existing
          }
        }
      }
    }
    return copy(layouts = nextLayouts)
  }

  fun withResetCurrentMode(): HorizonTouchSettings {
    val defaults = defaultHorizonLayouts()[mode.index]
    val nextLayouts = layouts.mapIndexed { idx, row -> if (idx == mode.index) defaults else row }
    val nextCustom = customButtons.mapIndexed { idx, btn ->
      val defaultPlace = HorizonCustomButton.create(btn.action, idx).layouts[mode.index]
      val updated = btn.layouts.toMutableList()
      updated[mode.index] = defaultPlace
      btn.copy(layouts = updated)
    }
    return copy(
      layouts = nextLayouts,
      buttonVisibility = IntArray(HorizonControl.entries.size),
      customButtons = nextCustom,
    )
  }

  fun withVisibility(control: HorizonControl, visible: Boolean): HorizonTouchSettings {
    val next = buttonVisibility.copyOf()
    next[control.ordinal] = if (visible) 1 else 2
    return copy(buttonVisibility = next)
  }

  fun deepCopy(): HorizonTouchSettings {
    return copy(
      buttonVisibility = buttonVisibility.copyOf(),
      layouts = layouts.map { row -> row.map { it } },
      customButtons = customButtons.map { btn -> btn.copy(layouts = btn.layouts.map { it }) },
    )
  }

  fun sanitized(): HorizonTouchSettings {
    val cleanMode = if (mode == HorizonControlMode.TAP && splitControls) HorizonControlMode.CROSSHAIR else mode
    val cleanSplit = if (mode == HorizonControlMode.TAP && splitControls) false else splitControls
    val defaults = defaultHorizonLayouts()
    val cleanLayouts = List(3) { modeIdx ->
      val src = layouts.getOrNull(modeIdx)
      List(HorizonControl.entries.size) { ctrlIdx ->
        (src?.getOrNull(ctrlIdx) ?: defaults[modeIdx][ctrlIdx]).sanitized()
      }
    }
    val cleanVisibility = IntArray(HorizonControl.entries.size) { idx ->
      (buttonVisibility.getOrNull(idx) ?: 0).coerceIn(0, 2)
    }
    return copy(
      mode = cleanMode,
      splitControls = cleanSplit,
      sensitivity = sensitivity.finiteOr(1.0f).coerceIn(0.1f, 3.0f),
      sensitivityHorizontal = sensitivityHorizontal.finiteOr(1.0f).coerceIn(0.1f, 3.0f),
      sensitivityVertical = sensitivityVertical.finiteOr(1.0f).coerceIn(0.1f, 3.0f),
      buttonScale = buttonScale.finiteOr(1.0f).coerceIn(0.5f, 2.0f),
      buttonVisibility = cleanVisibility,
      layouts = cleanLayouts,
      customButtons = customButtons.take(32).map { it.sanitized() },
    )
  }
}

private fun Float.finiteOr(fallback: Float): Float {
  return if (isFinite()) this else fallback
}

/**
 * Adapted from Horizon Android's `Settings::default()` in `touch/layout.rs`.
 */
fun defaultHorizonLayouts(): List<List<HorizonPlacement>> {
  val base = listOf(
    HorizonPlacement(0.13f, 0.76f, 0.32f),  // MOVE
    HorizonPlacement(0.72f, 0.78f, 0.105f), // SPRINT
    HorizonPlacement(0.92f, 0.78f, 0.16f),  // JUMP
    HorizonPlacement(0.81f, 0.86f, 0.115f), // SNEAK
    HorizonPlacement(0.80f, 0.64f, 0.16f),  // ATTACK
    HorizonPlacement(0.92f, 0.52f, 0.16f),  // USE
    HorizonPlacement(0.46f, 0.055f, 0.075f), // CHAT
    HorizonPlacement(0.50f, 0.055f, 0.075f), // PAUSE
    HorizonPlacement(0.54f, 0.055f, 0.075f), // SETTINGS
    HorizonPlacement(0.75f, 0.91f, 0.075f), // INVENTORY
    HorizonPlacement(0.42f, 0.055f, 0.075f), // DEBUG
    HorizonPlacement(0.58f, 0.055f, 0.075f), // PERSPECTIVE
    HorizonPlacement(0.68f, 0.80f, 0.09f),  // OFFHAND
    HorizonPlacement(0.92f, 0.36f, 0.12f),  // SHIELD
    HorizonPlacement(0.80f, 0.45f, 0.115f), // DROP
  )
  val dpad = base.toMutableList()
  dpad[HorizonControl.SNEAK.ordinal] = HorizonPlacement(0.13f, 0.76f, 0.10f)
  dpad[HorizonControl.JUMP.ordinal] = HorizonPlacement(0.90f, 0.78f, 0.14f)
  return listOf(base, base, dpad)
}

class JavaControlLayoutStore(context: Context) {
  companion object {
    private const val TAG = "IngotHorizonControls"
    private const val VERSION = 3
  }

  private val directory = File(context.filesDir, "java-controls")
  private val file = AtomicFile(File(directory, "horizon-touch.json"))

  fun load(): HorizonTouchSettings {
    if (!file.baseFile.isFile) {
      return HorizonTouchSettings()
    }
    return try {
      val json = JSONObject(file.openRead().bufferedReader().use { it.readText() })
      if (json.optInt("version", 0) != VERSION) {
        return HorizonTouchSettings()
      }
      val defaults = defaultHorizonLayouts()
      val layoutsJson = json.optJSONArray("layouts")
      val layouts = List(3) { modeIdx ->
        val rowJson = layoutsJson?.optJSONArray(modeIdx)
        List(HorizonControl.entries.size) { ctrlIdx ->
          HorizonPlacement.fromJson(rowJson?.optJSONObject(ctrlIdx), defaults[modeIdx][ctrlIdx])
        }
      }
      val visibilityJson = json.optJSONArray("buttonVisibility")
      val visibility = IntArray(HorizonControl.entries.size) { idx ->
        visibilityJson?.optInt(idx, 0) ?: 0
      }
      val customJson = json.optJSONArray("customButtons")
      val customButtons = ArrayList<HorizonCustomButton>()
      if (customJson != null) {
        for (i in 0 until customJson.length()) {
          val item = customJson.optJSONObject(i) ?: continue
          val actionName = item.optString("action", "")
          val action = HorizonCustomAction.entries.firstOrNull { it.name == actionName } ?: continue
          val btnLayoutsJson = item.optJSONArray("layouts")
          val fallback = HorizonPlacement(0.68f, 0.35f, 0.105f)
          val btnLayouts = List(3) { idx ->
            HorizonPlacement.fromJson(btnLayoutsJson?.optJSONObject(idx), fallback)
          }
          customButtons.add(
            HorizonCustomButton(
              id = item.optString("id", UUID.randomUUID().toString()).ifBlank { UUID.randomUUID().toString() },
              action = action,
              layouts = btnLayouts,
            ),
          )
        }
      }
      HorizonTouchSettings(
        mode = HorizonControlMode.fromIndex(json.optInt("mode", 0)),
        splitControls = json.optBoolean("splitControls", false),
        leftHanded = json.optBoolean("leftHanded", false),
        sprintWithJoystick = json.optBoolean("sprintWithJoystick", false),
        sprintButton = json.optBoolean("sprintButton", true),
        sprintToggle = json.optBoolean("sprintToggle", false),
        swapJumpSneak = json.optBoolean("swapJumpSneak", false),
        offhandButton = json.optBoolean("offhandButton", false),
        shieldButton = json.optBoolean("shieldButton", false),
        sensitivity = json.optDouble("sensitivity", 1.0).toFloat(),
        sensitivityHorizontal = json.optDouble("sensitivityHorizontal", 1.0).toFloat(),
        sensitivityVertical = json.optDouble("sensitivityVertical", 1.0).toFloat(),
        tapHotbar = json.optBoolean("tapHotbar", true),
        invertYLook = json.optBoolean("invertYLook", false),
        buttonScale = json.optDouble("buttonScale", 1.0).toFloat(),
        buttonVisibility = visibility,
        layouts = layouts,
        customButtons = customButtons,
      ).sanitized()
    } catch (error: Exception) {
      Log.w(TAG, "Failed to load Horizon touch settings; using defaults", error)
      HorizonTouchSettings()
    }
  }

  fun save(settings: HorizonTouchSettings) {
    val clean = settings.sanitized()
    if (!directory.isDirectory && !directory.mkdirs()) {
      throw IllegalStateException("Could not create Horizon control storage directory.")
    }
    val layoutsArray = JSONArray()
    for (row in clean.layouts) {
      val rowArray = JSONArray()
      for (placement in row) {
        rowArray.put(placement.toJson())
      }
      layoutsArray.put(rowArray)
    }
    val visibilityArray = JSONArray()
    for (v in clean.buttonVisibility) {
      visibilityArray.put(v)
    }
    val customArray = JSONArray()
    for (btn in clean.customButtons) {
      val btnLayouts = JSONArray()
      for (p in btn.layouts) {
        btnLayouts.put(p.toJson())
      }
      customArray.put(
        JSONObject()
          .put("id", btn.id)
          .put("action", btn.action.name)
          .put("layouts", btnLayouts),
      )
    }
    val root = JSONObject()
      .put("version", VERSION)
      .put("mode", clean.mode.index)
      .put("splitControls", clean.splitControls)
      .put("leftHanded", clean.leftHanded)
      .put("sprintWithJoystick", clean.sprintWithJoystick)
      .put("sprintButton", clean.sprintButton)
      .put("sprintToggle", clean.sprintToggle)
      .put("swapJumpSneak", clean.swapJumpSneak)
      .put("offhandButton", clean.offhandButton)
      .put("shieldButton", clean.shieldButton)
      .put("sensitivity", clean.sensitivity.toDouble())
      .put("sensitivityHorizontal", clean.sensitivityHorizontal.toDouble())
      .put("sensitivityVertical", clean.sensitivityVertical.toDouble())
      .put("tapHotbar", clean.tapHotbar)
      .put("invertYLook", clean.invertYLook)
      .put("buttonScale", clean.buttonScale.toDouble())
      .put("buttonVisibility", visibilityArray)
      .put("layouts", layoutsArray)
      .put("customButtons", customArray)

    val stream = file.startWrite()
    try {
      stream.bufferedWriter().use { it.write(root.toString()) }
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }
}
