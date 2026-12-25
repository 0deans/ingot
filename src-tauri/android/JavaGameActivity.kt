package me.odean.ingot

import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.hardware.input.InputManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.system.Os
import android.util.Log
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.view.WindowCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import git.artdeell.dnbootstrap.glfw.GLFW
import git.artdeell.dnbootstrap.glfw.GLFWClipboard
import git.artdeell.dnbootstrap.glfw.MouseCodes
import git.artdeell.mojo.CallbackBridge
import git.artdeell.mojo.Logger
import git.artdeell.mojo.utils.JREUtils
import git.artdeell.mojo.utils.jre.JavaRunner
import git.artdeell.mojoexec.MojoExec
import git.mojo.sdl.SDL
import git.mojo.sdl.SDLActivity
import git.mojo.sdl.SDLClipboard
import git.mojo.sdl.SDLControllerManager
import git.mojo.sdl.SDLInputConnection
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.util.TimeZone
import java.util.zip.ZipFile
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.json.JSONArray
import org.json.JSONObject
import org.tukaani.xz.XZInputStream

/**
 * Isolated `:java` process Activity hosting Minecraft: Java Edition via MojoLauncher's
 * Bionic JVM (`mojort`), `mojoexec`, `glfw`, `SDL3`, and `LTW` renderer.
 *
 * Keeps JVM crashes, OOM kills, and the single-JNI_CreateJavaVM-per-process limit isolated
 * from Tauri's main WebView process and `ServerHostService`.
 */
