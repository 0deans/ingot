package dev.horizon.android

import android.app.NativeActivity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import java.io.File
import org.json.JSONObject

class HorizonActivity : NativeActivity() {
  companion object {
    const val EXTRA_INGOT_TICKET = "me.odean.ingot.HORIZON_TICKET"
    const val EXTRA_INGOT_HOME = "me.odean.ingot.HORIZON_HOME"
    const val EXTRA_INGOT_RUNTIME = "me.odean.ingot.HORIZON_RUNTIME"
    private const val DOCUMENT_REQUEST = 4101
    private val ticketPattern = Regex("[0-9a-fA-F-]{36}")
  }

  private val handler = Handler(Looper.getMainLooper())
  private var ticket: String? = null
  private var ingotHome: File? = null

  private val stopCheck = object : Runnable {
    override fun run() {
      val activeTicket = ticket ?: return
      val home = ingotHome ?: return
      if (File(File(home, "horizon-launch"), "$activeTicket.stop").isFile ||
        launchReportedFailure()
      ) {
        finish()
        return
      }
      handler.postDelayed(this, 250)
    }
  }

  private external fun nativeDocumentResult(request: Int, result: Int, uri: String?)

  override fun onCreate(savedInstanceState: Bundle?) {
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    ticket = intent?.getStringExtra(EXTRA_INGOT_TICKET)?.takeIf { ticketPattern.matches(it) }
    ingotHome = intent?.getStringExtra(EXTRA_INGOT_HOME)?.let(::validatedHome)
    ticket?.let { activeTicket ->
      val home = ingotHome
      if (home == null) {
        android.util.Log.e("Ingot", "Horizon Android was given an invalid Ingot data directory")
      } else {
        publishActiveTicket(activeTicket, home)
      }
    }
    super.onCreate(savedInstanceState)
    if (ticket != null) {
      if (launchReportedFailure()) {
        finish()
        return
      }
      handler.post(stopCheck)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
  }

  @Deprecated("Android requires the legacy result callback for the native document picker")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != DOCUMENT_REQUEST) return
    nativeDocumentResult(requestCode, resultCode, data?.data?.toString())
  }

  override fun onDestroy() {
    handler.removeCallbacks(stopCheck)
    super.onDestroy()
    ticket?.let { activeTicket ->
      val home = ingotHome
      if (home != null) {
        reportUnexpectedExit(activeTicket, home)
      }
      clearActiveTicket(activeTicket)
    }
    // Winit permits only one EventLoop per process; never leave `:horizon` cached for reuse.
    android.os.Process.killProcess(android.os.Process.myPid())
  }

  private fun publishActiveTicket(activeTicket: String, home: File) {
    val directory = File(filesDir, "horizon-launch")
    val temporary = File(directory, "active-ticket.tmp")
    val destination = File(directory, "active-ticket")
    try {
      if (!directory.isDirectory && !directory.mkdirs()) {
        throw IllegalStateException("Could not create Horizon launch directory")
      }
      val homeTmp = File(directory, "active-home.tmp")
      val homePath = File(directory, "active-home")
      homeTmp.writeText(home.path)
      if (!homeTmp.renameTo(homePath)) {
        deleteIfPresent(homeTmp, "temporary Horizon data directory file")
        throw IllegalStateException("Could not publish the active Horizon data directory")
      }
      temporary.writeText(activeTicket)
      if (!temporary.renameTo(destination)) {
        deleteIfPresent(temporary, "temporary Horizon launch ticket")
        throw IllegalStateException("Could not publish the active Horizon launch ticket")
      }
    } catch (error: Exception) {
      writeFailure(activeTicket, home, error)
    }
  }

  private fun launchReportedFailure(): Boolean {
    val activeTicket = ticket ?: return false
    val home = ingotHome ?: return false
    val statusFile = File(File(home, "horizon-launch"), "$activeTicket.status.json")
    if (!statusFile.isFile) return false
    return try {
      JSONObject(statusFile.readText()).optString("state") == "failed"
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not inspect Horizon launch status", error)
      false
    }
  }

  private fun clearActiveTicket(activeTicket: String) {
    val directory = File(filesDir, "horizon-launch")
    val destination = File(directory, "active-ticket")
    try {
      if (destination.isFile && destination.readText() == activeTicket) {
        deleteIfPresent(destination, "active Horizon launch ticket")
        deleteIfPresent(File(directory, "active-home"), "active Horizon data directory file")
      }
    } catch (error: Exception) {
      android.util.Log.w("Ingot", "Could not clear active Horizon launch ticket", error)
    }
  }

  private fun writeFailure(activeTicket: String, home: File, error: Exception) {
    val statusFile = File(File(home, "horizon-launch"), "$activeTicket.status.json")
    try {
      val directory = statusFile.parentFile
      if (directory == null || (!directory.isDirectory && !directory.mkdirs())) {
        throw IllegalStateException("Could not create Horizon launch directory")
      }
      val temporary = File(directory, "${activeTicket}.status.tmp")
      temporary.writeText(
        JSONObject()
          .put("state", "failed")
          .put("message", "Could not prepare Horizon Android: ${error.message ?: error.javaClass.simpleName}")
          .toString(),
      )
      if (!temporary.renameTo(statusFile)) {
        deleteIfPresent(temporary, "temporary Horizon launch status")
        throw IllegalStateException("Could not publish Horizon launch status")
      }
    } catch (writeError: Exception) {
      android.util.Log.e("Ingot", "Could not report Horizon launch failure", writeError)
    }
  }

  private fun deleteIfPresent(file: File, label: String) {
    if (file.exists() && !file.delete()) {
      android.util.Log.w("Ingot", "Could not delete $label: ${file.path}")
    }
  }

  private fun validatedHome(candidate: String): File? {
    return try {
      val privateDirectory = dataDir.canonicalFile
      val home = File(candidate).canonicalFile
      val insidePrivateDirectory = home == privateDirectory ||
        home.path.startsWith(privateDirectory.path + File.separator)
      if (home.isDirectory && insidePrivateDirectory) home else null
    } catch (_: Exception) {
      null
    }
  }

  private fun reportUnexpectedExit(activeTicket: String, home: File) {
    val statusFile = File(File(home, "horizon-launch"), "$activeTicket.status.json")
    try {
      if (!statusFile.isFile) {
        writeFailure(
          activeTicket,
          home,
          IllegalStateException("Horizon Android stopped before reporting a launch result"),
        )
        return
      }
      val state = JSONObject(statusFile.readText()).optString("state")
      if (state != "exited" && state != "failed") {
        writeFailure(
          activeTicket,
          home,
          IllegalStateException("Horizon Android stopped while the game session was active"),
        )
      }
    } catch (error: Exception) {
      android.util.Log.e("Ingot", "Could not inspect Horizon launch status", error)
    }
  }
}
