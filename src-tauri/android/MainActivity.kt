package me.odean.ingot

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import dev.horizon.android.HorizonActivity
import java.io.File
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import org.json.JSONObject

class MainActivity : TauriActivity() {
  companion object {
    @Volatile
    private var launcher = WeakReference<MainActivity>(null)

    @JvmStatic
    fun hasLauncher(): Boolean = launcher.get() != null
  }

  private var hostBridge: HostBridge? = null
  private var activityVisible = false
  private var filePickerLauncher: ActivityResultLauncher<Array<String>>? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
    )
    filePickerLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
      hostBridge?.handlePickedDocument(uri)
    }
    super.onCreate(savedInstanceState)
    // Tao registers the new activity during super.onCreate, before Rust can attach a window.
    launcher = WeakReference(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }
    WindowCompat.getInsetsController(window, window.decorView).apply {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      hide(WindowInsetsCompat.Type.statusBars())
    }

    try {
      val libDir = applicationInfo.nativeLibraryDir
      android.system.Os.setenv("ANDROID_APP_LIB_DIR", libDir, true)
    } catch (_: Exception) {}

    // Needed to show the foreground-service notification on Android 13+
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
    }

    val contentView = findViewById<android.view.View>(android.R.id.content)
    if (contentView != null) {
      ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, windowInsets ->
        val insets = windowInsets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        // Draw into the cutout on either rotation while keeping navigation controls reachable.
        val navigation = windowInsets.getInsets(WindowInsetsCompat.Type.navigationBars())
        view.setPadding(navigation.left, navigation.top, navigation.right, navigation.bottom)
        windowInsets.inset(insets.left, insets.top, insets.right, insets.bottom)
      }
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.setBackgroundColor(Color.parseColor("#09090b"))
    hostBridge?.release()
    val bridge = HostBridge(applicationContext, WeakReference(this), WeakReference(webView))
    hostBridge = bridge
    bridge.setActivityVisible(activityVisible)
    webView.addJavascriptInterface(bridge, "IngotHost")
    // Keep the renderer alive while the app is in the background. Otherwise Android
    // may kill it to reclaim memory and the whole page reloads when the user returns.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
    }
  }

  override fun onResume() {
    super.onResume()
    activityVisible = true
    hostBridge?.setActivityVisible(true)
  }

  override fun onPause() {
    // GmsBarcodeScanning launches Play Services' scanner Activity on top of MainActivity,
    // which triggers onPause() during a normal scan; only release if the Activity is finishing.
    if (isFinishing) {
      hostBridge?.release()
    }
    activityVisible = false
    hostBridge?.setActivityVisible(false)
    super.onPause()
  }

  internal fun launchDocumentPicker(mimeTypes: Array<String>) {
    val launcher = filePickerLauncher
      ?: throw IllegalStateException("Android document picker is unavailable.")
    launcher.launch(mimeTypes)
  }

  override fun onDestroy() {
    if (launcher.get() === this) launcher.clear()
    hostBridge?.release()
    hostBridge = null
    filePickerLauncher = null
    super.onDestroy()
  }
}

/**
 * Exposed to the frontend as `window.IngotHost`. While a server or tunnel is active the
 * UI keeps [ServerHostService] running; without a foreground service Android treats the
 * app as cached once it leaves the screen and cuts off its network access.
 */
