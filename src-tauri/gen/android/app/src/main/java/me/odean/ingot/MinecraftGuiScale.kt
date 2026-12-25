package me.odean.ingot

import android.os.FileObserver
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import java.io.File
import java.io.IOException

internal class MinecraftGuiScale(private val options: File) {
  var value = 0
    private set

  fun refresh(): Boolean {
    val saved = options.useLines { lines ->
      val line = lines.firstOrNull { it.startsWith("guiScale:") }
      line?.substringAfter(':')?.trim()?.toIntOrNull()
    }
    if (saved == null || saved < 0) return false
    value = saved
    return true
  }
}

internal class GuiScaleMonitor(
  directory: File,
  private val onChange: (Int) -> Unit,
) {
  private val scale = MinecraftGuiScale(File(directory, "options.txt"))
  private val main = Handler(Looper.getMainLooper())
  private val thread = HandlerThread("ingot-gui-scale").apply { start() }
  private val worker = Handler(thread.looper)
  @Volatile private var closed = false

  private val readOptions = Runnable {
    try {
      val previous = scale.value
      if (scale.refresh() && scale.value != previous) {
        val updated = scale.value
        main.post { if (!closed) onChange(updated) }
      }
    } catch (error: IOException) {
      Log.w("IngotJavaGame", "Could not refresh GUI scale, keeping previous value", error)
    } catch (error: SecurityException) {
      Log.w("IngotJavaGame", "Cannot access Minecraft GUI scale", error)
    }
  }

  // Watch the directory so replacing options.txt does not detach the watch.
  private val observer = object : FileObserver(directory.absolutePath, FileObserver.CLOSE_WRITE or FileObserver.MOVED_TO) {
    override fun onEvent(event: Int, path: String?) {
      if (path == "options.txt") refresh()
    }
  }

  fun start() {
    observer.startWatching()
    refresh()
  }

  fun refresh() {
    if (closed) return
    worker.removeCallbacks(readOptions)
    worker.post(readOptions)
  }

  fun close() {
    closed = true
    observer.stopWatching()
    thread.quit()
  }
}
