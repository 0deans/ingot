package me.odean.ingot

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import dev.horizon.android.HorizonActivity
import java.io.File
import java.io.FileOutputStream
import org.json.JSONObject

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
    )
    super.onCreate(savedInstanceState)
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
    webView.addJavascriptInterface(HostBridge(applicationContext), "IngotHost")
    // Keep the renderer alive while the app is in the background. Otherwise Android
    // may kill it to reclaim memory and the whole page reloads when the user returns.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
    }
  }
}

/**
 * Exposed to the frontend as `window.IngotHost`. While a server or tunnel is active the
 * UI keeps [ServerHostService] running; without a foreground service Android treats the
 * app as cached once it leaves the screen and cuts off its network access.
 */
class HostBridge(private val context: Context) {
  companion object {
    private const val DEV_RUNTIME_SENTINEL = "ingot-bundled-horizon-development-runtime"
  }

  @JavascriptInterface
  fun isAndroidApp(): Boolean = true

  @JavascriptInterface
  fun start(title: String, detail: String) {
    ServerHostService.start(context, title, detail)
  }

  @JavascriptInterface
  fun stop() {
    ServerHostService.stop(context)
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
      if (statusFile.exists() && !statusFile.delete()) {
        throw IllegalStateException("Could not replace Horizon launch status")
      }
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