class HostBridge(
  private val context: Context,
  private val activityRef: WeakReference<MainActivity>,
  private val webViewRef: WeakReference<WebView>,
) {
  companion object {
    private const val DEV_RUNTIME_SENTINEL = "ingot-bundled-horizon-development-runtime"
    private val SCAN_REQUEST_ID_REGEX = Regex("[a-zA-Z0-9_-]{1,128}")
    private const val MAX_PICKED_FILE_BYTES = 512L * 1024L * 1024L
  }

  private data class PendingFilePick(
    val requestId: String,
    val allowedExtensions: Set<String>,
  )

  private val mainHandler = Handler(Looper.getMainLooper())
  private val scanLock = Any()
  private var activeScanRequestId: String? = null
  private val filePickLock = Any()
  private var pendingFilePick: PendingFilePick? = null
  private var lanDiscoveryRequested = false
  private var activityVisible = false
  private var multicastLock: WifiManager.MulticastLock? = null
  private val serviceStopListener = ServerHostService.ServiceStopListener { reason ->
    dispatchHostServiceStopped(reason)
  }

  init {
    ServerHostService.setStopListener(serviceStopListener)
  }

  @JavascriptInterface
  fun isAndroidApp(): Boolean = true

  @JavascriptInterface
  fun hasQrScanner(): Boolean = true

  @JavascriptInterface
  fun scanPairingQrCode(requestId: String) {
    if (!requestId.matches(SCAN_REQUEST_ID_REGEX)) {
      return
    }
    val supersededRequestId = synchronized(scanLock) {
      if (activeScanRequestId == requestId) {
        return
      }
      val previous = activeScanRequestId
      activeScanRequestId = requestId
      previous
    }
    if (supersededRequestId != null) {
      dispatchQrScanResult(
        JSONObject()
          .put("requestId", supersededRequestId)
          .put("kind", "cancelled")
      )
    }

    mainHandler.post {
      val stillActive = synchronized(scanLock) { activeScanRequestId == requestId }
      if (!stillActive) {
        return@post
      }
      val activity = activityRef.get()
      val webView = webViewRef.get()
      if (activity == null || activity.isFinishing || activity.isDestroyed || webView == null) {
        if (claimActiveScanRequest(requestId) && webView != null) {
          dispatchQrScanResult(
            JSONObject()
              .put("requestId", requestId)
              .put("kind", "unavailable")
              .put("reason", "Android activity is unavailable for QR scanning.")
          )
        }
        return@post
      }

      try {
        val options = GmsBarcodeScannerOptions.Builder()
          .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
          .build()
        val scanner = GmsBarcodeScanning.getClient(activity, options)
        scanner.startScan()
          .addOnSuccessListener { barcode ->
            if (!claimActiveScanRequest(requestId)) {
              return@addOnSuccessListener
            }
            val rawValue = barcode.rawValue
            if (rawValue.isNullOrBlank()) {
              dispatchQrScanResult(
                JSONObject()
                  .put("requestId", requestId)
                  .put("kind", "failed")
                  .put("reason", "Scanned QR code did not contain text.")
              )
              return@addOnSuccessListener
            }
            dispatchQrScanResult(
              JSONObject()
                .put("requestId", requestId)
                .put("kind", "scanned")
                .put("payload", rawValue)
            )
          }
          .addOnCanceledListener {
            if (!claimActiveScanRequest(requestId)) {
              return@addOnCanceledListener
            }
            dispatchQrScanResult(
              JSONObject()
                .put("requestId", requestId)
                .put("kind", "cancelled")
            )
          }
          .addOnFailureListener { error ->
            if (!claimActiveScanRequest(requestId)) {
              return@addOnFailureListener
            }
            dispatchQrScanError(requestId, error)
          }
      } catch (error: Exception) {
        if (claimActiveScanRequest(requestId)) {
          dispatchQrScanError(requestId, error)
        }
      }
    }
  }

  @JavascriptInterface
  fun cancelPairingQrScan(requestId: String) {
    if (!requestId.matches(SCAN_REQUEST_ID_REGEX)) {
      return
    }
    if (!claimActiveScanRequest(requestId)) {
      return
    }
    dispatchQrScanResult(
      JSONObject()
        .put("requestId", requestId)
        .put("kind", "cancelled")
    )
  }

  @Synchronized
  fun release() {
    ServerHostService.clearStopListener(serviceStopListener)
    lanDiscoveryRequested = false
    activityVisible = false
    releaseMulticastLock()
    synchronized(scanLock) {
      activeScanRequestId = null
    }
    activityRef.clear()
    webViewRef.clear()
  }

  private fun claimActiveScanRequest(requestId: String): Boolean {
    synchronized(scanLock) {
      if (activeScanRequestId != requestId) {
        return false
      }
      activeScanRequestId = null
      return true
    }
  }

  private fun dispatchQrScanError(requestId: String, error: Exception) {
    if (error is MlKitException) {
      when (error.errorCode) {
        MlKitException.CODE_SCANNER_CANCELLED -> {
          dispatchQrScanResult(
            JSONObject()
              .put("requestId", requestId)
              .put("kind", "cancelled")
          )
          return
        }
        MlKitException.CODE_SCANNER_UNAVAILABLE,
        MlKitException.CODE_SCANNER_CAMERA_PERMISSION_NOT_GRANTED,
        MlKitException.CODE_SCANNER_GOOGLE_PLAY_SERVICES_VERSION_TOO_OLD,
        MlKitException.CODE_SCANNER_APP_NAME_UNAVAILABLE -> {
          dispatchQrScanResult(
            JSONObject()
              .put("requestId", requestId)
              .put("kind", "unavailable")
              .put("reason", "QR scanner is unavailable on this device. Paste the invitation code instead.")
          )
          return
        }
      }
    }
    dispatchQrScanResult(
      JSONObject()
        .put("requestId", requestId)
        .put("kind", "failed")
        .put("reason", error.message ?: "QR code scan failed.")
    )
  }

  private fun dispatchQrScanResult(result: JSONObject) {
    val quoted = JSONObject.quote(result.toString())
    val script = "window.__INGOT_ON_QR_SCAN_RESULT__?.(JSON.parse($quoted));"
    mainHandler.post {
      val webView = webViewRef.get() ?: return@post
      webView.evaluateJavascript(script, null)
    }
  }

  private fun dispatchHostServiceStopped(reason: String) {
    val payload = JSONObject().put("reason", reason)
    val quoted = JSONObject.quote(payload.toString())
    val script = "window.__INGOT_ON_HOST_SERVICE_STOPPED__?.(JSON.parse($quoted));"
    mainHandler.post {
      val webView = webViewRef.get() ?: return@post
      webView.evaluateJavascript(script, null)
    }
  }

  @JavascriptInterface
  fun isHostServiceRunning(): Boolean = ServerHostService.isRunning()

  @JavascriptInterface
  @Synchronized
  fun syncLanDiscoveryDemand(active: Boolean): Boolean {
    lanDiscoveryRequested = active
    return syncMulticastLock()
  }

  @Synchronized
  fun setActivityVisible(visible: Boolean) {
    activityVisible = visible
    if (!syncMulticastLock()) {
      android.util.Log.e("Ingot", "Could not synchronize the LAN discovery multicast lock")
    }
  }

  @JavascriptInterface
  fun canEnableIdleHosting(): Boolean = false

  @Synchronized
  private fun syncMulticastLock(): Boolean {
    if (lanDiscoveryRequested && activityVisible) {
      if (multicastLock?.isHeld == true) {
        return true
      }
      return try {
        val wifiManager = context.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val nextLock = wifiManager.createMulticastLock("Ingot::VisibleLanDiscovery").apply {
          setReferenceCounted(false)
          acquire()
        }
        multicastLock = nextLock
        true
      } catch (error: Exception) {
        android.util.Log.e("Ingot", "Could not acquire the LAN discovery multicast lock", error)
        false
      }
    }
    releaseMulticastLock()
    return true
  }

  @Synchronized
  private fun releaseMulticastLock() {
    try {
      multicastLock?.let { lock ->
        if (lock.isHeld) {
          lock.release()
        }
      }
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not release the LAN discovery multicast lock", error)
    } finally {
      multicastLock = null
    }
  }

  @JavascriptInterface
  fun syncForegroundServiceDemand(shouldRun: Boolean, title: String, detail: String) {
    if (shouldRun) {
      val effectiveTitle = title.trim().ifEmpty { "Ingot server host" }
      val effectiveDetail = detail.trim().ifEmpty { "Running" }
      ServerHostService.start(context, effectiveTitle, effectiveDetail)
      return
    }
    ServerHostService.stop(context)
  }

  @JavascriptInterface
  fun start(title: String, detail: String) {
    syncForegroundServiceDemand(true, title, detail)
  }

  @JavascriptInterface
  fun stop() {
    syncForegroundServiceDemand(false, "", "")
  }

  @JavascriptInterface
  fun launchJavaSession(
    ticket: String,
    appDataDirectory: String,
    runtimeArchivePath: String,
    rendererId: String,
  ) {
    if (!ticket.matches(Regex("[0-9a-fA-F-]{36}"))) return
    val appDataDirectoryFile = try {
      File(appDataDirectory).canonicalFile
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not resolve the Java data directory", error)
      return
    }
    val privateFilesDirectory = try {
      context.dataDir.canonicalFile
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not resolve the private application directory", error)
      return
    }
    val isInsidePrivateDirectory = appDataDirectoryFile == privateFilesDirectory ||
      appDataDirectoryFile.path.startsWith(privateFilesDirectory.path + File.separator)
    if (!appDataDirectoryFile.isDirectory || !isInsidePrivateDirectory) {
      android.util.Log.e("Ingot", "Refusing an invalid Java data directory")
      return
    }
    val runtimeDirectory = File(appDataDirectoryFile, "engines/java-android").canonicalFile
    val runtimeFile = try {
      File(runtimeArchivePath).canonicalFile
    } catch (error: Exception) {
      writeJavaLaunchFailure(appDataDirectoryFile, ticket, "Could not resolve the selected Android Java runtime")
      return
    }
    val isInsideRuntimeDirectory = runtimeFile.path.startsWith(runtimeDirectory.path + File.separator)
    if (!isInsideRuntimeDirectory || (!runtimeFile.isFile && !runtimeFile.isDirectory)) {
      writeJavaLaunchFailure(appDataDirectoryFile, ticket, "The selected Android Java runtime is invalid")
      return
    }
    try {
      val intent = Intent().apply {
        setClassName(context, "me.odean.ingot.JavaGameActivity")
        putExtra(JavaGameActivity.EXTRA_INGOT_TICKET, ticket)
        putExtra(JavaGameActivity.EXTRA_INGOT_HOME, appDataDirectoryFile.path)
        putExtra(JavaGameActivity.EXTRA_INGOT_RUNTIME, runtimeFile.path)
        putExtra(JavaGameActivity.EXTRA_INGOT_RENDERER, rendererId)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
    } catch (error: Exception) {
      writeJavaLaunchFailure(
        appDataDirectoryFile,
        ticket,
        "Could not start Java Android: ${error.message ?: error.javaClass.simpleName}",
      )
    }
  }

  private fun writeJavaLaunchFailure(appDataDirectory: File, ticket: String, message: String) {
    val statusFile = File(File(appDataDirectory, "java-launch"), "$ticket.status.json")
    val status = JSONObject()
      .put("state", "failed")
      .put("message", message)
    try {
      val directory = statusFile.parentFile
      if (directory == null || (!directory.isDirectory && !directory.mkdirs())) {
        throw IllegalStateException("Could not create Java launch directory")
      }
      val temporary = File(directory, "$ticket.status.tmp")
      temporary.writeText(status.toString())
      if (!temporary.renameTo(statusFile)) {
        throw IllegalStateException("Could not publish Java launch status")
      }
    } catch (writeError: Exception) {
      android.util.Log.e("Ingot", "Could not report Java launch failure", writeError)
    }
  }

  @JavascriptInterface
  fun launchHorizonSession(ticket: String, appDataDirectory: String, runtimeLibraryPath: String) {
    if (!ticket.matches(Regex("[0-9a-fA-F-]{36}"))) return
    val appDataDirectoryFile = try {
      File(appDataDirectory).canonicalFile
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not resolve the Horizon data directory", error)
      return
    }
    val privateFilesDirectory = try {
      context.dataDir.canonicalFile
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not resolve the private application directory", error)
      return
    }
    val isInsidePrivateDirectory = appDataDirectoryFile == privateFilesDirectory ||
      appDataDirectoryFile.path.startsWith(privateFilesDirectory.path + File.separator)
    if (!appDataDirectoryFile.isDirectory || !isInsidePrivateDirectory) {
      android.util.Log.e("Ingot", "Refusing an invalid Horizon data directory")
      return
    }
    val runtimeLibrary = try {
      if (runtimeLibraryPath == DEV_RUNTIME_SENTINEL) {
        installBundledDevelopmentRuntime(appDataDirectoryFile)
      } else {
        File(runtimeLibraryPath).canonicalFile
      }
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not resolve the Horizon Android runtime", error)
      writeLaunchFailure(
        appDataDirectoryFile,
        ticket,
        "Could not prepare the selected Horizon Android runtime",
      )
      return
    }
    val runtimeDirectory = File(appDataDirectoryFile, "engines/horizon-android").canonicalFile
    val isInsideRuntimeDirectory = runtimeLibrary.path.startsWith(
      runtimeDirectory.path + File.separator,
    )
    if (!isInsideRuntimeDirectory || runtimeLibrary.name != "libhorizon_runtime.so" ||
      !runtimeLibrary.isFile || runtimeLibrary.canWrite()
    ) {
      android.util.Log.e("Ingot", "Refusing an invalid Horizon Android runtime")
      writeLaunchFailure(
        appDataDirectoryFile,
        ticket,
        "The selected Horizon Android runtime is invalid",
      )
      return
    }
    try {
      val intent = Intent().apply {
        setClassName(context, "dev.horizon.android.HorizonActivity")
        putExtra(HorizonActivity.EXTRA_INGOT_TICKET, ticket)
        putExtra(HorizonActivity.EXTRA_INGOT_HOME, appDataDirectoryFile.path)
        putExtra(HorizonActivity.EXTRA_INGOT_RUNTIME, runtimeLibrary.path)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
    } catch (error: Exception) {
      writeLaunchFailure(
        appDataDirectoryFile,
        ticket,
        "Could not start Horizon Android: ${error.message ?: error.javaClass.simpleName}",
      )
    }
  }

  private fun writeLaunchFailure(appDataDirectory: File, ticket: String, message: String) {
    val statusFile = File(File(appDataDirectory, "horizon-launch"), "$ticket.status.json")
    val status = JSONObject()
      .put("state", "failed")
      .put("message", message)
    try {
      val directory = statusFile.parentFile
      if (directory == null || (!directory.isDirectory && !directory.mkdirs())) {
        throw IllegalStateException("Could not create Horizon launch directory")
      }
      val temporary = File(directory, "$ticket.status.tmp")
      temporary.writeText(status.toString())
      if (!temporary.renameTo(statusFile)) {
        throw IllegalStateException("Could not publish Horizon launch status")
      }
    } catch (writeError: Exception) {
      android.util.Log.e("Ingot", "Could not report Horizon launch failure", writeError)
    }
  }

  @Synchronized
  private fun installBundledDevelopmentRuntime(appDataDirectory: File): File {
    val runtimeDirectory = File(
      appDataDirectory,
      "engines/horizon-android/android-local-development",
    )
    if (!runtimeDirectory.isDirectory && !runtimeDirectory.mkdirs()) {
      throw IllegalStateException("Could not create the local Horizon runtime directory")
    }
    val destination = File(runtimeDirectory, "libhorizon_runtime.so")
    val apkModifiedAt = File(context.applicationInfo.sourceDir).lastModified()
    if (apkModifiedAt > 0 && destination.isFile && !destination.canWrite() &&
      destination.lastModified() == apkModifiedAt
    ) {
      return destination.canonicalFile
    }
    val temporary = File.createTempFile("horizon-runtime-", ".partial", runtimeDirectory)
    try {
      FileOutputStream(temporary).use { output ->
        if (!temporary.setReadOnly()) {
          throw IllegalStateException("Could not protect the local Horizon runtime")
        }
        context.assets.open("horizon-runtime/libhorizon_runtime.so").use { input ->
          input.copyTo(output)
        }
        if (apkModifiedAt > 0 && !temporary.setLastModified(apkModifiedAt)) {
          throw IllegalStateException("Could not record the bundled Horizon runtime version")
        }
        output.fd.sync()
      }
      if (!temporary.renameTo(destination)) {
        throw IllegalStateException("Could not publish the local Horizon runtime")
      }
    } catch (error: Exception) {
      if (!temporary.delete()) {
        error.addSuppressed(IllegalStateException("Could not remove the partial Horizon runtime"))
      }
      throw error
    }
    return destination.canonicalFile
  }

  /** Opens the system share sheet with plain text (e.g. a server invite) */
  @JavascriptInterface
  fun shareText(title: String, text: String) {
    val send = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_SUBJECT, title)
      putExtra(Intent.EXTRA_TEXT, text)
    }
    context.startActivity(
      Intent.createChooser(send, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
  }

  /** Opens the system document picker and stages the selected file under cacheDir/imports. */
  @JavascriptInterface
  fun pickFile(requestId: String, mimeTypesCsv: String, allowedExtensionsCsv: String) {
    if (!requestId.matches(SCAN_REQUEST_ID_REGEX)) {
      return
    }
    val extensions = allowedExtensionsCsv
      .split(',')
      .map { it.trim().trimStart('.').lowercase() }
      .filter { it.isNotEmpty() }
      .toSet()
    val mimeTypes = mimeTypesCsv
      .split(',')
      .map { it.trim() }
      .filter { it.isNotEmpty() }
      .ifEmpty { listOf("*/*") }
      .toTypedArray()

    val superseded = synchronized(filePickLock) {
      val prev = pendingFilePick
      pendingFilePick = PendingFilePick(requestId, extensions)
      prev
    }
    if (superseded != null && superseded.requestId != requestId) {
      dispatchFilePickResult(
        JSONObject()
          .put("requestId", superseded.requestId)
          .put("kind", "cancelled")
      )
    }

    mainHandler.post {
      val active = synchronized(filePickLock) { pendingFilePick?.requestId == requestId }
      if (!active) {
        return@post
      }
      val activity = activityRef.get()
      if (activity == null || activity.isFinishing || activity.isDestroyed) {
        if (claimPendingFilePick(requestId) != null) {
          dispatchFilePickResult(
            JSONObject()
              .put("requestId", requestId)
              .put("kind", "failed")
              .put("reason", "Android activity is unavailable for file selection.")
          )
        }
        return@post
      }
      try {
        activity.launchDocumentPicker(mimeTypes)
      } catch (error: Exception) {
        if (claimPendingFilePick(requestId) != null) {
          dispatchFilePickResult(
            JSONObject()
              .put("requestId", requestId)
              .put("kind", "failed")
              .put("reason", error.message ?: "Could not open file picker.")
          )
        }
      }
    }
  }

  @JavascriptInterface
  fun cancelFilePick(requestId: String) {
    if (!requestId.matches(SCAN_REQUEST_ID_REGEX)) {
      return
    }
    if (claimPendingFilePick(requestId) != null) {
      dispatchFilePickResult(
        JSONObject()
          .put("requestId", requestId)
          .put("kind", "cancelled")
      )
    }
  }

  internal fun handlePickedDocument(uri: Uri?) {
    val request = synchronized(filePickLock) {
      val current = pendingFilePick
      pendingFilePick = null
      current
    } ?: return

    if (uri == null) {
      dispatchFilePickResult(
        JSONObject()
          .put("requestId", request.requestId)
          .put("kind", "cancelled")
      )
      return
    }

    Thread({
      try {
        val staged = copyDocumentToImportCache(uri, request.allowedExtensions)
        dispatchFilePickResult(
          JSONObject()
            .put("requestId", request.requestId)
            .put("kind", "picked")
            .put("path", staged.absolutePath)
            .put("name", staged.name)
            .put("size", staged.length())
        )
      } catch (error: Exception) {
        dispatchFilePickResult(
          JSONObject()
            .put("requestId", request.requestId)
            .put("kind", "failed")
            .put("reason", error.message ?: "Could not import selected file.")
        )
      }
    }, "ingot-file-import").start()
  }

  private fun claimPendingFilePick(requestId: String): PendingFilePick? {
    return synchronized(filePickLock) {
      val current = pendingFilePick
      if (current?.requestId == requestId) {
        pendingFilePick = null
        current
      } else {
        null
      }
    }
  }

  private fun copyDocumentToImportCache(uri: Uri, allowedExtensions: Set<String>): File {
    val resolver = context.contentResolver
    var displayName: String? = null
    var reportedSize: Long? = null
    resolver.query(
      uri,
      arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
      null,
      null,
      null,
    )?.use { cursor ->
      if (cursor.moveToFirst()) {
        val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
          displayName = cursor.getString(nameIndex)
        }
        val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
        if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
          reportedSize = cursor.getLong(sizeIndex)
        }
      }
    }

    if (reportedSize != null && reportedSize!! > MAX_PICKED_FILE_BYTES) {
      throw IllegalArgumentException("Selected file exceeds the 512 MiB limit.")
    }

    val rawName = displayName?.substringAfterLast('/')?.substringAfterLast('\\')?.trim().orEmpty()
    val sanitizedName = rawName
      .replace(Regex("[^a-zA-Z0-9._-]"), "_")
      .trim('.')
      .ifEmpty {
        val fallbackExt = allowedExtensions.firstOrNull() ?: "bin"
        "import.$fallbackExt"
      }
    val lowerName = sanitizedName.lowercase()
    if (allowedExtensions.isNotEmpty() && allowedExtensions.none { lowerName.endsWith(".$it") }) {
      val expected = allowedExtensions.joinToString(", ") { ".$it" }
      throw IllegalArgumentException("Unsupported file type. Expected one of: $expected")
    }

    val importsRoot = File(context.cacheDir, "imports")
    val batchDir = File(importsRoot, java.util.UUID.randomUUID().toString())
    if (!batchDir.isDirectory && !batchDir.mkdirs()) {
      throw IllegalStateException("Could not prepare import cache directory.")
    }
    val destination = File(batchDir, sanitizedName)
    val tempFile = File(batchDir, "$sanitizedName.partial")
    try {
      val input = resolver.openInputStream(uri)
        ?: throw IllegalStateException("Could not open selected document.")
      input.use { stream ->
        FileOutputStream(tempFile).use { output ->
          val buffer = ByteArray(64 * 1024)
          var total = 0L
          while (true) {
            val read = stream.read(buffer)
            if (read <= 0) break
            total += read
            if (total > MAX_PICKED_FILE_BYTES) {
              throw IllegalArgumentException("Selected file exceeds the 512 MiB limit.")
            }
            output.write(buffer, 0, read)
          }
          output.fd.sync()
        }
      }
      if (!tempFile.renameTo(destination)) {
        throw IllegalStateException("Could not stage imported file.")
      }
      return destination
    } catch (error: Exception) {
      tempFile.delete()
      destination.delete()
      batchDir.delete()
      throw error
    }
  }

  private fun dispatchFilePickResult(payload: JSONObject) {
    val serialized = payload.toString()
    mainHandler.post {
      val webView = webViewRef.get() ?: return@post
      webView.evaluateJavascript(
        "window.__INGOT_ON_FILE_PICK_RESULT__ && window.__INGOT_ON_FILE_PICK_RESULT__($serialized)",
        null,
      )
    }
  }

  /** Shares a file the app exported into its cache folder (e.g. a server backup) */
  @JavascriptInterface
  fun shareFile(path: String, mimeType: String, title: String) {
    val file = File(path).canonicalFile
    // Only files the app itself wrote to its cache may be handed to other apps
    if (!file.path.startsWith(context.cacheDir.canonicalPath + File.separator) || !file.isFile) return
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mimeType
      putExtra(Intent.EXTRA_STREAM, uri)
      putExtra(Intent.EXTRA_SUBJECT, title)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(
      Intent.createChooser(send, title)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    )
  }
}
