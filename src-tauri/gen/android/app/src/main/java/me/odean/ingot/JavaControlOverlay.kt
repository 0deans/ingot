package me.odean.ingot

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.roundToInt

/**
 * Native Android View port of Horizon Android's actual touch controls
 * (`crates/horizon-client-render/src/touch.rs`, `touch/layout.rs`, `touch/editor.rs`).
 *
 * Every control is mounted directly on the root `FrameLayout` so multi-touch between
 * movement, camera look, and action buttons works independently.
 */
class JavaControlOverlay(
  private val activity: Activity,
  private val root: FrameLayout,
  private val layoutStore: JavaControlLayoutStore,
  private val onKeyEvent: (androidKeyCode: Int, pressed: Boolean, charCode: Char) -> Unit,
  private val onMouseButton: (motionButton: Int, pressed: Boolean) -> Unit,
  private val canDrop: () -> Boolean,
  private val onToggleKeyboard: () -> Unit,
  private val onReleaseAll: () -> Unit,
  private val onForceClose: () -> Unit,
) {
  companion object {
    private const val MAX_CUSTOM_BUTTONS = 32
    private const val MOVE_DEADZONE = 0.25f
    private const val DOUBLE_TAP_MS = 320L

    private val CUSTOM_KEYCODES = listOf(
      "F1 (Hide HUD)" to KeyEvent.KEYCODE_F1,
      "F2 (Screenshot)" to KeyEvent.KEYCODE_F2,
      "F3 (Debug)" to KeyEvent.KEYCODE_F3,
      "F4" to KeyEvent.KEYCODE_F4,
      "F5 (Perspective)" to KeyEvent.KEYCODE_F5,
      "F6" to KeyEvent.KEYCODE_F6,
      "F7" to KeyEvent.KEYCODE_F7,
      "F8" to KeyEvent.KEYCODE_F8,
      "F9" to KeyEvent.KEYCODE_F9,
      "F10" to KeyEvent.KEYCODE_F10,
      "F11 (Fullscreen)" to KeyEvent.KEYCODE_F11,
      "F12" to KeyEvent.KEYCODE_F12,
      "F (Swap hands)" to KeyEvent.KEYCODE_F,
      "T (Chat)" to KeyEvent.KEYCODE_T,
      "/ (Command)" to KeyEvent.KEYCODE_SLASH,
      "Tab (Players)" to KeyEvent.KEYCODE_TAB,
      "Enter" to KeyEvent.KEYCODE_ENTER,
      "Backspace" to KeyEvent.KEYCODE_DEL,
      "Left Shift" to KeyEvent.KEYCODE_SHIFT_LEFT,
      "Left Ctrl" to KeyEvent.KEYCODE_CTRL_LEFT,
      "Left Alt" to KeyEvent.KEYCODE_ALT_LEFT,
      "1" to KeyEvent.KEYCODE_1,
      "2" to KeyEvent.KEYCODE_2,
      "3" to KeyEvent.KEYCODE_3,
      "4" to KeyEvent.KEYCODE_4,
      "5" to KeyEvent.KEYCODE_5,
      "6" to KeyEvent.KEYCODE_6,
      "7" to KeyEvent.KEYCODE_7,
      "8" to KeyEvent.KEYCODE_8,
      "9" to KeyEvent.KEYCODE_9,
    )
  }

  @Volatile var settings: HorizonTouchSettings = layoutStore.load()
    private set

  private val sprites = JavaControlSprites(activity) {
    rebuildViews()
  }

  private val controlViews = ArrayList<View>()
  private val editorViews = ArrayList<View>()
  private val touchSlopPx = ViewConfiguration.get(activity).scaledTouchSlop

  private var touchControlsVisible = true
  private var isEditing = false
  private var editorOriginal: HorizonTouchSettings? = null
  private var selectedControl: HorizonControl? = null
  private var selectedCustomId: String? = null
  private var editorOption: Int? = null // 0 = size, 1 = opacity
  private var editorApplyAll = false

  // Active movement/action states
  private var moveLeft = false
  private var moveRight = false
  private var moveUp = false
  private var moveDown = false
  private var autoSprintActive = false
  private var sprintLatched = false
  private var sneakLatched = false
  private var lastSneakTapMs = 0L
  private val heldControls = HashSet<HorizonControl>()
  private val heldCustomIds = HashSet<String>()

  fun attach() {
    root.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
      if (sprites.isReady && (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop)) {
        root.post { rebuildViews() }
      }
    }
    sprites.start()
  }

  fun close() {
    releaseAllActive()
    sprites.close()
  }

  fun setTouchControlsVisible(visible: Boolean) {
    if (touchControlsVisible == visible) return
    touchControlsVisible = visible
    if (!visible) {
      releaseAllActive()
      if (isEditing) {
        editorOriginal?.let { settings = it }
        editorOriginal = null
        selectedControl = null
        selectedCustomId = null
        editorOption = null
        isEditing = false
      }
    }
    if (!sprites.isReady) return
    if (controlViews.isEmpty()) {
      rebuildViews()
      return
    }
    applyVisibility()
  }

  private fun applyVisibility() {
    val target = if (touchControlsVisible) View.VISIBLE else View.GONE
    for (view in controlViews) {
      view.visibility = target
    }
    for (view in editorViews) {
      view.visibility = target
    }
  }

  fun releaseAllActive() {
    cancelDrop()
    setMovementState(up = false, down = false, left = false, right = false, autoSprint = false)
    if (sprintLatched) {
      sprintLatched = false
      onKeyEvent(KeyEvent.KEYCODE_CTRL_LEFT, false, 0.toChar())
    }
    if (sneakLatched) {
      sneakLatched = false
      onKeyEvent(KeyEvent.KEYCODE_SHIFT_LEFT, false, 0.toChar())
    }
    val controlsCopy = heldControls.toList()
    heldControls.clear()
    for (control in controlsCopy) {
      dispatchControl(control, pressed = false)
    }
    val customCopy = heldCustomIds.toList()
    heldCustomIds.clear()
    for (id in customCopy) {
      val btn = settings.customButtons.firstOrNull { it.id == id } ?: continue
      dispatchCustomAction(btn.action, pressed = false)
    }
    for (view in controlViews) {
      if (view is JoystickView) {
        view.knobX = 0f
        view.knobY = 0f
      }
    }
    invalidateAllControls()
  }

  private fun dp(value: Float): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value,
      activity.resources.displayMetrics,
    ).roundToInt()
  }

  private fun dpF(value: Float): Float {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value,
      activity.resources.displayMetrics,
    )
  }

  private fun invalidateAllControls() {
    for (view in controlViews) {
      view.invalidate()
    }
  }

  private fun removeAllOverlayViews() {
    for (view in controlViews) {
      root.removeView(view)
    }
    controlViews.clear()
    for (view in editorViews) {
      root.removeView(view)
    }
    editorViews.clear()
  }

  private fun rebuildViews() {
    cancelDrop()
    removeAllOverlayViews()
    if (!sprites.isReady) return
    val w = root.width
    val h = root.height
    if (w <= 0 || h <= 0) return

    val aspect = w.toFloat() / h.toFloat()

    // Draw order matches Horizon's `Control::ALL` in `touch/layout.rs`.
    for (control in HorizonControl.entries) {
      if (!settings.isVisible(control)) continue
      val placement = settings.placement(control, aspect)
      val sizePx = (placement.size * h).roundToInt().coerceAtLeast(dp(24f))
      val leftPx = (placement.centerX * w - sizePx / 2f).roundToInt().coerceIn(0, (w - sizePx).coerceAtLeast(0))
      val topPx = (placement.centerY * h - sizePx / 2f).roundToInt().coerceIn(0, (h - sizePx).coerceAtLeast(0))

      val view: View = when (control) {
        HorizonControl.MOVE -> {
          if (settings.mode == HorizonControlMode.DPAD) {
            DpadView(activity, control, placement.opacity)
          } else {
            JoystickView(activity, control, placement.opacity)
          }
        }
        else -> SpriteButtonView(activity, control, placement.opacity)
      }

      val params = FrameLayout.LayoutParams(sizePx, sizePx).apply {
        gravity = Gravity.TOP or Gravity.START
        leftMargin = leftPx
        topMargin = topPx
      }
      view.layoutParams = params

      if (isEditing) {
        attachEditorDrag(view, control = control, customId = null)
      } else if (control == HorizonControl.DROP) {
        attachDropTouch(view)
      } else if (view is JoystickView) {
        attachJoystickTouch(view)
      } else if (view is DpadView) {
        attachDpadTouch(view)
      } else {
        attachPlayButtonTouch(view, control)
      }

      controlViews.add(view)
      root.addView(view)
    }

    for (customBtn in settings.customButtons) {
      val placement = settings.customPlacement(customBtn, aspect)
      val sizePx = (placement.size * h).roundToInt().coerceAtLeast(dp(24f))
      val leftPx = (placement.centerX * w - sizePx / 2f).roundToInt().coerceIn(0, (w - sizePx).coerceAtLeast(0))
      val topPx = (placement.centerY * h - sizePx / 2f).roundToInt().coerceIn(0, (h - sizePx).coerceAtLeast(0))

      val view = CustomSpriteButtonView(activity, customBtn, placement.opacity)
      val params = FrameLayout.LayoutParams(sizePx, sizePx).apply {
        gravity = Gravity.TOP or Gravity.START
        leftMargin = leftPx
        topMargin = topPx
      }
      view.layoutParams = params

      if (isEditing) {
        attachEditorDrag(view, control = null, customId = customBtn.id)
      } else if (customBtn.action == HorizonCustomAction.DROP) {
        attachDropTouch(view)
      } else {
        attachCustomTouch(view, customBtn.id)
      }

      controlViews.add(view)
      root.addView(view)
    }

    if (isEditing) {
      rebuildEditorChrome()
    }
    applyVisibility()
  }

  private fun effectiveOpacity(raw: Float): Float {
    return if (isEditing) raw.coerceAtLeast(0.25f) else raw
  }

  private fun attachJoystickTouch(view: JoystickView) {
    var activePointerId = MotionEvent.INVALID_POINTER_ID

    fun updateFromEvent(event: MotionEvent, pointerIndex: Int) {
      val cx = view.width / 2f
      val cy = view.height / 2f
      val radius = (view.width.coerceAtMost(view.height) / 2f).coerceAtLeast(1f)
      val rawX = (event.getX(pointerIndex) - cx) / radius
      val rawY = (cy - event.getY(pointerIndex)) / radius
      val sprint = settings.sprintWithJoystick && rawY > 1.0f
      val length = hypot(rawX, rawY).coerceAtLeast(1f)
      val lx = rawX / length
      val ly = rawY / length
      view.knobX = lx
      view.knobY = ly
      view.invalidate()
      setMovementState(
        up = ly > MOVE_DEADZONE,
        down = ly < -MOVE_DEADZONE,
        left = lx < -MOVE_DEADZONE,
        right = lx > MOVE_DEADZONE,
        autoSprint = sprint,
      )
    }

    view.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          activePointerId = event.getPointerId(0)
          updateFromEvent(event, 0)
        }
        MotionEvent.ACTION_MOVE -> {
          val index = event.findPointerIndex(activePointerId)
          if (index >= 0) {
            updateFromEvent(event, index)
          }
        }
        MotionEvent.ACTION_POINTER_UP -> {
          if (event.getPointerId(event.actionIndex) == activePointerId) {
            activePointerId = MotionEvent.INVALID_POINTER_ID
            view.knobX = 0f
            view.knobY = 0f
            view.invalidate()
            setMovementState(up = false, down = false, left = false, right = false, autoSprint = false)
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          activePointerId = MotionEvent.INVALID_POINTER_ID
          view.knobX = 0f
          view.knobY = 0f
          view.invalidate()
          setMovementState(up = false, down = false, left = false, right = false, autoSprint = false)
        }
      }
      true
    }
  }

  private fun attachDpadTouch(view: DpadView) {
    var activePointerId = MotionEvent.INVALID_POINTER_ID

    fun updateFromEvent(event: MotionEvent, pointerIndex: Int) {
      val cx = view.width / 2f
      val cy = view.height / 2f
      val radius = (view.width.coerceAtMost(view.height) / 2f).coerceAtLeast(1f)
      val nx = (event.getX(pointerIndex) - cx) / radius
      val ny = (cy - event.getY(pointerIndex)) / radius
      val threshold = 1f / 3f
      val up = ny > threshold
      val down = ny < -threshold
      val left = nx < -threshold
      val right = nx > threshold
      setMovementState(up = up, down = down, left = left, right = right, autoSprint = false)
      view.invalidate()
    }

    view.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          val x = event.getX(0)
          val y = event.getY(0)
          val w = view.width.coerceAtLeast(1)
          val h = view.height.coerceAtLeast(1)
          val inCenter = x in (w / 3f)..(w * 2f / 3f) && y in (h / 3f)..(h * 2f / 3f)
          if (inCenter) {
            return@setOnTouchListener false
          }
          activePointerId = event.getPointerId(0)
          updateFromEvent(event, 0)
        }
        MotionEvent.ACTION_MOVE -> {
          val index = event.findPointerIndex(activePointerId)
          if (index >= 0) {
            updateFromEvent(event, index)
          }
        }
        MotionEvent.ACTION_POINTER_UP -> {
          if (event.getPointerId(event.actionIndex) == activePointerId) {
            activePointerId = MotionEvent.INVALID_POINTER_ID
            setMovementState(up = false, down = false, left = false, right = false, autoSprint = false)
            view.invalidate()
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          activePointerId = MotionEvent.INVALID_POINTER_ID
          setMovementState(up = false, down = false, left = false, right = false, autoSprint = false)
          view.invalidate()
        }
      }
      true
    }
  }

  private fun setMovementState(
    up: Boolean,
    down: Boolean,
    left: Boolean,
    right: Boolean,
    autoSprint: Boolean,
  ) {
    if (up != moveUp) {
      moveUp = up
      onKeyEvent(KeyEvent.KEYCODE_W, up, 0.toChar())
    }
    if (down != moveDown) {
      moveDown = down
      onKeyEvent(KeyEvent.KEYCODE_S, down, 0.toChar())
    }
    if (left != moveLeft) {
      moveLeft = left
      onKeyEvent(KeyEvent.KEYCODE_A, left, 0.toChar())
    }
    if (right != moveRight) {
      moveRight = right
      onKeyEvent(KeyEvent.KEYCODE_D, right, 0.toChar())
    }
    if (autoSprint != autoSprintActive) {
      autoSprintActive = autoSprint
      if (!sprintLatched && !heldControls.contains(HorizonControl.SPRINT)) {
        onKeyEvent(KeyEvent.KEYCODE_CTRL_LEFT, autoSprint, 0.toChar())
      }
    }
  }

  private val dropHold = DropHold()
  private var dropView: View? = null
  private val dropReady = Runnable {
    dropView?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
  }

  fun cancelDrop() {
    dropHold.cancel()
    root.removeCallbacks(dropReady)
    dropView?.scaleX = 1f
    dropView?.scaleY = 1f
    dropView = null
  }

  private fun attachDropTouch(view: View) {
    view.contentDescription = "Hold to drop one item, then release"
    view.setOnTouchListener { _, event ->
      if (event.actionMasked == MotionEvent.ACTION_DOWN) {
        cancelDrop()
        if (!canDrop()) return@setOnTouchListener true
        dropView = view
        dropHold.start(event.getPointerId(0), event.eventTime)
        view.scaleX = 0.9f
        view.scaleY = 0.9f
        root.postDelayed(dropReady, DROP_HOLD_MS)
        return@setOnTouchListener true
      }
      if (dropView !== view) return@setOnTouchListener true
      val outside = event.x < 0 || event.y < 0 || event.x >= view.width || event.y >= view.height
      if (outside || event.pointerCount != 1 || event.flags and MotionEvent.FLAG_CANCELED != 0) {
        cancelDrop()
        return@setOnTouchListener true
      }
      when (event.actionMasked) {
        MotionEvent.ACTION_CANCEL -> cancelDrop()
        MotionEvent.ACTION_UP -> {
          val ready = dropHold.finish(event.getPointerId(0), event.eventTime)
          cancelDrop()
          if (canDrop()) finishDrop(ready, event)
        }
      }
      true
    }
  }

  private fun finishDrop(ready: Boolean, event: MotionEvent) {
    if (!ready) {
      Toast.makeText(activity, "Hold Drop for half a second, then release", Toast.LENGTH_SHORT).show()
      return
    }
    // Minecraft interprets Ctrl+Q as dropping the entire stack.
    val ctrlActive = dropWouldUseCtrl(
      event.metaState, sprintLatched, autoSprintActive, heldControls, heldCustomIds, settings.customButtons,
    )
    if (ctrlActive) {
      Toast.makeText(activity, "Release sprint or Ctrl to drop one item", Toast.LENGTH_SHORT).show()
      return
    }
    onKeyEvent(KeyEvent.KEYCODE_Q, true, 0.toChar())
    onKeyEvent(KeyEvent.KEYCODE_Q, false, 0.toChar())
  }

  private fun attachPlayButtonTouch(view: View, control: HorizonControl) {
    view.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          handleControlDown(control)
          view.invalidate()
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          handleControlUp(control)
          view.invalidate()
        }
      }
      true
    }
  }

  private fun handleControlDown(control: HorizonControl) {
    when (control) {
      HorizonControl.SETTINGS -> {
        openTouchSettingsMenu()
      }
      HorizonControl.CHAT -> {
        onKeyEvent(KeyEvent.KEYCODE_T, true, 0.toChar())
        root.postDelayed({ onKeyEvent(KeyEvent.KEYCODE_T, false, 0.toChar()) }, 33)
        onToggleKeyboard()
      }
      HorizonControl.DEBUG -> {
        heldControls.add(control)
        onKeyEvent(KeyEvent.KEYCODE_F3, true, 0.toChar())
      }
      HorizonControl.PERSPECTIVE -> {
        heldControls.add(control)
        onKeyEvent(KeyEvent.KEYCODE_F5, true, 0.toChar())
      }
      HorizonControl.PAUSE -> {
        heldControls.add(control)
        onKeyEvent(KeyEvent.KEYCODE_ESCAPE, true, 0.toChar())
      }
      HorizonControl.INVENTORY -> {
        heldControls.add(control)
        onKeyEvent(KeyEvent.KEYCODE_E, true, 0.toChar())
      }
      HorizonControl.OFFHAND -> {
        heldControls.add(control)
        onKeyEvent(KeyEvent.KEYCODE_F, true, 0.toChar())
      }
      HorizonControl.SPRINT -> {
        if (settings.sprintToggle) {
          sprintLatched = !sprintLatched
          if (!autoSprintActive) {
            onKeyEvent(KeyEvent.KEYCODE_CTRL_LEFT, sprintLatched, 0.toChar())
          }
        } else {
          heldControls.add(control)
          onKeyEvent(KeyEvent.KEYCODE_CTRL_LEFT, true, 0.toChar())
        }
      }
      HorizonControl.SNEAK -> {
        if (settings.mode == HorizonControlMode.DPAD) {
          val now = System.currentTimeMillis()
          if (now - lastSneakTapMs <= DOUBLE_TAP_MS) {
            lastSneakTapMs = 0L
            sneakLatched = !sneakLatched
            onKeyEvent(KeyEvent.KEYCODE_SHIFT_LEFT, sneakLatched, 0.toChar())
          } else {
            lastSneakTapMs = now
          }
        } else {
          sneakLatched = !sneakLatched
          onKeyEvent(KeyEvent.KEYCODE_SHIFT_LEFT, sneakLatched, 0.toChar())
        }
      }
      HorizonControl.JUMP -> {
        heldControls.add(control)
        onKeyEvent(KeyEvent.KEYCODE_SPACE, true, 0.toChar())
      }
      HorizonControl.ATTACK -> {
        heldControls.add(control)
        onMouseButton(MotionEvent.BUTTON_PRIMARY, true)
      }
      HorizonControl.USE, HorizonControl.SHIELD -> {
        heldControls.add(control)
        onMouseButton(MotionEvent.BUTTON_SECONDARY, true)
      }
      HorizonControl.MOVE, HorizonControl.DROP -> {}
    }
  }

  private fun handleControlUp(control: HorizonControl) {
    if (!heldControls.remove(control)) return
    dispatchControl(control, pressed = false)
  }

  private fun dispatchControl(control: HorizonControl, pressed: Boolean) {
    when (control) {
      HorizonControl.DEBUG -> onKeyEvent(KeyEvent.KEYCODE_F3, pressed, 0.toChar())
      HorizonControl.PERSPECTIVE -> onKeyEvent(KeyEvent.KEYCODE_F5, pressed, 0.toChar())
      HorizonControl.PAUSE -> onKeyEvent(KeyEvent.KEYCODE_ESCAPE, pressed, 0.toChar())
      HorizonControl.INVENTORY -> onKeyEvent(KeyEvent.KEYCODE_E, pressed, 0.toChar())
      HorizonControl.OFFHAND -> onKeyEvent(KeyEvent.KEYCODE_F, pressed, 0.toChar())
      HorizonControl.SPRINT -> if (!autoSprintActive) onKeyEvent(KeyEvent.KEYCODE_CTRL_LEFT, pressed, 0.toChar())
      HorizonControl.JUMP -> onKeyEvent(KeyEvent.KEYCODE_SPACE, pressed, 0.toChar())
      HorizonControl.ATTACK -> onMouseButton(MotionEvent.BUTTON_PRIMARY, pressed)
      HorizonControl.USE, HorizonControl.SHIELD -> onMouseButton(MotionEvent.BUTTON_SECONDARY, pressed)
      else -> {}
    }
  }

  private fun attachCustomTouch(view: View, customId: String) {
    view.setOnTouchListener { _, event ->
      val button = settings.customButtons.firstOrNull { it.id == customId } ?: return@setOnTouchListener true
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          heldCustomIds.add(customId)
          dispatchCustomAction(button.action, pressed = true)
          view.invalidate()
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          if (heldCustomIds.remove(customId)) {
            dispatchCustomAction(button.action, pressed = false)
          }
          view.invalidate()
        }
      }
      true
    }
  }

  private fun dispatchCustomAction(action: HorizonCustomAction, pressed: Boolean) {
    if (action.mouseButton != 0) {
      onMouseButton(action.mouseButton, pressed)
    } else if (action.keyCode != 0) {
      onKeyEvent(action.keyCode, pressed, 0.toChar())
    }
  }

  // --- Touch Settings Menu (opened from top-center Gear icon) ---

  private fun openTouchSettingsMenu() {
    val items = arrayOf(
      "Control scheme: ${currentSchemeLabel()}",
      "Customize touch layout",
      "Touch options (sensitivity, scale, toggles)",
      "Open keyboard",
      "Send custom keycode",
      "Force close",
    )
    AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
      .setTitle("Touch Controls")
      .setItems(items) { _, which ->
        when (which) {
          0 -> showSchemeDialog()
          1 -> enterEditor()
          2 -> showTouchOptionsDialog()
          3 -> onToggleKeyboard()
          4 -> showCustomKeycodeDialog()
          5 -> onForceClose()
        }
      }
      .setNegativeButton("Close", null)
      .show()
  }

  private fun currentSchemeLabel(): String {
    val match = HorizonControlMode.SCHEMES.firstOrNull {
      it.first == settings.mode && it.second == settings.splitControls
    }
    return match?.third ?: settings.mode.title
  }

  private fun showSchemeDialog() {
    val labels = HorizonControlMode.SCHEMES.map { it.third }.toTypedArray()
    val currentIdx = HorizonControlMode.SCHEMES.indexOfFirst {
      it.first == settings.mode && it.second == settings.splitControls
    }.coerceAtLeast(0)
    AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
      .setTitle("Control Scheme")
      .setSingleChoiceItems(labels, currentIdx) { dialog, which ->
        val (mode, split, _) = HorizonControlMode.SCHEMES[which]
        settings = settings.copy(mode = mode, splitControls = split).sanitized()
        saveSettingsQuietly()
        releaseAllActive()
        rebuildViews()
        dialog.dismiss()
      }
      .setNegativeButton("Cancel", null)
      .show()
  }

  private fun showTouchOptionsDialog() {
    var temp = settings.deepCopy()
    val scroll = android.widget.ScrollView(activity)
    val column = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20f), dp(12f), dp(20f), dp(8f))
    }
    scroll.addView(column)

    fun addSlider(label: String, min: Float, max: Float, current: Float, fmt: (Float) -> String, onChange: (Float) -> Unit) {
      val tv = TextView(activity).apply {
        text = "$label: ${fmt(current)}"
        setTextColor(Color.WHITE)
        setPadding(0, dp(10f), 0, dp(2f))
      }
      val steps = ((max - min) * 100f).roundToInt().coerceAtLeast(1)
      val seek = SeekBar(activity).apply {
        this.max = steps
        progress = ((current - min) * 100f).roundToInt().coerceIn(0, steps)
        setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
          override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
            val value = min + (progress / 100f)
            tv.text = "$label: ${fmt(value)}"
            onChange(value)
          }
          override fun onStartTrackingTouch(seekBar: SeekBar?) {}
          override fun onStopTrackingTouch(seekBar: SeekBar?) {}
        })
      }
      column.addView(tv)
      column.addView(seek)
    }

    fun addToggle(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
      val sw = Switch(activity).apply {
        text = label
        setTextColor(Color.WHITE)
        isChecked = checked
        setPadding(0, dp(8f), 0, dp(4f))
        setOnCheckedChangeListener { _, isChecked -> onChange(isChecked) }
      }
      column.addView(sw)
    }

    addSlider("Look sensitivity", 0.1f, 3.0f, temp.sensitivity, { "${(it * 100).roundToInt()}%" }) {
      temp = temp.copy(sensitivity = it)
    }
    addSlider("Horizontal sensitivity", 0.1f, 3.0f, temp.sensitivityHorizontal, { "${(it * 100).roundToInt()}%" }) {
      temp = temp.copy(sensitivityHorizontal = it)
    }
    addSlider("Vertical sensitivity", 0.1f, 3.0f, temp.sensitivityVertical, { "${(it * 100).roundToInt()}%" }) {
      temp = temp.copy(sensitivityVertical = it)
    }
    addSlider("Button scale", 0.5f, 2.0f, temp.buttonScale, { "${(it * 100).roundToInt()}%" }) {
      temp = temp.copy(buttonScale = it)
    }
    addToggle("Tap vanilla hotbar to select items", temp.tapHotbar) { temp = temp.copy(tapHotbar = it) }
    addToggle("Invert Y look", temp.invertYLook) { temp = temp.copy(invertYLook = it) }
    addToggle("Left-handed layout", temp.leftHanded) { temp = temp.copy(leftHanded = it) }
    addToggle("Sprint button", temp.sprintButton) { temp = temp.copy(sprintButton = it) }
    addToggle("Sprint toggle", temp.sprintToggle) { temp = temp.copy(sprintToggle = it) }
    addToggle("Auto-sprint with joystick", temp.sprintWithJoystick) { temp = temp.copy(sprintWithJoystick = it) }
    addToggle("Swap Jump & Sneak (D-Pad)", temp.swapJumpSneak) { temp = temp.copy(swapJumpSneak = it) }
    addToggle("Swap hands button", temp.offhandButton) { temp = temp.copy(offhandButton = it) }
    addToggle("Raise shield button", temp.shieldButton) { temp = temp.copy(shieldButton = it) }

    AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
      .setTitle("Touch Options")
      .setView(scroll)
      .setPositiveButton("Save") { _, _ ->
        settings = temp.sanitized()
        saveSettingsQuietly()
        rebuildViews()
      }
      .setNegativeButton("Cancel", null)
      .show()
  }

  private fun showCustomKeycodeDialog() {
    val labels = CUSTOM_KEYCODES.map { it.first }.toTypedArray()
    AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
      .setTitle("Send Custom Keycode")
      .setItems(labels) { _, which ->
        val keyCode = CUSTOM_KEYCODES[which].second
        onKeyEvent(keyCode, true, 0.toChar())
        root.postDelayed({ onKeyEvent(keyCode, false, 0.toChar()) }, 33)
      }
      .setNegativeButton("Cancel", null)
      .show()
  }

  private fun saveSettingsQuietly() {
    try {
      layoutStore.save(settings)
    } catch (error: Exception) {
      Toast.makeText(activity, "Could not save touch settings: ${error.message}", Toast.LENGTH_LONG).show()
    }
  }

  // --- Horizon Layout Editor (`touch/editor.rs`) ---

  private fun enterEditor() {
    releaseAllActive()
    onReleaseAll()
    editorOriginal = settings.deepCopy()
    selectedControl = null
    selectedCustomId = null
    editorOption = null
    editorApplyAll = false
    isEditing = true
    rebuildViews()
  }

  private fun exitEditor(save: Boolean) {
    if (save) {
      try {
        layoutStore.save(settings)
        Toast.makeText(activity, "Layout saved", Toast.LENGTH_SHORT).show()
      } catch (error: Exception) {
        Toast.makeText(activity, "Save failed: ${error.message}", Toast.LENGTH_LONG).show()
        return
      }
    } else {
      editorOriginal?.let { settings = it }
    }
    editorOriginal = null
    selectedControl = null
    selectedCustomId = null
    editorOption = null
    isEditing = false
    rebuildViews()
  }

  private fun attachEditorDrag(view: View, control: HorizonControl?, customId: String?) {
    var downRawX = 0f
    var downRawY = 0f
    var startLeft = 0
    var startTop = 0
    var dragged = false

    view.setOnTouchListener { target, event ->
      val lp = target.layoutParams as? FrameLayout.LayoutParams ?: return@setOnTouchListener true
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downRawX = event.rawX
          downRawY = event.rawY
          startLeft = lp.leftMargin
          startTop = lp.topMargin
          dragged = false
          selectedControl = control
          selectedCustomId = customId
          editorOption = null
          target.bringToFront()
          rebuildEditorChrome()
          invalidateAllControls()
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - downRawX
          val dy = event.rawY - downRawY
          if (dragged || abs(dx) > touchSlopPx || abs(dy) > touchSlopPx) {
            dragged = true
            lp.leftMargin = (startLeft + dx.roundToInt()).coerceIn(0, (root.width - target.width).coerceAtLeast(0))
            lp.topMargin = (startTop + dy.roundToInt()).coerceIn(0, (root.height - target.height).coerceAtLeast(0))
            target.layoutParams = lp
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          if (dragged) {
            val w = root.width.coerceAtLeast(1).toFloat()
            val h = root.height.coerceAtLeast(1).toFloat()
            val rawCx = (lp.leftMargin + target.width / 2f) / w
            val cx = if (settings.leftHanded) 1f - rawCx else rawCx
            val cy = (lp.topMargin + target.height / 2f) / h
            if (control != null) {
              val existing = settings.layouts[settings.mode.index][settings.slot(control)]
              settings = settings.withUpdatedPlacement(control, existing.copy(centerX = cx, centerY = cy), applyAll = false)
            } else if (customId != null) {
              val nextCustom = settings.customButtons.map { btn ->
                if (btn.id != customId) {
                  btn
                } else {
                  val layouts = btn.layouts.toMutableList()
                  layouts[settings.mode.index] = layouts[settings.mode.index].copy(centerX = cx, centerY = cy).sanitized()
                  btn.copy(layouts = layouts)
                }
              }
              settings = settings.copy(customButtons = nextCustom)
            }
          }
        }
      }
      true
    }
  }

  private fun rebuildEditorChrome() {
    for (view in editorViews) {
      root.removeView(view)
    }
    editorViews.clear()
    if (!isEditing) return

    // Top-left Horizon editor toolbar: Done / Cancel / Reset / Add buttons...
    val toolbar = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
    }
    val row1 = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
    }
    row1.addView(createEditorChip("Done", on = false) { exitEditor(save = true) })
    row1.addView(createSpacer(6f))
    row1.addView(createEditorChip("Cancel", on = false) { exitEditor(save = false) })
    row1.addView(createSpacer(6f))
    row1.addView(createEditorChip("Reset", on = false) {
      settings = settings.withResetCurrentMode()
      selectedControl = null
      selectedCustomId = null
      editorOption = null
      rebuildViews()
    })
    toolbar.addView(row1)
    val addRow = createEditorChip("Add buttons...", on = false) { showAddButtonsDialog() }
    toolbar.addView(
      addRow,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(6f)
      },
    )

    val toolbarParams = FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      leftMargin = dp(12f)
      topMargin = dp(12f)
    }
    editorViews.add(toolbar)
    root.addView(toolbar, toolbarParams)

    val selControl = selectedControl
    val selCustom = selectedCustomId?.let { id -> settings.customButtons.firstOrNull { it.id == id } }
    if (selControl == null && selCustom == null) return

    val currentPlacement = if (selControl != null) {
      settings.layouts[settings.mode.index][settings.slot(selControl)]
    } else {
      selCustom!!.layouts[settings.mode.index]
    }
    val selectedTitle = selControl?.displayName ?: selCustom!!.action.shortLabel

    val bottomPanel = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
    }

    val activeOption = editorOption
    if (activeOption != null) {
      val sliderCard = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        background = GradientDrawable().apply {
          cornerRadius = dpF(6f)
          setColor(0xEB0F0F0F.toInt())
        }
        setPadding(dp(12f), dp(8f), dp(12f), dp(10f))
      }
      if (selControl != null) {
        sliderCard.addView(
          createEditorChip(
            if (editorApplyAll) "Apply to all: On" else "Apply to all: Off",
            on = editorApplyAll,
          ) {
            editorApplyAll = !editorApplyAll
            rebuildEditorChrome()
          },
        )
      }
      val sliderLabel = TextView(activity).apply {
        val pct = if (activeOption == 0) {
          (currentPlacement.size * 100f).roundToInt()
        } else {
          (currentPlacement.opacity * 100f).roundToInt()
        }
        text = "$selectedTitle $pct%"
        setTextColor(0xFFF5F5F5.toInt())
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        setPadding(0, dp(6f), 0, dp(2f))
      }
      val seek = SeekBar(activity).apply {
        max = 100
        progress = if (activeOption == 0) {
          (((currentPlacement.size - 0.045f) / 0.405f) * 100f).roundToInt().coerceIn(0, 100)
        } else {
          (currentPlacement.opacity * 100f).roundToInt().coerceIn(0, 100)
        }
        setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
          override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
            val fraction = progress / 100f
            val livePlacement = if (selControl != null) {
              settings.layouts[settings.mode.index][settings.slot(selControl)]
            } else {
              settings.customButtons.firstOrNull { it.id == selCustom?.id }?.layouts?.get(settings.mode.index) ?: return
            }
            val nextPlacement = if (activeOption == 0) {
              livePlacement.copy(size = 0.045f + fraction * 0.405f)
            } else {
              livePlacement.copy(opacity = fraction)
            }
            val pct = if (activeOption == 0) (nextPlacement.size * 100f).roundToInt() else (nextPlacement.opacity * 100f).roundToInt()
            sliderLabel.text = "$selectedTitle $pct%"
            if (selControl != null) {
              settings = settings.withUpdatedPlacement(selControl, nextPlacement, editorApplyAll)
            } else if (selCustom != null) {
              val nextCustom = settings.customButtons.map { btn ->
                if (btn.id != selCustom.id) {
                  btn
                } else {
                  val layouts = btn.layouts.toMutableList()
                  layouts[settings.mode.index] = nextPlacement.sanitized()
                  btn.copy(layouts = layouts)
                }
              }
              settings = settings.copy(customButtons = nextCustom)
            }
            updateControlBoundsInPlace()
          }
          override fun onStartTrackingTouch(seekBar: SeekBar?) {}
          override fun onStopTrackingTouch(seekBar: SeekBar?) {}
        })
      }
      sliderCard.addView(sliderLabel)
      sliderCard.addView(seek, LinearLayout.LayoutParams(dp(230f), ViewGroup.LayoutParams.WRAP_CONTENT))
      bottomPanel.addView(
        sliderCard,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          bottomMargin = dp(8f)
        },
      )
    }

    val optRow = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
    optRow.addView(createEditorChip("Opacity", on = editorOption == 1) {
      editorOption = if (editorOption == 1) null else 1
      rebuildEditorChrome()
    })
    optRow.addView(createSpacer(8f))
    optRow.addView(createEditorChip("Size", on = editorOption == 0) {
      editorOption = if (editorOption == 0) null else 0
      rebuildEditorChrome()
    })
    bottomPanel.addView(optRow)

    val removeBtn = createEditorChip("Remove button", on = false) {
      if (selControl != null) {
        settings = settings.withVisibility(selControl, visible = false)
      } else if (selCustom != null) {
        settings = settings.copy(customButtons = settings.customButtons.filterNot { it.id == selCustom.id })
      }
      selectedControl = null
      selectedCustomId = null
      editorOption = null
      rebuildViews()
    }
    bottomPanel.addView(
      removeBtn,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(6f)
      },
    )

    val bottomParams = FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply {
      gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
      bottomMargin = dp(14f)
    }
    editorViews.add(bottomPanel)
    root.addView(bottomPanel, bottomParams)
  }

  private fun updateControlBoundsInPlace() {
    val w = root.width
    val h = root.height
    if (w <= 0 || h <= 0) return
    val aspect = w.toFloat() / h.toFloat()
    var idx = 0
    for (control in HorizonControl.entries) {
      if (!settings.isVisible(control)) continue
      val view = controlViews.getOrNull(idx) ?: break
      val placement = settings.placement(control, aspect)
      val sizePx = (placement.size * h).roundToInt().coerceAtLeast(dp(24f))
      val lp = view.layoutParams as FrameLayout.LayoutParams
      lp.width = sizePx
      lp.height = sizePx
      lp.leftMargin = (placement.centerX * w - sizePx / 2f).roundToInt().coerceIn(0, (w - sizePx).coerceAtLeast(0))
      lp.topMargin = (placement.centerY * h - sizePx / 2f).roundToInt().coerceIn(0, (h - sizePx).coerceAtLeast(0))
      view.layoutParams = lp
      when (view) {
        is JoystickView -> view.opacity = placement.opacity
        is DpadView -> view.opacity = placement.opacity
        is SpriteButtonView -> view.opacity = placement.opacity
      }
      view.invalidate()
      idx += 1
    }
    for (btn in settings.customButtons) {
      val view = controlViews.getOrNull(idx) ?: break
      val placement = settings.customPlacement(btn, aspect)
      val sizePx = (placement.size * h).roundToInt().coerceAtLeast(dp(24f))
      val lp = view.layoutParams as FrameLayout.LayoutParams
      lp.width = sizePx
      lp.height = sizePx
      lp.leftMargin = (placement.centerX * w - sizePx / 2f).roundToInt().coerceIn(0, (w - sizePx).coerceAtLeast(0))
      lp.topMargin = (placement.centerY * h - sizePx / 2f).roundToInt().coerceIn(0, (h - sizePx).coerceAtLeast(0))
      view.layoutParams = lp
      if (view is CustomSpriteButtonView) {
        view.opacity = placement.opacity
      }
      view.invalidate()
      idx += 1
    }
  }

  private fun showAddButtonsDialog() {
    val entries = HorizonControl.entries
    val labels = Array(entries.size + 1) { i ->
      if (i < entries.size) {
        val c = entries[i]
        val shown = settings.isVisible(c)
        "${if (shown) "[-]" else "[+]"} ${c.displayName}"
      } else {
        "[+] Create custom button..."
      }
    }
    AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
      .setTitle("Add / Toggle Buttons")
      .setItems(labels) { _, which ->
        if (which < entries.size) {
          val c = entries[which]
          settings = settings.withVisibility(c, !settings.isVisible(c))
          rebuildViews()
        } else {
          showCreateCustomButtonDialog()
        }
      }
      .setNegativeButton("Close", null)
      .show()
  }

  private fun showCreateCustomButtonDialog() {
    if (settings.customButtons.size >= MAX_CUSTOM_BUTTONS) {
      Toast.makeText(activity, "Maximum $MAX_CUSTOM_BUTTONS custom buttons reached.", Toast.LENGTH_SHORT).show()
      return
    }
    val actions = HorizonCustomAction.entries
    val labels = actions.map { it.title }.toTypedArray()
    AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
      .setTitle("Create Custom Button")
      .setItems(labels) { _, which ->
        val created = HorizonCustomButton.create(actions[which], settings.customButtons.size)
        settings = settings.copy(customButtons = settings.customButtons + created)
        selectedControl = null
        selectedCustomId = created.id
        editorOption = null
        rebuildViews()
      }
      .setNegativeButton("Cancel", null)
      .show()
  }

  private fun createEditorChip(label: String, on: Boolean, onClick: () -> Unit): TextView {
    return TextView(activity).apply {
      text = label
      setTextColor(Color.rgb(35, 35, 35))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      setPadding(dp(12f), dp(7f), dp(12f), dp(7f))
      background = GradientDrawable().apply {
        cornerRadius = dpF(2f)
        setColor(if (on) Color.rgb(100, 210, 90) else Color.rgb(235, 235, 235))
        setStroke(dp(1f).coerceAtLeast(1), Color.rgb(80, 80, 80))
      }
      setOnClickListener { onClick() }
    }
  }

  private fun createSpacer(widthDp: Float): View {
    return View(activity).apply {
      layoutParams = LinearLayout.LayoutParams(dp(widthDp), 1)
    }
  }

  // --- Horizon Sprite Views ---

  private fun makePixelPaint(alpha: Float): Paint {
    return Paint().apply {
      isFilterBitmap = false
      isDither = false
      this.alpha = (alpha.coerceIn(0f, 1f) * 255f).roundToInt()
    }
  }

  private fun drawSelectionOutline(canvas: Canvas, w: Float, h: Float) {
    val p = Paint().apply {
      style = Paint.Style.STROKE
      color = Color.WHITE
      strokeWidth = dpF(1.5f).coerceAtLeast(2f)
    }
    canvas.drawRect(1f, 1f, w - 1f, h - 1f, p)
  }

  private fun drawFittedBitmap(canvas: Canvas, bitmap: Bitmap, left: Float, top: Float, width: Float, height: Float, paint: Paint) {
    val scale = (width / bitmap.width.toFloat()).coerceAtMost(height / bitmap.height.toFloat())
    val dw = bitmap.width * scale
    val dh = bitmap.height * scale
    val dst = RectF(left + (width - dw) / 2f, top + (height - dh) / 2f, left + (width + dw) / 2f, top + (height + dh) / 2f)
    canvas.drawBitmap(bitmap, null, dst, paint)
  }

  private fun drawNineSlice(canvas: Canvas, bitmap: Bitmap, borderPx: Int, width: Float, height: Float, paint: Paint) {
    val bw = bitmap.width
    val bh = bitmap.height
    val b = borderPx.coerceAtLeast(1).coerceAtMost((bw.coerceAtMost(bh)) / 2)
    val dstBorder = dpF(2f).coerceAtMost(width / 2f).coerceAtMost(height / 2f)
    val srcX = intArrayOf(0, b, bw - b, bw)
    val srcY = intArrayOf(0, b, bh - b, bh)
    val dstX = floatArrayOf(0f, dstBorder, width - dstBorder, width)
    val dstY = floatArrayOf(0f, dstBorder, height - dstBorder, height)
    for (row in 0 until 3) {
      for (col in 0 until 3) {
        val src = Rect(srcX[col], srcY[row], srcX[col + 1], srcY[row + 1])
        val dst = RectF(dstX[col], dstY[row], dstX[col + 1], dstY[row + 1])
        canvas.drawBitmap(bitmap, src, dst, paint)
      }
    }
  }

  private inner class JoystickView(
    context: Context,
    private val control: HorizonControl,
    var opacity: Float,
  ) : View(context) {
    var knobX = 0f
    var knobY = 0f

    override fun onDraw(canvas: Canvas) {
      val w = width.toFloat()
      val h = height.toFloat()
      val alpha = effectiveOpacity(opacity)
      val paint = makePixelPaint(alpha)

      val frame = sprites.get("ui/joystick_frame.png")
      val knob = sprites.get("ui/joystick_knob.png")
      if (frame != null && knob != null) {
        drawFittedBitmap(canvas, frame, 0f, 0f, w, h, paint)
        val knobSize = w * 0.34f
        val kx = w * (0.33f + knobX * 0.25f)
        val ky = h * (0.33f - knobY * 0.25f)
        drawFittedBitmap(canvas, knob, kx, ky, knobSize, knobSize, paint)
      } else {
        // Minimal clean geometric fallback matching Bedrock joystick while sprites fetch.
        val cx = w / 2f
        val cy = h / 2f
        val r = (w.coerceAtMost(h) / 2f) - 2f
        val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
          style = Paint.Style.FILL
          color = Color.argb((alpha * 90).roundToInt(), 255, 255, 255)
        }
        val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
          style = Paint.Style.STROKE
          strokeWidth = dpF(1.5f)
          color = Color.argb((alpha * 200).roundToInt(), 255, 255, 255)
        }
        canvas.drawCircle(cx, cy, r, ring)
        canvas.drawCircle(cx, cy, r, stroke)
        val thumbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
          style = Paint.Style.FILL
          color = Color.argb((alpha * 220).roundToInt(), 255, 255, 255)
        }
        canvas.drawCircle(cx + knobX * r * 0.45f, cy - knobY * r * 0.45f, r * 0.32f, thumbPaint)
      }

      if (isEditing && selectedControl == control) {
        drawSelectionOutline(canvas, w, h)
      }
    }
  }

  private inner class DpadView(
    context: Context,
    private val control: HorizonControl,
    var opacity: Float,
  ) : View(context) {
    override fun onDraw(canvas: Canvas) {
      val w = width.toFloat()
      val h = height.toFloat()
      val cell = w.coerceAtMost(h) / 3f
      val alpha = effectiveOpacity(opacity)
      val paint = makePixelPaint(alpha)

      val cardinals = listOf(
        Triple(0, -1, "up" to moveUp),
        Triple(-1, 0, "left" to moveLeft),
        Triple(1, 0, "right" to moveRight),
        Triple(0, 1, "down" to moveDown),
      )
      for ((dx, dy, pair) in cardinals) {
        val (name, pressed) = pair
        val path = "controls/$name${if (pressed) "_pressed" else ""}.png"
        val cx = (dx + 1) * cell
        val cy = (dy + 1) * cell
        val bmp = sprites.get(path)
        if (bmp != null) {
          drawFittedBitmap(canvas, bmp, cx, cy, cell, cell, paint)
        } else {
          drawFallbackDpadCell(canvas, cx, cy, cell, pressed, alpha)
        }
      }

      // Matches Horizon's `touch.rs`: show diagonal keys while their adjoining arrow is held.
      if (moveUp || moveDown) {
        val dy = if (moveUp) 0 else 2
        val prefix = if (moveUp) "up" else "down"
        for ((dx, suffix, pressed) in listOf(
          Triple(0, "left", moveLeft),
          Triple(2, "right", moveRight),
        )) {
          val path = "controls/${prefix}_$suffix${if (pressed) "_pressed" else ""}.png"
          val bmp = sprites.get(path)
          if (bmp != null) {
            drawFittedBitmap(canvas, bmp, dx * cell, dy * cell, cell, cell, paint)
          }
        }
      }

      if (isEditing && selectedControl == control) {
        drawSelectionOutline(canvas, w, h)
      }
    }

    private fun drawFallbackDpadCell(canvas: Canvas, x: Float, y: Float, size: Float, pressed: Boolean, alpha: Float) {
      val fill = Paint().apply {
        color = if (pressed) Color.argb((alpha * 220).roundToInt(), 255, 255, 255) else Color.argb((alpha * 110).roundToInt(), 30, 30, 30)
      }
      val border = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = dpF(1f)
        color = Color.argb((alpha * 200).roundToInt(), 255, 255, 255)
      }
      canvas.drawRect(x + 2f, y + 2f, x + size - 2f, y + size - 2f, fill)
      canvas.drawRect(x + 2f, y + 2f, x + size - 2f, y + size - 2f, border)
    }
  }

  private inner class SpriteButtonView(
    context: Context,
    private val control: HorizonControl,
    var opacity: Float,
  ) : View(context) {
    override fun onDraw(canvas: Canvas) {
      val w = width.toFloat()
      val h = height.toFloat()
      val alpha = effectiveOpacity(opacity)
      val paint = makePixelPaint(alpha)
      val pressed = isControlActive(control)
      val isDpad = settings.mode == HorizonControlMode.DPAD

      when (control) {
        HorizonControl.CHAT, HorizonControl.DEBUG, HorizonControl.PERSPECTIVE -> {
          val icon = sprites.topIcon(control)
          if (icon != null) {
            drawFittedBitmap(canvas, icon, 0f, 0f, w, h, paint)
          } else {
            drawTopBarFallback(canvas, w, h, alpha)
          }
        }
        HorizonControl.PAUSE, HorizonControl.SETTINGS -> {
          val frame = sprites.menuFrame()
          val glyph = sprites.get(if (control == HorizonControl.PAUSE) "ui/pause_icon.png" else "ui/gear.png")
          if (frame != null && glyph != null) {
            drawFittedBitmap(canvas, frame, 0f, 0f, w, h, paint)
            drawFittedBitmap(canvas, glyph, w * 0.23f, h * 0.23f, w * 0.54f, h * 0.54f, paint)
          } else {
            drawTopBarFallback(canvas, w, h, alpha)
          }
        }
        HorizonControl.INVENTORY -> {
          val knob = sprites.get("ui/joystick_knob.png")
          val dots = sprites.get("ui/more-dots.png")
          if (knob != null && dots != null) {
            drawFittedBitmap(canvas, knob, 0f, 0f, w, h, paint)
            drawFittedBitmap(canvas, dots, w * 0.2f, h * 0.2f, w * 0.6f, h * 0.6f, paint)
          } else {
            drawRoundIconFallback(canvas, w, h, "•••", alpha, pressed)
          }
        }
        HorizonControl.OFFHAND, HorizonControl.SHIELD, HorizonControl.DROP -> {
          val frame = sprites.menuFrame()
          if (frame != null) {
            drawFittedBitmap(canvas, frame, 0f, 0f, w, h, paint)
          } else {
            drawSquareFallback(canvas, w, h, alpha, pressed)
          }
          val label = when (control) {
            HorizonControl.OFFHAND -> "Swap"
            HorizonControl.SHIELD -> "Shield"
            else -> "Drop"
          }
          val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb((alpha * 255).roundToInt(), 255, 255, 255)
            textSize = (h * 0.26f).coerceAtLeast(dpF(9f))
            textAlign = Paint.Align.CENTER
            typeface = Typeface.DEFAULT_BOLD
          }
          val ty = h / 2f - (textPaint.descent() + textPaint.ascent()) / 2f
          canvas.drawText(label, w / 2f, ty, textPaint)
        }
        else -> {
          val basePath = when (control) {
            HorizonControl.SPRINT -> "ui/sprint"
            HorizonControl.ATTACK -> "ui/attack"
            HorizonControl.USE -> "ui/interact"
            HorizonControl.JUMP -> if (isDpad) "controls/jump_dpad" else "ui/jump"
            HorizonControl.SNEAK -> if (isDpad) "controls/sneak_dpad" else "ui/sneak"
            else -> ""
          }
          val bmp = sprites.get("$basePath${if (pressed) "_pressed" else ""}.png")
            ?: sprites.get("$basePath.png")
          if (bmp != null) {
            drawFittedBitmap(canvas, bmp, 0f, 0f, w, h, paint)
          } else {
            val fallbackGlyph = when (control) {
              HorizonControl.SPRINT -> "»"
              HorizonControl.ATTACK -> "⚔"
              HorizonControl.USE -> "◎"
              HorizonControl.JUMP -> "↑"
              HorizonControl.SNEAK -> "↓"
              else -> ""
            }
            if (isDpad) {
              drawSquareFallback(canvas, w, h, alpha, pressed, fallbackGlyph)
            } else {
              drawRoundIconFallback(canvas, w, h, fallbackGlyph, alpha, pressed)
            }
          }
        }
      }

      if (isEditing && selectedControl == control) {
        drawSelectionOutline(canvas, w, h)
      }
    }

    private fun drawTopBarFallback(canvas: Canvas, w: Float, h: Float, alpha: Float) {
      val bg = Paint().apply { color = Color.argb((alpha * 180).roundToInt(), 20, 20, 20) }
      val border = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = dpF(1f)
        color = Color.argb((alpha * 220).roundToInt(), 220, 220, 220)
      }
      canvas.drawRect(1f, 1f, w - 1f, h - 1f, bg)
      canvas.drawRect(1f, 1f, w - 1f, h - 1f, border)
      val text = when (control) {
        HorizonControl.CHAT -> "T"
        HorizonControl.DEBUG -> "F3"
        HorizonControl.PERSPECTIVE -> "F5"
        HorizonControl.PAUSE -> "||"
        HorizonControl.SETTINGS -> "⚙"
        else -> ""
      }
      val tp = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb((alpha * 255).roundToInt(), 255, 255, 255)
        textSize = (h * 0.42f).coerceAtLeast(dpF(9f))
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
      }
      canvas.drawText(text, w / 2f, h / 2f - (tp.descent() + tp.ascent()) / 2f, tp)
    }

    private fun drawRoundIconFallback(canvas: Canvas, w: Float, h: Float, glyph: String, alpha: Float, pressed: Boolean) {
      val cx = w / 2f
      val cy = h / 2f
      val r = (w.coerceAtMost(h) / 2f) - 2f
      val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = if (pressed) Color.argb((alpha * 200).roundToInt(), 255, 255, 255) else Color.argb((alpha * 110).roundToInt(), 30, 30, 30)
      }
      val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dpF(1.2f)
        color = Color.argb((alpha * 210).roundToInt(), 255, 255, 255)
      }
      canvas.drawCircle(cx, cy, r, bg)
      canvas.drawCircle(cx, cy, r, stroke)
      val tp = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = if (pressed) Color.argb((alpha * 255).roundToInt(), 20, 20, 20) else Color.argb((alpha * 255).roundToInt(), 255, 255, 255)
        textSize = (h * 0.36f).coerceAtLeast(dpF(10f))
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
      }
      canvas.drawText(glyph, cx, cy - (tp.descent() + tp.ascent()) / 2f, tp)
    }

    private fun drawSquareFallback(canvas: Canvas, w: Float, h: Float, alpha: Float, pressed: Boolean, glyph: String = "") {
      val bg = Paint().apply {
        color = if (pressed) Color.argb((alpha * 200).roundToInt(), 255, 255, 255) else Color.argb((alpha * 110).roundToInt(), 30, 30, 30)
      }
      val stroke = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = dpF(1.2f)
        color = Color.argb((alpha * 210).roundToInt(), 255, 255, 255)
      }
      canvas.drawRect(1f, 1f, w - 1f, h - 1f, bg)
      canvas.drawRect(1f, 1f, w - 1f, h - 1f, stroke)
      if (glyph.isNotEmpty()) {
        val tp = Paint(Paint.ANTI_ALIAS_FLAG).apply {
          color = if (pressed) Color.argb((alpha * 255).roundToInt(), 20, 20, 20) else Color.argb((alpha * 255).roundToInt(), 255, 255, 255)
          textSize = (h * 0.38f).coerceAtLeast(dpF(10f))
          textAlign = Paint.Align.CENTER
          typeface = Typeface.DEFAULT_BOLD
        }
        canvas.drawText(glyph, w / 2f, h / 2f - (tp.descent() + tp.ascent()) / 2f, tp)
      }
    }
  }

  private fun isControlActive(control: HorizonControl): Boolean {
    return when (control) {
      HorizonControl.SNEAK -> sneakLatched
      HorizonControl.SPRINT -> sprintLatched || autoSprintActive || heldControls.contains(control)
      else -> heldControls.contains(control)
    }
  }

  private inner class CustomSpriteButtonView(
    context: Context,
    private val button: HorizonCustomButton,
    var opacity: Float,
  ) : View(context) {
    override fun onDraw(canvas: Canvas) {
      val w = width.toFloat()
      val h = height.toFloat()
      val alpha = effectiveOpacity(opacity)
      val pressed = heldCustomIds.contains(button.id)
      val bgBmp = sprites.get("ui/button_borderless_light.png")
      if (bgBmp != null) {
        val paint = makePixelPaint(alpha).apply {
          if (pressed) {
            colorFilter = PorterDuffColorFilter(Color.rgb(170, 210, 150), PorterDuff.Mode.MULTIPLY)
          }
        }
        drawNineSlice(canvas, bgBmp, 2, w, h, paint)
      } else {
        val fill = Paint().apply {
          color = if (pressed) Color.argb((alpha * 230).roundToInt(), 170, 210, 150) else Color.argb((alpha * 210).roundToInt(), 225, 225, 225)
        }
        val stroke = Paint().apply {
          style = Paint.Style.STROKE
          strokeWidth = dpF(1f)
          color = Color.argb((alpha * 220).roundToInt(), 90, 90, 90)
        }
        canvas.drawRect(1f, 1f, w - 1f, h - 1f, fill)
        canvas.drawRect(1f, 1f, w - 1f, h - 1f, stroke)
      }
      val tp = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb((alpha * 255).roundToInt(), 25, 25, 25)
        textSize = (h * 0.28f).coerceAtLeast(dpF(9f))
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
      }
      canvas.drawText(button.action.shortLabel, w / 2f, h / 2f - (tp.descent() + tp.ascent()) / 2f, tp)

      if (isEditing && selectedCustomId == button.id) {
        drawSelectionOutline(canvas, w, h)
      }
    }
  }
}