class JavaGameActivity : ComponentActivity(), SurfaceHolder.Callback {
  companion object {
    const val EXTRA_INGOT_TICKET = "me.odean.ingot.JAVA_TICKET"
    const val EXTRA_INGOT_HOME = "me.odean.ingot.JAVA_HOME"
    const val EXTRA_INGOT_RUNTIME = "me.odean.ingot.JAVA_RUNTIME"
    const val EXTRA_INGOT_RENDERER = "me.odean.ingot.JAVA_RENDERER"
    private const val TAG = "IngotJavaGame"
    private const val GLFW_PRESS = 1
    private const val GLFW_RELEASE = 0
    private val TICKET_PATTERN = Regex("[0-9a-fA-F-]{36}")

    @Volatile private var activeInstance: WeakReference<JavaGameActivity>? = null

    @JvmStatic
    fun onNativeJvmExit(exitCode: Int, isSignal: Boolean) {
      val activity = activeInstance?.get() ?: return
      activity.handleNativeExit(exitCode, isSignal)
    }

    @JvmStatic
    fun onNativeOpenLink(link: String?) {
      if (link.isNullOrBlank()) return
      val activity = activeInstance?.get() ?: return
      activity.runOnUiThread {
        try {
          val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link)).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          activity.startActivity(intent)
        } catch (error: Exception) {
          Log.w(TAG, "Could not open link from JVM: $link", error)
        }
      }
    }
  }

  private enum class BackendKind {
    NONE,
    GLFW,
    SDL,
  }

  private val handler = Handler(Looper.getMainLooper())
  private var ticket: String? = null
  private var ingotHome: File? = null
  private var logFile: File? = null
  private var statusLabel: TextView? = null
  private var surfaceView: SurfaceView? = null
  private var controlOverlay: JavaControlOverlay? = null
  @Volatile private var launchStarted = false
  @Volatile private var bridgeInitialized = false
  @Volatile private var windowHasFocus = false
  @Volatile private var activeBackend = BackendKind.NONE
  @Volatile private var pendingSurface: Surface? = null
  @Volatile private var surfaceWidth = 1
  @Volatile private var surfaceHeight = 1
  @Volatile private var surfaceRefreshRate = 60f
  @Volatile private var gameGrabbed = false
  @Volatile private var cursorX = 0.0
  @Volatile private var cursorY = 0.0
  @Volatile private var prevSdlX = 0.0
  @Volatile private var prevSdlY = 0.0
  @Volatile private var exitReported = false
  private var touchSlopPx = 16
  private var lastTouchX = 0f
  private var lastTouchY = 0f
  private var touchDownX = 0f
  private var touchDownY = 0f
  private var touchDragging = false
  private var menuDragPressed = false
  private val hotbarTap = HotbarTap()
  private var activeTouchPointerId = MotionEvent.INVALID_POINTER_ID
  private var inputManager: InputManager? = null
  private var lastMouseButtonState = 0
  private var lastCapturedTouchX = 0f
  private var lastCapturedTouchY = 0f
  private var hasCapturedTouchAnchor = false
  private val surfaceLocation = IntArray(2)
  @Volatile private var desktopInputMode = false

  private val inputDeviceListener = object : InputManager.InputDeviceListener {
    override fun onInputDeviceAdded(deviceId: Int) {
      val device = InputDevice.getDevice(deviceId) ?: return
      if (isExternalMouseOrKeyboard(device)) {
        setDesktopInputMode(true)
      }
    }

    override fun onInputDeviceRemoved(deviceId: Int) {
      if (!hasExternalMouseOrKeyboard()) {
        setDesktopInputMode(false)
      }
    }

    override fun onInputDeviceChanged(deviceId: Int) {
      if (!hasExternalMouseOrKeyboard()) setDesktopInputMode(false)
    }
  }

  private val stopCheck = object : Runnable {
    override fun run() {
      val activeTicket = ticket ?: return
      val home = ingotHome ?: return
      val stopFile = File(File(home, "java-launch"), "$activeTicket.stop")
      if (stopFile.isFile) {
        appendLog("[Ingot] Stop requested by launcher.")
        exitReported = true
        writeStatus(activeTicket, home, JSONObject().put("state", "exited").put("exitCode", 0))
        finish()
        return
      }
      handler.postDelayed(this, 250)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    onBackPressedDispatcher.addCallback(this) {
      handleGameBack(bridgeInitialized) { keyCode ->
        sendRawKeyToBackend(keyCode, GLFW_PRESS, 0.toChar())
        sendRawKeyToBackend(keyCode, GLFW_RELEASE, 0.toChar())
      }
    }
    activeInstance = WeakReference(this)
    touchSlopPx = ViewConfiguration.get(this).scaledTouchSlop
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }
    hideSystemBars()

    ticket = intent?.getStringExtra(EXTRA_INGOT_TICKET)?.takeIf { TICKET_PATTERN.matches(it) }
    ingotHome = intent?.getStringExtra(EXTRA_INGOT_HOME)?.let(::validatedHome)

    val root = FrameLayout(this).apply {
      setBackgroundColor(Color.BLACK)
      isMotionEventSplittingEnabled = true
    }
    val surface = SurfaceView(this).apply {
      holder.addCallback(this@JavaGameActivity)
      isFocusable = true
      isFocusableInTouchMode = true
      isClickable = true
      setOnTouchListener { view, event -> handleGameTouch(view, event) }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        setOnCapturedPointerListener { _, event -> handleCapturedPointerEvent(event) }
        setOnFocusChangeListener { _, hasFocus ->
          if (hasFocus) {
            syncPointerCapture()
          } else if (hasPointerCapture()) {
            releasePointerCapture()
          }
        }
      }
    }
    surfaceView = surface
    root.addView(
      surface,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      ),
    )

    val label = TextView(this).apply {
      setTextColor(Color.WHITE)
      textSize = 14f
      gravity = Gravity.CENTER
      setBackgroundColor(Color.argb(180, 9, 9, 11))
      setPadding(32, 24, 32, 24)
      text = "Starting Minecraft: Java Edition..."
    }
    statusLabel = label
    root.addView(
      label,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.CENTER,
      ),
    )

    val overlay = JavaControlOverlay(
      activity = this,
      root = root,
      layoutStore = JavaControlLayoutStore(this),
      onKeyEvent = { keyCode, pressed, charCode ->
        if (bridgeInitialized) {
          sendRawKeyToBackend(keyCode, if (pressed) GLFW_PRESS else GLFW_RELEASE, charCode)
        }
      },
      onMouseButton = { motionButton, pressed ->
        if (bridgeInitialized) {
          sendMouseButtonToBackend(motionButton, if (pressed) GLFW_PRESS else GLFW_RELEASE)
        }
      },
      canDrop = { bridgeInitialized && gameGrabbed && windowHasFocus },
      onToggleKeyboard = { toggleSoftKeyboard() },
      onReleaseAll = {
        if (bridgeInitialized) {
          sendMouseButtonToBackend(MotionEvent.BUTTON_PRIMARY, GLFW_RELEASE)
          sendMouseButtonToBackend(MotionEvent.BUTTON_SECONDARY, GLFW_RELEASE)
        }
      },
      onForceClose = {
        ticket?.let { activeTicket ->
          ingotHome?.let { home ->
            exitReported = true
            writeStatus(activeTicket, home, JSONObject().put("state", "exited").put("exitCode", 0))
          }
        }
        finish()
      },
    )
    controlOverlay = overlay
    overlay.attach()
    val viewport = FrameLayout(this).apply {
      setBackgroundColor(Color.BLACK)
      addView(root)
    }
    ViewCompat.setOnApplyWindowInsetsListener(viewport) { view, insets ->
      val stable = insets.getInsetsIgnoringVisibility(
        WindowInsetsCompat.Type.navigationBars() or WindowInsetsCompat.Type.displayCutout(),
      )
      val gestures = insets.getInsets(WindowInsetsCompat.Type.mandatorySystemGestures())
      view.setPadding(stable.left, stable.top, stable.right, maxOf(stable.bottom, gestures.bottom))
      insets
    }
    setContentView(viewport)

    val manager = getSystemService(Context.INPUT_SERVICE) as? InputManager
    inputManager = manager
    manager?.registerInputDeviceListener(inputDeviceListener, handler)
    setDesktopInputMode(hasExternalMouseOrKeyboard())

    val activeTicket = ticket
    val home = ingotHome
    if (activeTicket == null || home == null) {
      Log.e(TAG, "Java Android launch identity is invalid")
      finish()
      return
    }
    logFile = File(File(home, "java-launch"), "$activeTicket.log")
    initializePlatformBindings()
    writeStatus(
      activeTicket,
      home,
      JSONObject()
        .put("state", "preparing")
        .put("pid", Process.myPid())
        .put("phase", "Starting Java")
        .put("currentStep", 1)
        .put("totalSteps", 3)
        .put("detail", "Initializing Android Java process..."),
    )
    handler.post(stopCheck)
  }

  override fun surfaceCreated(holder: SurfaceHolder) {
    val frame = holder.surfaceFrame
    val width = frame.width().coerceAtLeast(1)
    val height = frame.height().coerceAtLeast(1)
    val refreshRate = currentRefreshRate()
    pendingSurface = holder.surface
    surfaceWidth = width
    surfaceHeight = height
    surfaceRefreshRate = refreshRate
    if (bridgeInitialized) {
      MojoExec.setDisplayParams(width, height, refreshRate)
      attachSurfaceToBackend(activeBackend, holder.surface, width, height, refreshRate)
      return
    }
    cursorX = width / 2.0
    cursorY = height / 2.0
    prevSdlX = cursorX
    prevSdlY = cursorY
    if (launchStarted) return
    launchStarted = true
    val activeTicket = ticket ?: return
    val home = ingotHome ?: return
    Thread({ runJavaSession(activeTicket, home, holder) }, "ingot-java-launch").start()
  }

  override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
    val safeWidth = width.coerceAtLeast(1)
    val safeHeight = height.coerceAtLeast(1)
    val refreshRate = currentRefreshRate()
    pendingSurface = holder.surface
    surfaceWidth = safeWidth
    surfaceHeight = safeHeight
    surfaceRefreshRate = refreshRate
    if (!bridgeInitialized) return
    MojoExec.setDisplayParams(safeWidth, safeHeight, refreshRate)
    updateSurfaceOnBackend(activeBackend, safeWidth, safeHeight, refreshRate)
  }

  override fun surfaceDestroyed(holder: SurfaceHolder) {
    cancelGameTouch()
    controlOverlay?.releaseAllActive()
    pendingSurface = null
    if (bridgeInitialized) {
      destroySurfaceOnBackend(activeBackend)
    }
  }

  override fun onResume() {
    super.onResume()
    hideSystemBars()
    if (bridgeInitialized) {
      when (activeBackend) {
        BackendKind.SDL -> SDLActivity.nativeVisibilityChanged(true)
        BackendKind.GLFW -> GLFW.nativeSetWindowAttribs(GLFW.GLFW_VISIBLE, true)
        BackendKind.NONE -> {}
      }
    }
  }

  override fun onPause() {
    controlOverlay?.releaseAllActive()
    syncMouseButtonState(0)
    if (bridgeInitialized) {
      when (activeBackend) {
        BackendKind.SDL -> SDLActivity.nativeVisibilityChanged(false)
        BackendKind.GLFW -> GLFW.nativeSetWindowAttribs(GLFW.GLFW_VISIBLE, false)
        BackendKind.NONE -> {}
      }
    }
    cancelGameTouch()
    super.onPause()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    windowHasFocus = hasFocus
    if (hasFocus) {
      hideSystemBars()
      syncPointerCapture()
    } else {
      cancelGameTouch()
      controlOverlay?.releaseAllActive()
      syncMouseButtonState(0)
    }
    if (bridgeInitialized) {
      when (activeBackend) {
        BackendKind.SDL -> SDLActivity.nativeFocusChanged(hasFocus)
        BackendKind.GLFW -> GLFW.nativeSetWindowAttribs(GLFW.GLFW_HOVERED, hasFocus)
        BackendKind.NONE -> {}
      }
    }
  }

  override fun onPointerCaptureChanged(hasCapture: Boolean) {
    super.onPointerCaptureChanged(hasCapture)
    hasCapturedTouchAnchor = false
    if (!hasCapture) {
      syncMouseButtonState(0)
    }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val keyCode = event.keyCode
    if (keyCode == KeyEvent.KEYCODE_VOLUME_UP ||
      keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ||
      keyCode == KeyEvent.KEYCODE_VOLUME_MUTE
    ) {
      return super.dispatchKeyEvent(event)
    }
    if (keyCode == KeyEvent.KEYCODE_UNKNOWN) {
      return true
    }

    // Some Android OEMs/mice (including Samsung) synthesize KEYCODE_BACK for right-click.
    val fromMouse = event.isFromSource(InputDevice.SOURCE_MOUSE) ||
      event.isFromSource(InputDevice.SOURCE_MOUSE_RELATIVE)
    if (fromMouse && !hasPenSource(event.source) && keyCode == KeyEvent.KEYCODE_BACK) {
      setDesktopInputMode(true)
      if (bridgeInitialized) {
        val state = if (event.action == KeyEvent.ACTION_DOWN) GLFW_PRESS else GLFW_RELEASE
        sendMouseButtonToBackend(MotionEvent.BUTTON_SECONDARY, state)
      }
      return true
    }

    // Let Android track cancellation and dispatch button Back through the gesture callback.
    if (keyCode == KeyEvent.KEYCODE_BACK) {
      return super.dispatchKeyEvent(event)
    }
    if (event.action == KeyEvent.ACTION_MULTIPLE) {
      return true
    }
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount > 0 && gameGrabbed) {
      return true
    }
    if (event.action == KeyEvent.ACTION_DOWN && isHardwareKeyboardKeyEvent(event)) {
      setDesktopInputMode(true)
    }
    if (bridgeInitialized) {
      val state = when (event.action) {
        KeyEvent.ACTION_DOWN -> GLFW_PRESS
        KeyEvent.ACTION_UP -> GLFW_RELEASE
        else -> -1
      }
      if (state != -1) {
        val codepoint = event.unicodeChar.toChar()
        if (sendRawKeyToBackend(keyCode, state, codepoint)) {
          return true
        }
      }
    }
    return super.dispatchKeyEvent(event)
  }

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    val pointerIndex = findMousePointerIndex(event)
    if (pointerIndex < 0) {
      return super.dispatchGenericMotionEvent(event)
    }
    if (isRealMouseEvent(event)) {
      setDesktopInputMode(true)
    }
    if (!bridgeInitialized) {
      return true
    }
    when (event.actionMasked) {
      MotionEvent.ACTION_HOVER_ENTER -> {
        if (!gameGrabbed) {
          if (activeBackend == BackendKind.GLFW) {
            GLFW.nativeSetWindowAttribs(GLFW.GLFW_HOVERED, true)
          }
          sendWindowHoverPosition(event, pointerIndex)
        }
        return true
      }
      MotionEvent.ACTION_HOVER_MOVE -> {
        if (!gameGrabbed) {
          sendWindowHoverPosition(event, pointerIndex)
        }
        return true
      }
      MotionEvent.ACTION_HOVER_EXIT -> {
        if (!gameGrabbed && activeBackend == BackendKind.GLFW) {
          GLFW.nativeSetWindowAttribs(GLFW.GLFW_HOVERED, false)
        }
        return true
      }
      MotionEvent.ACTION_SCROLL -> {
        val vScroll = event.getAxisValue(MotionEvent.AXIS_VSCROLL).toDouble()
        val hScroll = event.getAxisValue(MotionEvent.AXIS_HSCROLL).toDouble()
        sendScrollToBackend(hScroll, vScroll)
        return true
      }
      MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.ACTION_BUTTON_RELEASE -> {
        if (!gameGrabbed) {
          sendWindowHoverPosition(event, pointerIndex)
        }
        syncMouseButtonState(event.buttonState)
        return true
      }
    }
    return super.dispatchGenericMotionEvent(event)
  }

  override fun onDestroy() {
    handler.removeCallbacks(stopCheck)
    guiScaleMonitor?.close()
    guiScaleMonitor = null
    inputManager?.unregisterInputDeviceListener(inputDeviceListener)
    inputManager = null
    controlOverlay?.close()
    val activeTicket = ticket
    val home = ingotHome
    if (activeTicket != null && home != null) {
      reportUnexpectedExit(activeTicket, home)
    }
    if (activeInstance?.get() === this) {
      activeInstance = null
    }
    super.onDestroy()
    // HotSpot permits only one JNI_CreateJavaVM per OS process; never reuse `:java`.
    Process.killProcess(Process.myPid())
  }

  private fun handleNativeExit(exitCode: Int, isSignal: Boolean) {
    val activeTicket = ticket ?: return
    val home = ingotHome ?: return
    exitReported = true
    if (isSignal) {
      writeStatus(
        activeTicket,
        home,
        JSONObject()
          .put("state", "failed")
          .put("message", "Java VM terminated by signal $exitCode."),
      )
    } else {
      writeStatus(
        activeTicket,
        home,
        JSONObject()
          .put("state", "exited")
          .put("exitCode", exitCode),
      )
    }
    runOnUiThread { finish() }
  }

  private fun runJavaSession(activeTicket: String, home: File, holder: SurfaceHolder) {
    val requestFile = File(File(home, "java-launch"), "$activeTicket.json")
    val requestJson = try {
      val content = requestFile.readText()
      if (!requestFile.delete()) {
        Log.w(TAG, "Could not delete Java launch request file after read")
      }
      JSONObject(content)
    } catch (error: Exception) {
      failSession(activeTicket, home, "Could not read Java launch request: ${error.message}")
      return
    }

    val runtimeMajor = requestJson.optInt("runtimeMajor", 21)
    val runtimeArchivePath = requestJson.optString("runtimeArchive", "")
    val runtimeRoot = File(home, "engines/java-android").canonicalFile
    val runtimeDir = File(runtimeRoot, "jre$runtimeMajor").canonicalFile
    if (!isInsideDirectory(runtimeDir, runtimeRoot)) {
      failSession(activeTicket, home, "Invalid Android Java runtime directory.")
      return
    }

    try {
      updateStatusUi("Preparing Java $runtimeMajor runtime...")
      writeStatus(
        activeTicket,
        home,
        JSONObject()
          .put("state", "preparing")
          .put("pid", Process.myPid())
          .put("phase", "Preparing Java Runtime")
          .put("currentStep", 2)
          .put("totalSteps", 3)
          .put("detail", "Unpacking Android Java $runtimeMajor runtime..."),
      )
      ensureRuntimeExtracted(runtimeArchivePath, runtimeRoot, runtimeDir)
    } catch (error: Exception) {
      failSession(activeTicket, home, "Failed to prepare Android Java $runtimeMajor: ${error.message}")
      return
    }

    val libjvm = findLibjvm(runtimeDir)
    if (libjvm == null) {
      failSession(activeTicket, home, "Extracted Android Java $runtimeMajor runtime is missing libjvm.so.")
      return
    }

    try {
      val nativeLibDir = applicationInfo.nativeLibraryDir
      val rendererId = requestJson.optString("rendererId", "opengles3_ltw")
      val targetCacheDir = File(requestJson.optString("cacheDir", cacheDir.absolutePath))
      val instanceDir = File(requestJson.optString("instanceDir", home.absolutePath))
      val nativesDirPath = requestJson.optString("nativesDir", "")
      val nativesDir = if (nativesDirPath.isNotEmpty()) File(nativesDirPath) else null
      val mainClass = requestJson.getString("mainClass")
      val jvmArgs = jsonArrayToList(requestJson.optJSONArray("jvmArgs"))
      val rawGameArgs = jsonArrayToList(requestJson.optJSONArray("gameArgs"))
      val classpathEntries = jsonArrayToList(requestJson.optJSONArray("classpathEntries"))
      val hasJavaAgent = requestJson.optBoolean("hasJavaAgent", false)

      val logPath = logFile?.absolutePath
      if (logPath != null) {
        Logger.begin(logPath)
      }

      configureEnvironment(runtimeDir, libjvm, nativeLibDir, home, targetCacheDir, rendererId)
      initNativeBridge(nativeLibDir, holder, rendererId)

      instanceDir.mkdirs()
      JREUtils.chdir(instanceDir.absolutePath)
      // SDL3's Android_CreateWindow overrides window->w/h without updating window->floating.w/h,
      // so SDL_SetWindowMinimumSize/MaximumSize snap the window back to Minecraft's requested size
      // (854x480 by default). Keep MC's launch size aligned with the real SurfaceView dimensions.
      val gameArgs = applyAndroidWindowSize(rawGameArgs, surfaceWidth, surfaceHeight)
      syncMinecraftWindowOptions(instanceDir, surfaceWidth, surfaceHeight)
      watchGuiScale(instanceDir)

      val vmDir = libjvm.parentFile ?: runtimeDir
      val runtimeLibsDir = vmDir.parentFile ?: runtimeDir
      val fullJvmArgs = buildAndroidJvmArgs(
        runtimeDir,
        runtimeLibsDir,
        home,
        targetCacheDir,
        nativesDir,
        nativeLibDir,
        jvmArgs,
      )
      fullJvmArgs.add("-Djava.class.path=" + classpathEntries.joinToString(":"))
      fullJvmArgs.add("-Duser.dir=${instanceDir.absolutePath}")

      writeStatus(
        activeTicket,
        home,
        JSONObject()
          .put("state", "running")
          .put("pid", Process.myPid()),
      )
      runOnUiThread {
        statusLabel?.visibility = View.GONE
      }
      Logger.appendToLog("[Ingot] Starting JVM ($mainClass) with Java $runtimeMajor and renderer $rendererId")

      JavaRunner.nativeSetupExit(this)
      val vmArgsPtr = JavaRunner.nativeTransferArguments(fullJvmArgs.toTypedArray())
      val appArgsPtr = JavaRunner.nativeTransferArguments(gameArgs.toTypedArray())
      if (vmArgsPtr == 0L || appArgsPtr == 0L) {
        throw IllegalStateException("Failed to transfer JVM arguments to native bridge.")
      }
      JavaRunner.nativeLoadJVM(libjvm.absolutePath, vmArgsPtr, mainClass, appArgsPtr, hasJavaAgent)
      if (!exitReported) {
        exitReported = true
        writeStatus(
          activeTicket,
          home,
          JSONObject()
            .put("state", "exited")
            .put("exitCode", 0),
        )
      }
      runOnUiThread { finish() }
    } catch (error: Throwable) {
      failSession(activeTicket, home, "Java Android failed: ${error.message ?: error.javaClass.simpleName}")
    }
  }

  /**
   * Must run on the main (UI) thread because `SDLControllerManager.initializeDeviceListener()`
   * registers an `InputDeviceListener` with a `null` handler (requiring a current thread `Looper`),
   * matching MojoLauncher's `GameActivity.onCreate` -> `Platform.initialize`.
   */
  private fun initializePlatformBindings() {
    val clipboardImpl = object : GLFWClipboard, SDLClipboard {
      override fun getClipboardString(): String {
        val manager = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return ""
        val clip = manager.primaryClip ?: return ""
        if (clip.itemCount <= 0) return ""
        return clip.getItemAt(0).coerceToText(this@JavaGameActivity)?.toString() ?: ""
      }

      override fun setClipboardString(value: String?) {
        val manager = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        manager.setPrimaryClip(ClipData.newPlainText("Minecraft", value ?: ""))
      }
    }

    GLFW.setGrabListener { grabbed ->
      if (!grabbed) {
        resetCursorPosition()
      }
      updateGrabState(grabbed)
    }
    GLFW.setPositionCallback { x, y ->
      cursorX = x
      cursorY = y
    }
    GLFW.setCursorCallback {}
    GLFW.setInitCallback { onBackendInitialized(BackendKind.GLFW) }
    GLFW.setGamepadEnableHandler {}
    GLFW.setClipboardImpl(clipboardImpl)

    SDLActivity.setGrabListener { grabbed ->
      if (!grabbed) {
        resetCursorPosition()
      } else {
        prevSdlX = cursorX
        prevSdlY = cursorY
      }
      updateGrabState(grabbed)
    }
    SDLActivity.setCursorCallback {}
    SDLActivity.setCursorWarpCallback { x, y ->
      cursorX = x.toDouble()
      cursorY = y.toDouble()
      clampCursorPosition()
      prevSdlX = cursorX
      prevSdlY = cursorY
    }
    SDLActivity.setInitCallback { onBackendInitialized(BackendKind.SDL) }
    SDLActivity.setClipboard(clipboardImpl)
    SDLControllerManager.setEnabledCallback {}

    SDL.initialize()
    SDL.setContext(this)
    SDL.setupJNI()
    SDLControllerManager.initializeDeviceListener()
  }

  private fun initNativeBridge(nativeLibDir: String, holder: SurfaceHolder, rendererId: String) {
    MojoExec.setNativeLibraryDir(nativeLibDir)
    val frame = holder.surfaceFrame
    val width = frame.width().coerceAtLeast(1)
    val height = frame.height().coerceAtLeast(1)
    val refreshRate = currentRefreshRate()
    pendingSurface = holder.surface
    surfaceWidth = width
    surfaceHeight = height
    surfaceRefreshRate = refreshRate
    MojoExec.setDisplayParams(width, height, refreshRate)

    val (rendererLib, glesVersion) = when (rendererId) {
      "opengles2" -> {
        val gl4es = File(nativeLibDir, "libgl4es_114.so")
        if (!gl4es.isFile) {
          throw IllegalStateException("Renderer opengles2 (libgl4es_114.so) is not bundled in this build.")
        }
        "libgl4es_114.so" to 2
      }
      else -> "libltw.so" to 3
    }
    if (!MojoExec.prepareEgl(rendererLib, false, true, glesVersion)) {
      throw IllegalStateException("Renderer $rendererLib failed to initialize (GLES $glesVersion).")
    }

    CallbackBridge.minibridgeInit()

    bridgeInitialized = true
  }

  private fun onBackendInitialized(backend: BackendKind) {
    Log.i(TAG, "Native platform backend initialized: $backend")
    val previous = activeBackend
    if (previous != BackendKind.NONE && previous != backend) {
      destroySurfaceOnBackend(previous)
    }
    activeBackend = backend
    resetCursorPosition()
    val surface = pendingSurface
    if (surface != null) {
      attachSurfaceToBackend(backend, surface, surfaceWidth, surfaceHeight, surfaceRefreshRate)
    }
    when (backend) {
      BackendKind.SDL -> {
        SDLActivity.nativeVisibilityChanged(true)
        if (windowHasFocus) {
          SDLActivity.nativeFocusChanged(true)
        }
      }
      BackendKind.GLFW -> {
        GLFW.nativeSetWindowAttribs(GLFW.GLFW_VISIBLE, true)
        if (windowHasFocus) {
          GLFW.nativeSetWindowAttribs(GLFW.GLFW_HOVERED, true)
        }
      }
      BackendKind.NONE -> {}
    }
    runOnUiThread {
      statusLabel?.visibility = View.GONE
    }
  }

  private fun attachSurfaceToBackend(
    backend: BackendKind,
    surface: Surface,
    width: Int,
    height: Int,
    refreshRate: Float,
  ) {
    when (backend) {
      BackendKind.GLFW -> GLFW.nativeSurfaceCreated(surface)
      BackendKind.SDL -> {
        if (SDLActivity.getNativeSurface() != null) {
          SDLActivity.onNativeSurfaceDestroyed()
        }
        SDLActivity.setNativeSurface(surface)
        SDLActivity.onNativeSurfaceCreated()
        SDLActivity.nativeSetScreenResolution(width, height, width, height, 1.0f, refreshRate)
        SDLActivity.onNativeResize()
        SDLActivity.onNativeSurfaceChanged()
      }
      BackendKind.NONE -> {}
    }
  }

  private fun updateSurfaceOnBackend(
    backend: BackendKind,
    width: Int,
    height: Int,
    refreshRate: Float,
  ) {
    when (backend) {
      BackendKind.GLFW -> GLFW.nativeSurfaceUpdated()
      BackendKind.SDL -> {
        SDLActivity.nativeSetScreenResolution(width, height, width, height, 1.0f, refreshRate)
        SDLActivity.onNativeResize()
        SDLActivity.onNativeSurfaceChanged()
      }
      BackendKind.NONE -> {}
    }
  }

  private fun destroySurfaceOnBackend(backend: BackendKind) {
    when (backend) {
      BackendKind.GLFW -> GLFW.nativeSurfaceDestroyed()
      BackendKind.SDL -> SDLActivity.onNativeSurfaceDestroyed()
      BackendKind.NONE -> {}
    }
  }

  private fun currentRefreshRate(): Float {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      display?.refreshRate ?: 60f
    } else {
      @Suppress("DEPRECATION")
      windowManager.defaultDisplay.refreshRate
    }
  }

  private fun resetCursorPosition() {
    cursorX = surfaceWidth / 2.0
    cursorY = surfaceHeight / 2.0
    prevSdlX = cursorX
    prevSdlY = cursorY
  }

  private fun clampCursorPosition() {
    cursorX = cursorX.coerceIn(0.0, surfaceWidth.toDouble())
    cursorY = cursorY.coerceIn(0.0, surfaceHeight.toDouble())
  }

  private fun ensureRuntimeExtracted(archivePath: String, runtimeRoot: File, destination: File) {
    val existingLibjvm = findLibjvm(destination)
    if (existingLibjvm != null && isAarch64Elf(existingLibjvm)) {
      return
    }
    if (existingLibjvm != null) {
      Log.w(TAG, "Existing libjvm.so at ${existingLibjvm.absolutePath} is not EM_AARCH64; re-extracting.")
    }
    val archiveFile = File(archivePath).canonicalFile
    if (!isInsideDirectory(archiveFile, runtimeRoot) || !archiveFile.isFile) {
      throw IllegalStateException("Android Java runtime archive is missing or outside app storage.")
    }
    val staging = File(runtimeRoot, "${destination.name}.staging")
    if (staging.exists()) {
      staging.deleteRecursively()
    }
    if (!staging.mkdirs()) {
      throw IllegalStateException("Could not create Java runtime staging directory.")
    }
    try {
      ZipFile(archiveFile).use { zip ->
        val universalEntry = findZipEntry(zip, "universal.tar.xz")
          ?: throw IllegalStateException("Java runtime archive is missing universal.tar.xz.")
        val arm64Entry = findZipEntry(zip, "bin-arm64.tar.xz")
          ?: throw IllegalStateException("Java runtime archive is missing bin-arm64.tar.xz.")
        zip.getInputStream(universalEntry).use { raw ->
          extractTarXz(raw, staging)
        }
        zip.getInputStream(arm64Entry).use { raw ->
          extractTarXz(raw, staging)
        }
      }
      postPrepareRuntime(staging)
      val extractedLibjvm = findLibjvm(staging)
        ?: throw IllegalStateException("Extracted Java runtime is missing libjvm.so.")
      if (!isAarch64Elf(extractedLibjvm)) {
        throw IllegalStateException("Extracted libjvm.so is not EM_AARCH64 (arm64-v8a).")
      }
      if (destination.exists()) {
        destination.deleteRecursively()
      }
      if (!staging.renameTo(destination)) {
        throw IllegalStateException("Could not publish extracted Java runtime.")
      }
    } catch (error: Exception) {
      staging.deleteRecursively()
      throw error
    }
  }

  private fun findZipEntry(zip: ZipFile, fileName: String): java.util.zip.ZipEntry? {
    val entries = zip.entries()
    while (entries.hasMoreElements()) {
      val entry = entries.nextElement()
      if (entry.isDirectory) continue
      if (entry.name == fileName || entry.name.endsWith("/$fileName")) {
        return entry
      }
    }
    return null
  }

  private fun isAarch64Elf(file: File): Boolean {
    return try {
      val header = ByteArray(20)
      file.inputStream().use { input ->
        var read = 0
        while (read < header.size) {
          val n = input.read(header, read, header.size - read)
          if (n <= 0) return false
          read += n
        }
      }
      if (header[0] != 0x7f.toByte() || header[1] != 'E'.code.toByte() || header[2] != 'L'.code.toByte() || header[3] != 'F'.code.toByte()) {
        return false
      }
      // ELFDATA2LSB (1) => little-endian e_machine at offset 18..19; EM_AARCH64 = 183.
      val isLittleEndian = header[5].toInt() == 1
      val machine = if (isLittleEndian) {
        (header[18].toInt() and 0xff) or ((header[19].toInt() and 0xff) shl 8)
      } else {
        ((header[18].toInt() and 0xff) shl 8) or (header[19].toInt() and 0xff)
      }
      machine == 183
    } catch (_: Exception) {
      false
    }
  }

  private fun extractTarXz(stream: java.io.InputStream, destination: File) {
    val canonicalDest = destination.canonicalFile
    XZInputStream(BufferedInputStream(stream)).use { xz ->
      TarArchiveInputStream(xz).use { tar ->
        while (true) {
          val entry = tar.nextEntry ?: break
          val target = File(canonicalDest, entry.name).canonicalFile
          if (!isInsideDirectory(target, canonicalDest)) {
            throw SecurityException("Refusing archive entry outside runtime directory: ${entry.name}")
          }
          if (entry.isDirectory) {
            target.mkdirs()
            continue
          }
          target.parentFile?.mkdirs()
          if (entry.isSymbolicLink) {
            try {
              target.delete()
              Os.symlink(entry.linkName, target.absolutePath)
            } catch (_: Exception) {
              // Ignore symlink failures on filesystems that disallow them.
            }
            continue
          }
          FileOutputStream(target).use { out ->
            tar.copyTo(out)
          }
          if ((entry.mode and 0b001_000_000) != 0) {
            target.setExecutable(true, false)
          }
        }
      }
    }
  }

  private fun postPrepareRuntime(runtimeDir: File) {
    val libjvm = findLibjvm(runtimeDir) ?: return
    val libDir = libjvm.parentFile?.parentFile ?: return
    val ftIn = File(libDir, "libfreetype.so.6")
    val ftOut = File(libDir, "libfreetype.so")
    if (ftIn.isFile && (!ftOut.isFile || ftIn.length() != ftOut.length())) {
      ftIn.renameTo(ftOut)
    }
    val fakeXawt = File(applicationInfo.nativeLibraryDir, "libawt_xawt.so")
    if (fakeXawt.isFile) {
      fakeXawt.copyTo(File(libDir, "libawt_xawt.so"), overwrite = true)
    }
  }

  private fun findLibjvm(runtimeDir: File): File? {
    val candidates = listOf(
      File(runtimeDir, "lib/server/libjvm.so"),
      File(runtimeDir, "lib/client/libjvm.so"),
      File(runtimeDir, "lib/aarch64/server/libjvm.so"),
      File(runtimeDir, "lib/aarch64/client/libjvm.so"),
    )
    return candidates.firstOrNull { it.isFile }
  }

  private fun configureEnvironment(
    runtimeDir: File,
    libjvm: File,
    nativeLibDir: String,
    home: File,
    cacheDirectory: File,
    rendererId: String,
  ) {
    val vmDir = libjvm.parentFile ?: runtimeDir
    val libsDir = vmDir.parentFile ?: runtimeDir
    val ldLibraryPath = listOf(
      libsDir.absolutePath,
      nativeLibDir,
      vmDir.absolutePath,
      File(libsDir, "jli").absolutePath,
    ).joinToString(":")
    Os.setenv("JAVA_HOME", runtimeDir.absolutePath, true)
    Os.setenv("HOME", home.absolutePath, true)
    Os.setenv("TMPDIR", cacheDirectory.absolutePath, true)
    Os.setenv("LD_LIBRARY_PATH", ldLibraryPath, true)
    Os.setenv("INGOT_RENDERER", rendererId, true)
    Os.setenv("force_glsl_extensions_warn", "true", true)
    Os.setenv("allow_higher_compat_version", "true", true)
    Os.setenv("allow_glsl_extension_directive_midshader", "true", true)
    Os.setenv("LIBGL_NOERROR", "1", true)
    if (rendererId == "opengles2") {
      Os.setenv("LIBGL_ES", "2", true)
      Os.setenv("LIBGL_MIPMAP", "3", true)
      Os.setenv("LIBGL_NORMALIZE", "1", true)
      Os.setenv("LIBGL_NOINTOVLHACK", "1", true)
    }
    JREUtils.setLdLibraryPath(ldLibraryPath)
  }

  private fun applyAndroidWindowSize(
    baseArgs: List<String>,
    width: Int,
    height: Int,
  ): ArrayList<String> {
    val result = ArrayList<String>(baseArgs.size + 4)
    var i = 0
    while (i < baseArgs.size) {
      val arg = baseArgs[i]
      if (arg == "--fullscreen") {
        i += 1
        continue
      }
      if ((arg == "--width" || arg == "--height") && i + 1 < baseArgs.size) {
        i += 2
        continue
      }
      result.add(arg)
      i += 1
    }
    result.add("--width")
    result.add(width.toString())
    result.add("--height")
    result.add(height.toString())
    return result
  }

  private var guiScale = 0
  private var guiScaleMonitor: GuiScaleMonitor? = null

  private fun watchGuiScale(instanceDir: File) {
    runOnUiThread {
      if (isDestroyed || isFinishing) return@runOnUiThread
      guiScaleMonitor?.close()
      val monitor = GuiScaleMonitor(instanceDir) { updated ->
        hotbarTap.cancel()
        guiScale = updated
      }
      guiScaleMonitor = monitor
      monitor.start()
    }
  }

  private fun syncMinecraftWindowOptions(instanceDir: File, width: Int, height: Int) {
    val optionsFile = File(instanceDir, "options.txt")
    if (!optionsFile.isFile) {
      try {
        optionsFile.writeText("preferredGraphicsBackend:\"opengl\"\n")
      } catch (error: Exception) {
        Log.w(TAG, "Could not create options.txt", error)
      }
      return
    }
    val updates = mapOf(
      "preferredGraphicsBackend" to "\"opengl\"",
      "fullscreen" to "false",
      "overrideWidth" to width.toString(),
      "overrideHeight" to height.toString(),
    )
    try {
      val seen = HashSet<String>(updates.size)
      val lines = optionsFile.readLines().map { line ->
        val separator = line.indexOf(':')
        if (separator <= 0) {
          line
        } else {
          val key = line.substring(0, separator)
          val replacement = updates[key]
          if (replacement != null) {
            seen.add(key)
            "$key:$replacement"
          } else {
            line
          }
        }
      }.toMutableList()
      for ((key, value) in updates) {
        if (!seen.contains(key)) {
          lines.add("$key:$value")
        }
      }
      optionsFile.writeText(lines.joinToString("\n", postfix = "\n"))
    } catch (error: Exception) {
      Log.w(TAG, "Could not update Minecraft window dimensions in options.txt", error)
    }
  }

  private fun preprocessJvmArgs(baseArgs: List<String>): ArrayList<String> {
    val result = ArrayList<String>(baseArgs.size)
    var i = 0
    while (i < baseArgs.size) {
      val arg = baseArgs[i]
      val normalizedFlag = if (arg == "-p") "--module-path" else arg
      val isTwoArgModuleFlag = normalizedFlag == "--add-reads" ||
        normalizedFlag == "--add-exports" ||
        normalizedFlag == "--add-opens" ||
        normalizedFlag == "--add-modules" ||
        normalizedFlag == "--limit-modules" ||
        normalizedFlag == "--module-path" ||
        normalizedFlag == "--patch-module" ||
        normalizedFlag == "--upgrade-module-path"
      if (isTwoArgModuleFlag && i + 1 < baseArgs.size) {
        result.add("$normalizedFlag=${baseArgs[i + 1]}")
        i += 2
        continue
      }
      val shouldSkip = arg == "-d32" ||
        arg == "-d64" ||
        arg == "-Xint" ||
        arg == "-XX:+UseTransparentHugePages" ||
        arg == "-XX:+UseLargePagesInMetaspace" ||
        arg == "-XX:+UseLargePages" ||
        arg.startsWith("-Djava.library.path=") ||
        arg.startsWith("-Djna.boot.library.path=") ||
        arg.startsWith("-Djna.nounpack=") ||
        arg.startsWith("-Dorg.lwjgl.librarypath=") ||
        arg.startsWith("-Dorg.lwjgl.system.SharedLibraryExtractPath=") ||
        arg.startsWith("-XX:ActiveProcessorCount=")
      if (!shouldSkip) {
        result.add(arg)
      }
      i += 1
    }
    return result
  }

  private fun ensureResolvConf(home: File): File {
    val resolvFile = File(home, "resolv.conf")
    if (!resolvFile.isFile) {
      resolvFile.writeText("nameserver 8.8.8.8\nnameserver 8.8.4.4\n")
    }
    return resolvFile
  }

  private fun buildAndroidJvmArgs(
    runtimeDir: File,
    runtimeLibsDir: File,
    home: File,
    cacheDirectory: File,
    nativesDir: File?,
    nativeLibDir: String,
    baseArgs: List<String>,
  ): ArrayList<String> {
    val lwjglExtractDir = File(cacheDirectory, "lwjgl_native")
    lwjglExtractDir.mkdirs()
    val resolvFile = ensureResolvConf(home)
    val bundledFreetype = File(nativeLibDir, "libfreetype.so")
    val freetypePath = if (bundledFreetype.isFile) {
      bundledFreetype.absolutePath
    } else {
      File(runtimeLibsDir, "libfreetype.so").absolutePath
    }
    val javaLibraryPath = if (nativesDir != null && nativesDir.isDirectory) {
      "${nativesDir.absolutePath}:$nativeLibDir"
    } else {
      nativeLibDir
    }
    val jnaBootPath = if (nativesDir != null && File(nativesDir, "libjnidispatch.so").isFile) {
      nativesDir.absolutePath
    } else {
      nativeLibDir
    }
    val out = preprocessJvmArgs(baseArgs)
    out.add("-Djava.home=${runtimeDir.absolutePath}")
    out.add("-Djava.io.tmpdir=${cacheDirectory.absolutePath}")
    out.add("-Djava.library.path=$javaLibraryPath")
    out.add("-Djna.boot.library.path=$jnaBootPath")
    out.add("-Djna.nounpack=true")
    if (nativesDir != null && nativesDir.isDirectory) {
      out.add("-Dorg.lwjgl.librarypath=${nativesDir.absolutePath}")
    }
    out.add("-Dorg.lwjgl.system.SharedLibraryExtractPath=${lwjglExtractDir.absolutePath}")
    out.add("-Duser.home=${runtimeDir.parentFile?.absolutePath ?: cacheDirectory.absolutePath}")
    out.add("-Duser.language=en")
    out.add("-Duser.country=US")
    out.add("-Dos.name=Linux")
    out.add("-Dos.version=Android-${Build.VERSION.RELEASE}")
    out.add("-Duser.timezone=${TimeZone.getDefault().id}")
    out.add("-Dext.net.resolvPath=${resolvFile.absolutePath}")
    out.add("-Dorg.lwjgl.vulkan.libname=libvulkan.so")
    out.add("-Dorg.lwjgl.spvc.libname=spirv-cross-c-shared")
    out.add("-Dorg.lwjgl.opengl.libname=libGLMojo.so")
    out.add("-Dorg.lwjgl.sdl.libname=$nativeLibDir/libSDL3.so")
    out.add("-Dorg.lwjgl.freetype.libname=$freetypePath")
    out.add("-Dorg.lwjgl.system.allocator=system")
    out.add("-Dlog4j2.formatMsgNoLookups=true")
    out.add("-Dfml.earlyprogresswindow=false")
    out.add("-Dloader.disable_forked_guis=true")
    out.add("-Djdk.lang.Process.launchMechanism=FORK")
    out.add("-XX:ActiveProcessorCount=${Runtime.getRuntime().availableProcessors()}")
    return out
  }

  private fun hideSystemBars() {
    WindowCompat.getInsetsController(window, window.decorView).apply {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      hide(WindowInsetsCompat.Type.systemBars())
    }
  }

  private fun isRealMouseEvent(event: MotionEvent): Boolean {
    for (i in 0 until event.pointerCount) {
      if (event.getToolType(i) == MotionEvent.TOOL_TYPE_MOUSE) {
        return true
      }
    }
    return false
  }

  private fun isExternalMouseOrKeyboard(device: InputDevice): Boolean {
    if (device.isVirtual) return false
    if (device.supportsSource(InputDevice.SOURCE_TOUCHSCREEN)) return false
    if (hasPenSource(device.sources)) return false
    if (device.supportsSource(InputDevice.SOURCE_MOUSE)) {
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) device.isExternal else true
    }
    val hasAlphaKeyboard = device.supportsSource(InputDevice.SOURCE_KEYBOARD) &&
      device.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC
    if (!hasAlphaKeyboard) return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      device.isExternal
    } else {
      true
    }
  }

  private fun hasExternalMouseOrKeyboard(): Boolean {
    for (deviceId in InputDevice.getDeviceIds()) {
      val device = InputDevice.getDevice(deviceId) ?: continue
      if (isExternalMouseOrKeyboard(device)) {
        return true
      }
    }
    return false
  }

  private fun isHardwareKeyboardKeyEvent(event: KeyEvent): Boolean {
    when (event.keyCode) {
      KeyEvent.KEYCODE_BACK,
      KeyEvent.KEYCODE_HOME,
      KeyEvent.KEYCODE_APP_SWITCH,
      KeyEvent.KEYCODE_POWER,
      KeyEvent.KEYCODE_VOLUME_UP,
      KeyEvent.KEYCODE_VOLUME_DOWN,
      KeyEvent.KEYCODE_VOLUME_MUTE,
      KeyEvent.KEYCODE_CAMERA,
      -> return false
    }
    val device = event.device ?: return false
    if (device.isVirtual) return false
    if (hasPenSource(device.sources)) return false
    if (device.keyboardType != InputDevice.KEYBOARD_TYPE_ALPHABETIC) return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      device.isExternal
    } else {
      true
    }
  }

  private fun setDesktopInputMode(desktop: Boolean) {
    if (desktopInputMode == desktop) return
    if (desktop) cancelGameTouch()
    desktopInputMode = desktop
    runOnUiThread {
      controlOverlay?.setTouchControlsVisible(!desktop)
      syncPointerCapture()
    }
  }

  private fun updateGrabState(grabbed: Boolean) {
    if (gameGrabbed == grabbed) return
    gameGrabbed = grabbed
    runOnUiThread {
      if (grabbed) guiScaleMonitor?.refresh()
      cancelGameTouch()
      controlOverlay?.cancelDrop()
      syncPointerCapture()
    }
  }

  private fun syncPointerCapture() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val surface = surfaceView ?: return
    val wantCapture = desktopInputMode && gameGrabbed && windowHasFocus
    if (wantCapture) {
      surface.requestFocus()
      if (!surface.hasPointerCapture()) {
        surface.requestPointerCapture()
      }
    } else if (surface.hasPointerCapture()) {
      surface.releasePointerCapture()
    }
  }

  private fun sendScrollToBackend(deltaX: Double, deltaY: Double) {
    when (activeBackend) {
      BackendKind.SDL -> SDLActivity.onNativeMouse(
        0,
        MotionEvent.ACTION_SCROLL,
        deltaX.toFloat(),
        deltaY.toFloat(),
        false,
      )
      BackendKind.GLFW -> GLFW.sendScrollEvent(deltaX, deltaY)
      BackendKind.NONE -> {}
    }
  }

  private fun syncMouseButtonState(newState: Int) {
    val buttons = intArrayOf(
      MotionEvent.BUTTON_PRIMARY,
      MotionEvent.BUTTON_SECONDARY,
      MotionEvent.BUTTON_TERTIARY,
    )
    for (button in buttons) {
      val wasDown = (lastMouseButtonState and button) != 0
      val isDown = (newState and button) != 0
      if (isDown != wasDown) {
        sendMouseButtonToBackend(button, if (isDown) GLFW_PRESS else GLFW_RELEASE)
      }
    }
    lastMouseButtonState = newState
  }

  private fun findMousePointerIndex(event: MotionEvent): Int {
    if (hasPenSource(event.source)) return -1
    for (i in 0 until event.pointerCount) {
      if (isMouseTool(event.getToolType(i), event.isFromSource(InputDevice.SOURCE_MOUSE))) {
        return i
      }
    }
    return -1
  }

  private fun sendWindowHoverPosition(event: MotionEvent, pointerIndex: Int) {
    val target = surfaceView ?: return
    target.getLocationInWindow(surfaceLocation)
    val localX = event.getX(pointerIndex) - surfaceLocation[0]
    val localY = event.getY(pointerIndex) - surfaceLocation[1]
    val (sx, sy) = mapTouchToSurface(target, localX, localY)
    cursorX = sx
    cursorY = sy
    sendMousePositionToBackend(cursorX, cursorY, false)
  }

  private fun accumulateAxisDelta(event: MotionEvent, axis: Int): Double {
    var total = event.getAxisValue(axis).toDouble()
    for (i in 0 until event.historySize) {
      total += event.getHistoricalAxisValue(axis, i).toDouble()
    }
    return total
  }

  private fun handleCapturedPointerEvent(event: MotionEvent): Boolean {
    if (hasPenSource(event.source)) return false
    if (!bridgeInitialized) return true
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        lastCapturedTouchX = event.x
        lastCapturedTouchY = event.y
        hasCapturedTouchAnchor = true
        syncMouseButtonState(event.buttonState)
      }
      MotionEvent.ACTION_MOVE -> {
        val isRelativeDevice = (event.source and InputDevice.SOURCE_CLASS_TRACKBALL) != 0 ||
          event.isFromSource(InputDevice.SOURCE_MOUSE_RELATIVE)
        val dx: Double
        val dy: Double
        if (isRelativeDevice) {
          val device = event.device
          val supportsRelAxes = device != null &&
            device.getMotionRange(MotionEvent.AXIS_RELATIVE_X) != null &&
            device.getMotionRange(MotionEvent.AXIS_RELATIVE_Y) != null
          val axisX = if (supportsRelAxes) MotionEvent.AXIS_RELATIVE_X else MotionEvent.AXIS_X
          val axisY = if (supportsRelAxes) MotionEvent.AXIS_RELATIVE_Y else MotionEvent.AXIS_Y
          dx = accumulateAxisDelta(event, axisX)
          dy = accumulateAxisDelta(event, axisY)
        } else {
          if (!hasCapturedTouchAnchor) {
            lastCapturedTouchX = event.x
            lastCapturedTouchY = event.y
            hasCapturedTouchAnchor = true
            dx = 0.0
            dy = 0.0
          } else {
            dx = (event.x - lastCapturedTouchX).toDouble()
            dy = (event.y - lastCapturedTouchY).toDouble()
            lastCapturedTouchX = event.x
            lastCapturedTouchY = event.y
          }
        }
        if (dx != 0.0 || dy != 0.0) {
          cursorX += dx
          cursorY += dy
          sendMousePositionToBackend(cursorX, cursorY, true)
        }
        syncMouseButtonState(event.buttonState)
      }
      MotionEvent.ACTION_SCROLL -> {
        val vScroll = event.getAxisValue(MotionEvent.AXIS_VSCROLL).toDouble()
        val hScroll = event.getAxisValue(MotionEvent.AXIS_HSCROLL).toDouble()
        sendScrollToBackend(hScroll, vScroll)
      }
      MotionEvent.ACTION_UP -> {
        hasCapturedTouchAnchor = false
        syncMouseButtonState(event.buttonState)
      }
      MotionEvent.ACTION_BUTTON_PRESS,
      MotionEvent.ACTION_BUTTON_RELEASE,
      -> {
        syncMouseButtonState(event.buttonState)
      }
      MotionEvent.ACTION_CANCEL -> {
        hasCapturedTouchAnchor = false
        syncMouseButtonState(0)
      }
    }
    return true
  }

  private fun handleUncapturedMouseEvent(view: View, event: MotionEvent): Boolean {
    if (isRealMouseEvent(event)) {
      setDesktopInputMode(true)
    }
    if (!bridgeInitialized) return true
    val pointerIndex = findMousePointerIndex(event).coerceAtLeast(0)
    val ex = event.getX(pointerIndex)
    val ey = event.getY(pointerIndex)
    val (sx, sy) = mapTouchToSurface(view, ex, ey)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN,
      MotionEvent.ACTION_UP,
      MotionEvent.ACTION_BUTTON_PRESS,
      MotionEvent.ACTION_BUTTON_RELEASE,
      -> {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
          lastTouchX = ex
          lastTouchY = ey
          if (gameGrabbed) {
            syncPointerCapture()
          }
        }
        if (!gameGrabbed) {
          cursorX = sx
          cursorY = sy
          sendMousePositionToBackend(cursorX, cursorY, false)
        }
        syncMouseButtonState(event.buttonState)
      }
      MotionEvent.ACTION_MOVE -> {
        if (!gameGrabbed) {
          cursorX = sx
          cursorY = sy
          sendMousePositionToBackend(cursorX, cursorY, false)
        } else {
          val dx = ex - lastTouchX
          val dy = ey - lastTouchY
          cursorX += dx.toDouble()
          cursorY += dy.toDouble()
          sendMousePositionToBackend(cursorX, cursorY, true)
        }
        lastTouchX = ex
        lastTouchY = ey
        syncMouseButtonState(event.buttonState)
      }
      MotionEvent.ACTION_CANCEL -> {
        syncMouseButtonState(0)
      }
    }
    return true
  }

  private fun sendRawKeyToBackend(androidKeyCode: Int, state: Int, codepoint: Char): Boolean {
    return when (activeBackend) {
      BackendKind.SDL -> {
        if (state == GLFW_PRESS) {
          if (codepoint != 0.toChar()) {
            SDLInputConnection.nativeCommitText(codepoint.toString(), 0)
          }
          SDLActivity.onNativeKeyDown(androidKeyCode)
        } else {
          SDLActivity.onNativeKeyUp(androidKeyCode)
        }
      }
      BackendKind.GLFW -> GLFW.sendRawKeyEvent(androidKeyCode, state, 0, codepoint)
      BackendKind.NONE -> false
    }
  }

  private fun sendMouseButtonToBackend(motionButton: Int, state: Int) {
    when (activeBackend) {
      BackendKind.SDL -> SDLActivity.onNativeMouseButton(motionButton, state)
      BackendKind.GLFW -> {
        val glfwButton = when (motionButton) {
          MotionEvent.BUTTON_PRIMARY -> MouseCodes.GLFW_MOUSE_BUTTON_LEFT
          MotionEvent.BUTTON_SECONDARY -> MouseCodes.GLFW_MOUSE_BUTTON_RIGHT
          MotionEvent.BUTTON_TERTIARY -> MouseCodes.GLFW_MOUSE_BUTTON_MIDDLE
          else -> MouseCodes.GLFW_MOUSE_BUTTON_LEFT
        }
        GLFW.sendMouseEvent(glfwButton, state, 0)
      }
      BackendKind.NONE -> {}
    }
  }

  private fun sendMousePositionToBackend(x: Double, y: Double, relative: Boolean) {
    when (activeBackend) {
      BackendKind.SDL -> {
        val sendX = if (relative) x - prevSdlX else x
        val sendY = if (relative) y - prevSdlY else y
        SDLActivity.onNativeMouse(
          0,
          MotionEvent.ACTION_MOVE,
          sendX.toFloat(),
          sendY.toFloat(),
          relative,
        )
        prevSdlX = x
        prevSdlY = y
      }
      BackendKind.GLFW -> GLFW.sendMousePosition0(x, y)
      BackendKind.NONE -> {}
    }
  }

  private fun toggleSoftKeyboard() {
    val target = surfaceView ?: return
    target.requestFocus()
    val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return
    imm.showSoftInput(target, InputMethodManager.SHOW_IMPLICIT)
  }

  private fun performClickPulse(motionButton: Int) {
    sendMouseButtonToBackend(motionButton, GLFW_PRESS)
    handler.postDelayed({
      if (bridgeInitialized) {
        sendMouseButtonToBackend(motionButton, GLFW_RELEASE)
      }
    }, 33)
  }

  private fun mapTouchToSurface(view: View, x: Float, y: Float): Pair<Double, Double> {
    val viewW = view.width.coerceAtLeast(1).toDouble()
    val viewH = view.height.coerceAtLeast(1).toDouble()
    val mappedX = (x.toDouble() * surfaceWidth.toDouble()) / viewW
    val mappedY = (y.toDouble() * surfaceHeight.toDouble()) / viewH
    return mappedX.coerceIn(0.0, surfaceWidth.toDouble()) to mappedY.coerceIn(0.0, surfaceHeight.toDouble())
  }

  private fun hotbarAt(view: View, event: MotionEvent, index: Int): Int? {
    val (x, y) = mapTouchToSurface(view, event.getX(index), event.getY(index))
    return hotbarSlot(surfaceWidth, surfaceHeight, guiScale, x.toInt(), y.toInt())
  }

  private fun handleHotbar(view: View, event: MotionEvent): Boolean {
    val index = event.actionIndex
    val pointer = event.getPointerId(index)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
        val slot = hotbarAt(view, event, index) ?: return false
        hotbarTap.start(pointer, slot)
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> {
        if (!hotbarTap.owns(pointer)) return false
        if (event.flags and MotionEvent.FLAG_CANCELED != 0) {
          hotbarTap.cancel()
          return true
        }
        val slot = hotbarTap.finish(pointer, hotbarAt(view, event, index)) ?: return true
        val key = KeyEvent.KEYCODE_1 + slot
        sendRawKeyToBackend(key, GLFW_PRESS, 0.toChar())
        sendRawKeyToBackend(key, GLFW_RELEASE, 0.toChar())
        return true
      }
    }
    return false
  }

  private fun handleGameTouch(view: View, event: MotionEvent): Boolean {
    if (findMousePointerIndex(event) >= 0) {
      return handleUncapturedMouseEvent(view, event)
    }
    if (event.actionMasked == MotionEvent.ACTION_DOWN && desktopInputMode) {
      setDesktopInputMode(false)
    }
    if (!bridgeInitialized) return true
    val isRelative = gameGrabbed
    if (isRelative && controlOverlay?.settings?.tapHotbar == true && handleHotbar(view, event)) {
      return true
    }
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        activeTouchPointerId = event.getPointerId(0)
        val x = event.getX(0)
        val y = event.getY(0)
        val (sx, sy) = mapTouchToSurface(view, x, y)
        lastTouchX = x
        lastTouchY = y
        touchDownX = x
        touchDownY = y
        touchDragging = false
        if (!isRelative) {
          cursorX = sx
          cursorY = sy
          sendMousePositionToBackend(cursorX, cursorY, false)
        }
      }
      MotionEvent.ACTION_MOVE -> {
        if (activeTouchPointerId == MotionEvent.INVALID_POINTER_ID) return true
        val index = event.findPointerIndex(activeTouchPointerId)
        if (index < 0) return true
        val x = event.getX(index)
        val y = event.getY(index)
        val (sx, sy) = mapTouchToSurface(view, x, y)
        val dx = x - lastTouchX
        val dy = y - lastTouchY
        lastTouchX = x
        lastTouchY = y
        if (!isRelative) {
          cursorX = sx
          cursorY = sy
          sendMousePositionToBackend(cursorX, cursorY, false)
          if (!touchDragging) {
            val totalDx = x - touchDownX
            val totalDy = y - touchDownY
            if ((totalDx * totalDx + totalDy * totalDy) > (touchSlopPx * touchSlopPx)) {
              touchDragging = true
              menuDragPressed = true
              sendMouseButtonToBackend(MotionEvent.BUTTON_PRIMARY, GLFW_PRESS)
            }
          }
        } else {
          val controlSettings = controlOverlay?.settings
          val baseSens = (controlSettings?.sensitivity ?: 1.0f).toDouble()
          val sensX = baseSens * (controlSettings?.sensitivityHorizontal ?: 1.0f).toDouble()
          val sensY = baseSens * (controlSettings?.sensitivityVertical ?: 1.0f).toDouble()
          val ySign = if (controlSettings?.invertYLook == true) -1.0 else 1.0
          val totalDx = x - touchDownX
          val totalDy = y - touchDownY
          if (!touchDragging && (totalDx * totalDx + totalDy * totalDy) > (touchSlopPx * touchSlopPx)) {
            touchDragging = true
          }
          cursorX += dx.toDouble() * sensX
          cursorY += dy.toDouble() * sensY * ySign
          sendMousePositionToBackend(cursorX, cursorY, true)
        }
      }
      MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_UP -> {
        val index = event.actionIndex
        if (event.getPointerId(index) != activeTouchPointerId) return true
        if (event.flags and MotionEvent.FLAG_CANCELED != 0) {
          cancelGameTouch()
          return true
        }
        val (sx, sy) = mapTouchToSurface(view, event.getX(index), event.getY(index))
        finishGameTouch(sx, sy, isRelative)
        activeTouchPointerId = MotionEvent.INVALID_POINTER_ID
      }
      MotionEvent.ACTION_CANCEL -> cancelGameTouch()
    }
    return true
  }

  private fun cancelGameTouch() {
    hotbarTap.cancel()
    if (menuDragPressed && bridgeInitialized) {
      sendMouseButtonToBackend(MotionEvent.BUTTON_PRIMARY, GLFW_RELEASE)
    }
    menuDragPressed = false
    touchDragging = false
    activeTouchPointerId = MotionEvent.INVALID_POINTER_ID
  }

  private fun finishGameTouch(sx: Double, sy: Double, isRelative: Boolean) {
    if (!isRelative) {
      if (touchDragging) {
        menuDragPressed = false
        sendMouseButtonToBackend(MotionEvent.BUTTON_PRIMARY, GLFW_RELEASE)
        touchDragging = false
      } else {
        sendMousePositionToBackend(sx, sy, false)
        performClickPulse(MotionEvent.BUTTON_PRIMARY)
      }
    } else if (!touchDragging && controlOverlay?.settings?.crosshair() == false) {
      performClickPulse(MotionEvent.BUTTON_PRIMARY)
    } else {
      touchDragging = false
    }
  }

  private fun failSession(activeTicket: String, home: File, message: String) {
    exitReported = true
    appendLog("[ERROR] $message")
    writeStatus(
      activeTicket,
      home,
      JSONObject()
        .put("state", "failed")
        .put("message", message),
    )
    updateStatusUi(message)
  }

  private fun updateStatusUi(message: String) {
    runOnUiThread {
      statusLabel?.visibility = View.VISIBLE
      statusLabel?.text = message
    }
  }

  private fun appendLog(line: String) {
    Log.i(TAG, line)
    val file = logFile ?: return
    try {
      file.appendText("$line\n")
    } catch (_: Exception) {}
  }

  private fun writeStatus(activeTicket: String, home: File, status: JSONObject) {
    val directory = File(home, "java-launch")
    val destination = File(directory, "$activeTicket.status.json")
    try {
      if (!directory.isDirectory && !directory.mkdirs()) {
        throw IllegalStateException("Could not create java-launch directory")
      }
      val temporary = File(directory, "$activeTicket.status.tmp")
      temporary.writeText(status.toString())
      if (!temporary.renameTo(destination)) {
        temporary.delete()
        throw IllegalStateException("Could not publish Java launch status")
      }
    } catch (error: Exception) {
      Log.e(TAG, "Could not publish Java launch status", error)
    }
  }

  private fun reportUnexpectedExit(activeTicket: String, home: File) {
    val statusFile = File(File(home, "java-launch"), "$activeTicket.status.json")
    try {
      if (!statusFile.isFile) {
        writeStatus(
          activeTicket,
          home,
          JSONObject()
            .put("state", "failed")
            .put("message", "Java Android stopped before reporting a launch result."),
        )
        return
      }
      val state = JSONObject(statusFile.readText()).optString("state")
      if (state != "exited" && state != "failed") {
        writeStatus(
          activeTicket,
          home,
          JSONObject()
            .put("state", "failed")
            .put("message", "Java Android stopped while the game session was active."),
        )
      }
    } catch (error: Exception) {
      Log.e(TAG, "Could not inspect Java launch status", error)
    }
  }

  private fun validatedHome(candidate: String): File? {
    return try {
      val privateDirectory = dataDir.canonicalFile
      val home = File(candidate).canonicalFile
      if (home.isDirectory && isInsideDirectory(home, privateDirectory)) home else null
    } catch (_: Exception) {
      null
    }
  }

  private fun isInsideDirectory(candidate: File, parent: File): Boolean {
    return candidate == parent || candidate.path.startsWith(parent.path + File.separator)
  }

  private fun jsonArrayToList(array: JSONArray?): List<String> {
    if (array == null) return emptyList()
    val result = ArrayList<String>(array.length())
    for (i in 0 until array.length()) {
      result.add(array.getString(i))
    }
    return result
  }
}
