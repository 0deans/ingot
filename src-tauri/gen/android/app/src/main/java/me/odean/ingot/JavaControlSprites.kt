package me.odean.ingot

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * Loads the exact Mojang bedrock-samples touch sprites referenced by Horizon Android's
 * `packaging/android/bedrock-controls.json`, verifying SHA-256 checksums before caching
 * them in app-private storage so no Mojang PNGs are bundled in the repo or APK.
 *
 * Calls `onReady` exactly once after cache loading and any missing downloads finish so
 * the overlay never flashes fallback shapes and morphs into textures mid-screen.
 */
class JavaControlSprites(
  private val context: Context,
  private val onReady: () -> Unit,
) {
  companion object {
    private const val TAG = "IngotControlSprites"
    private const val MANIFEST_ASSET = "bedrock-controls.json"
    private const val MAX_FILE_BYTES = 1024 * 1024
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 20_000
    private const val DOWNLOAD_THREADS = 6
  }

  private data class PendingSprite(
    val relPath: String,
    val source: String,
    val expectedHash: String,
    val expectedSize: Long,
    val destination: File,
  )

  private val cacheDir = File(context.filesDir, "horizon-controls")
  private val bitmaps = ConcurrentHashMap<String, Bitmap>()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val loading = AtomicBoolean(false)

  @Volatile var isReady: Boolean = false
    private set
  @Volatile private var closed = false
  @Volatile private var guiChat: Bitmap? = null
  @Volatile private var guiDebug: Bitmap? = null
  @Volatile private var guiPerspective: Bitmap? = null
  @Volatile private var guiMenuFrame: Bitmap? = null

  fun start() {
    if (!loading.compareAndSet(false, true)) return
    Thread({ loadAndSync() }, "ingot-horizon-sprites").start()
  }

  fun close() {
    closed = true
  }

  fun get(path: String): Bitmap? {
    return bitmaps[path]
  }

  fun topIcon(kind: HorizonControl): Bitmap? {
    return when (kind) {
      HorizonControl.CHAT -> guiChat
      HorizonControl.DEBUG -> guiDebug
      HorizonControl.PERSPECTIVE -> guiPerspective
      else -> null
    }
  }

  fun menuFrame(): Bitmap? {
    return guiMenuFrame
  }

  private fun loadAndSync() {
    try {
      val manifest = context.assets.open(MANIFEST_ASSET).bufferedReader().use { JSONObject(it.readText()) }
      val revision = manifest.optString("revision", "")
      val entries = manifest.optJSONArray("files")
      if (revision.isBlank() || entries == null) {
        return
      }

      val missing = ArrayList<PendingSprite>()
      for (i in 0 until entries.length()) {
        if (closed) return
        val item = entries.getJSONObject(i)
        val relPath = item.optString("path", "")
        val source = item.optString("source", "")
        val expectedHash = item.optString("sha256", "")
        val expectedSize = item.optLong("size", -1L)
        if (!relPath.endsWith(".png") || source.isBlank() || expectedHash.length != 64 || expectedSize !in 1..MAX_FILE_BYTES) {
          continue
        }
        val destination = safeChildFile(cacheDir, relPath) ?: continue
        val cachedValid = try {
          destination.isFile && destination.length() == expectedSize && sha256Hex(destination) == expectedHash
        } catch (error: Exception) {
          Log.w(TAG, "Could not verify cached sprite $relPath: ${error.message}")
          false
        }
        if (cachedValid) {
          decodeIntoCache(relPath, destination)
        } else {
          missing.add(PendingSprite(relPath, source, expectedHash, expectedSize, destination))
        }
      }

      if (missing.isNotEmpty() && !closed) {
        downloadMissingInParallel(revision, missing)
      }
    } catch (error: Exception) {
      Log.w(TAG, "Failed to load $MANIFEST_ASSET; using fallback controls", error)
    } finally {
      isReady = true
      loading.set(false)
      notifyReady()
    }
  }

  private fun downloadMissingInParallel(revision: String, missing: List<PendingSprite>) {
    val workerCount = missing.size.coerceAtMost(DOWNLOAD_THREADS)
    val executor = Executors.newFixedThreadPool(workerCount)
    try {
      for (sprite in missing) {
        executor.execute {
          if (closed) return@execute
          val url = "https://raw.githubusercontent.com/Mojang/bedrock-samples/$revision/resource_pack/textures/${sprite.source}"
          try {
            val bytes = fetchVerifiedBytes(url, sprite.expectedSize, sprite.expectedHash)
            val parent = sprite.destination.parentFile ?: return@execute
            if (!parent.isDirectory && !parent.mkdirs()) {
              return@execute
            }
            val tmp = File(parent, "${sprite.destination.name}.tmp")
            FileOutputStream(tmp).use { it.write(bytes) }
            if (!tmp.renameTo(sprite.destination)) {
              tmp.delete()
              return@execute
            }
            decodeIntoCache(sprite.relPath, sprite.destination)
          } catch (error: Exception) {
            Log.w(TAG, "Failed to download Horizon sprite ${sprite.relPath}: ${error.message}")
          }
        }
      }
      executor.shutdown()
      executor.awaitTermination(30, TimeUnit.SECONDS)
    } catch (_: InterruptedException) {
      executor.shutdownNow()
      Thread.currentThread().interrupt()
    }
  }

  private fun decodeIntoCache(relPath: String, file: File) {
    val options = BitmapFactory.Options().apply {
      inScaled = false
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val bitmap = try {
      BitmapFactory.decodeFile(file.absolutePath, options)
    } catch (error: Exception) {
      Log.w(TAG, "Failed to decode Horizon sprite $relPath: ${error.message}")
      null
    } ?: return
    bitmaps[relPath] = bitmap
    if (relPath == "gui.png") {
      extractGuiRegions(bitmap)
    }
  }

  private fun extractGuiRegions(gui: Bitmap) {
    val sx = gui.width / 256f
    val sy = gui.height / 256f
    fun crop(x: Int, y: Int, w: Int, h: Int): Bitmap? {
      val left = (x * sx).toInt().coerceIn(0, gui.width - 1)
      val top = (y * sy).toInt().coerceIn(0, gui.height - 1)
      val width = (w * sx).toInt().coerceAtLeast(1).coerceAtMost(gui.width - left)
      val height = (h * sy).toInt().coerceAtLeast(1).coerceAtMost(gui.height - top)
      return Bitmap.createBitmap(gui, left, top, width, height)
    }

    guiChat = crop(200, 82, 18, 18)
    guiDebug = crop(236, 82, 18, 18)
    guiPerspective = crop(236, 46, 18, 18)

    // Matches Horizon's `menu_frame`: Chat's 18x18 border with the inner speech glyph replaced.
    val frame = Bitmap.createBitmap(18, 18, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(frame)
    val paint = Paint().apply { isFilterBitmap = false }
    val xs = intArrayOf(0, 2, 16, 18)
    val ys = intArrayOf(0, 2, 14, 18)
    val srcXs = floatArrayOf(200f, 202f, 216f, 218f)
    val srcYs = floatArrayOf(82f, 84f, 96f, 100f)
    for (row in 0 until 3) {
      for (col in 0 until 3) {
        val srcRect = if (row == 1 && col == 1) {
          Rect(
            (202f * sx).toInt(),
            (84f * sy).toInt(),
            ((202f + 1f) * sx).toInt().coerceAtLeast((202f * sx).toInt() + 1),
            ((84f + 1f) * sy).toInt().coerceAtLeast((84f * sy).toInt() + 1),
          )
        } else {
          Rect(
            (srcXs[col] * sx).toInt(),
            (srcYs[row] * sy).toInt(),
            (srcXs[col + 1] * sx).toInt().coerceAtLeast((srcXs[col] * sx).toInt() + 1),
            (srcYs[row + 1] * sy).toInt().coerceAtLeast((srcYs[row] * sy).toInt() + 1),
          )
        }
        val dstRect = Rect(xs[col], ys[row], xs[col + 1], ys[row + 1])
        canvas.drawBitmap(gui, srcRect, dstRect, paint)
      }
    }
    guiMenuFrame = frame
  }

  private fun fetchVerifiedBytes(urlString: String, expectedSize: Long, expectedHash: String): ByteArray {
    val connection = (URL(urlString).openConnection() as HttpURLConnection).apply {
      instanceFollowRedirects = false
      connectTimeout = CONNECT_TIMEOUT_MS
      readTimeout = READ_TIMEOUT_MS
      requestMethod = "GET"
    }
    try {
      val code = connection.responseCode
      if (code != HttpURLConnection.HTTP_OK) {
        throw IllegalStateException("HTTP $code")
      }
      val raw = connection.inputStream.use { input ->
        val buffer = ByteArray(expectedSize.toInt() + 1)
        var offset = 0
        while (offset < buffer.size) {
          val n = input.read(buffer, offset, buffer.size - offset)
          if (n <= 0) break
          offset += n
        }
        if (offset.toLong() != expectedSize) {
          throw IllegalStateException("Unexpected sprite byte length ($offset != $expectedSize)")
        }
        buffer.copyOf(offset)
      }
      val actualHash = MessageDigest.getInstance("SHA-256")
        .digest(raw)
        .joinToString("") { "%02x".format(it) }
      if (actualHash != expectedHash) {
        throw IllegalStateException("SHA-256 mismatch")
      }
      return raw
    } finally {
      connection.disconnect()
    }
  }

  private fun safeChildFile(baseDir: File, relativePath: String): File? {
    if (relativePath.isBlank() || relativePath.startsWith("/") || relativePath.contains("..")) {
      return null
    }
    val base = baseDir.canonicalFile
    val candidate = File(base, relativePath).canonicalFile
    if (!candidate.path.startsWith(base.path + File.separator)) {
      return null
    }
    return candidate
  }

  private fun sha256Hex(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buf = ByteArray(8192)
      while (true) {
        val n = input.read(buf)
        if (n <= 0) break
        digest.update(buf, 0, n)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  private fun notifyReady() {
    if (closed) return
    mainHandler.post {
      if (!closed) {
        onReady()
      }
    }
  }
}
