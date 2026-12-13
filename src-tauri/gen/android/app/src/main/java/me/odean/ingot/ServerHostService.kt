package me.odean.ingot

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Android Foreground Service to host Minecraft servers with guaranteed persistence.
 * Prevents OS and OEM background killers from stopping server processes.
 * Holds CPU PARTIAL_WAKE_LOCK and high-performance Wi-Fi lock during server uptime.
 */
class ServerHostService : Service() {

    fun interface ServiceStopListener {
        fun onServiceStopped(reason: String)
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var multicastLock: WifiManager.MulticastLock? = null

    companion object {
        const val CHANNEL_ID = "ingot_server_host_channel"
        const val NOTIFICATION_ID = 25565
        const val ACTION_START = "me.odean.ingot.START"
        const val ACTION_STOP = "me.odean.ingot.STOP"
        const val ACTION_UPDATE_STATUS = "me.odean.ingot.UPDATE_STATUS"
        const val EXTRA_TITLE = "title"
        const val EXTRA_DETAIL = "detail"
        const val EXTRA_STOP_REASON = "stop_reason"
        const val STOP_REASON_NOTIFICATION = "notification"
        const val STOP_REASON_SYSTEM_RESTART = "system_restart"
        const val STOP_REASON_START_FAILED = "start_failed"

        @Volatile
        private var running: Boolean = false
        private val listenerLock = Any()
        private var stopListener: ServiceStopListener? = null

        fun isRunning(): Boolean = running

        fun setStopListener(listener: ServiceStopListener?) {
            synchronized(listenerLock) {
                stopListener = listener
            }
        }

        fun clearStopListener(listener: ServiceStopListener) {
            synchronized(listenerLock) {
                if (stopListener === listener) {
                    stopListener = null
                }
            }
        }

        private fun notifyStopped(reason: String) {
            val listener = synchronized(listenerLock) { stopListener }
            listener?.onServiceStopped(reason)
        }

        /** Starts the service, or updates its notification if already running */
        fun start(context: Context, title: String, detail: String) {
            val effectiveTitle = title.trim().ifEmpty { "Ingot server host" }
            val effectiveDetail = detail.trim().ifEmpty { "Running" }
            val intent = Intent(context, ServerHostService::class.java).apply {
                action = if (running) ACTION_UPDATE_STATUS else ACTION_START
                putExtra(EXTRA_TITLE, effectiveTitle)
                putExtra(EXTRA_DETAIL, effectiveDetail)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            val intent = Intent(context, ServerHostService::class.java)
            context.stopService(intent)
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            // Sticky restart after process death: in-process servers/tunnels are gone until UI reconciles.
            startForegroundCompat(buildNotification("Ingot server host", "Reconciling host state"))
            running = false
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
            notifyStopped(STOP_REASON_SYSTEM_RESTART)
            return START_NOT_STICKY
        }

        val action = intent.action ?: ACTION_START
        if (action == ACTION_STOP) {
            val reason = intent.getStringExtra(EXTRA_STOP_REASON)
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: STOP_REASON_NOTIFICATION
            running = false
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
            notifyStopped(reason)
            return START_NOT_STICKY
        }

        val title = intent.getStringExtra(EXTRA_TITLE)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: "Ingot server host"
        val detail = intent.getStringExtra(EXTRA_DETAIL)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: "Running"

        val notification = buildNotification(title, detail)
        startForegroundCompat(notification)
        try {
            acquireLocks()
        } catch (error: Exception) {
            android.util.Log.e("Ingot", "Could not acquire Android host service locks", error)
            running = false
            releaseLocks()
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf(startId)
            notifyStopped(STOP_REASON_START_FAILED)
            return START_NOT_STICKY
        }
        running = true

        return START_STICKY
    }

    private fun startForegroundCompat(notification: Notification) {
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
    }

    @Synchronized
    private fun acquireLocks() {
        // 1. Acquire CPU PARTIAL_WAKE_LOCK to prevent CPU sleep when screen turns off
        if (wakeLock?.isHeld != true) {
            val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = powerManager.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "Ingot::ServerWakeLock"
            ).apply {
                setReferenceCounted(false)
                acquire()
            }
        }

        // 2. Acquire High-Performance Wi-Fi Lock to prevent radio throttling
        if (wifiLock?.isHeld != true) {
            val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            wifiLock = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                wifiManager.createWifiLock(
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY,
                    "Ingot::ServerWifiLock"
                )
            } else {
                @Suppress("DEPRECATION")
                wifiManager.createWifiLock(
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF,
                    "Ingot::ServerWifiLock"
                )
            }.apply {
                setReferenceCounted(false)
                acquire()
            }
        }

        if (multicastLock?.isHeld != true) {
            val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            multicastLock = wifiManager.createMulticastLock("Ingot::LanDiscoveryLock").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    @Synchronized
    private fun releaseLocks() {
        try {
            wakeLock?.let {
                if (it.isHeld) it.release()
            }
        } catch (_: Exception) {
        } finally {
            wakeLock = null
        }

        try {
            wifiLock?.let {
                if (it.isHeld) it.release()
            }
        } catch (_: Exception) {
        } finally {
            wifiLock = null
        }

        try {
            multicastLock?.let {
                if (it.isHeld) it.release()
            }
        } catch (_: Exception) {
        } finally {
            multicastLock = null
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Ingot Server Hosting",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps Minecraft server and reverse proxy active in background"
                setShowBadge(false)
            }
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(title: String, detail: String): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val contentPendingIntent = launchIntent?.let {
            PendingIntent.getActivity(
                this,
                0,
                it,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
        }

        val stopIntent = Intent(this, ServerHostService::class.java).apply {
            action = ACTION_STOP
            putExtra(EXTRA_STOP_REASON, STOP_REASON_NOTIFICATION)
        }
        val stopPendingIntent = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(detail)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPendingIntent)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)

        if (contentPendingIntent != null) {
            builder.setContentIntent(contentPendingIntent)
        }

        return builder.build()
    }

    override fun onDestroy() {
        running = false
        releaseLocks()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
