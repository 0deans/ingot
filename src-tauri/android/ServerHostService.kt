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
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

internal data class HostNotice(val title: String, val detail: String)

internal enum class RemoteListener { OFF, LISTENING, UNAVAILABLE }

internal data class HostDemand(
    val remote: RemoteListener = RemoteListener.OFF,
    val local: HostNotice? = null,
) {
    val remoteEnabled: Boolean get() = remote != RemoteListener.OFF
    val required: Boolean get() = remoteEnabled || local != null

    fun notice(): HostNotice {
        val status = when (remote) {
            RemoteListener.OFF -> return local ?: HostNotice("Ingot server host", "Stopping")
            RemoteListener.LISTENING -> "Listening for remote connections"
            RemoteListener.UNAVAILABLE -> "Remote listener unavailable"
        }
        if (local == null) return HostNotice("Ingot remote host", status)
        return local.copy(detail = "${local.detail} · $status")
    }
}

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
        const val EXTRA_STOP_REASON = "stop_reason"
        const val STOP_REASON_NOTIFICATION = "notification"
        const val STOP_REASON_SYSTEM_RESTART = "system_restart"
        const val STOP_REASON_START_FAILED = "start_failed"

        @Volatile
        private var running: Boolean = false
        private val listenerLock = Any()
        private var stopListener: ServiceStopListener? = null

        @Volatile
        private var demand = HostDemand()

        fun isRunning(): Boolean = running

        @JvmStatic
        @Synchronized
        fun setRemoteHosting(context: Context, enabled: Boolean) {
            val status = if (enabled) RemoteListener.LISTENING else RemoteListener.OFF
            reconcile(context, demand.copy(remote = status))
        }

        @JvmStatic
        @Synchronized
        fun setRemoteHealth(context: Context, listening: Boolean) {
            if (!demand.remoteEnabled) return
            val status = if (listening) RemoteListener.LISTENING else RemoteListener.UNAVAILABLE
            reconcile(context, demand.copy(remote = status))
        }

        @Synchronized
        fun start(context: Context, title: String, detail: String) {
            reconcile(context, demand.copy(local = HostNotice(title, detail)))
        }

        @Synchronized
        fun stop(context: Context) {
            reconcile(context, demand.copy(local = null))
        }

        private fun reconcile(context: Context, next: HostDemand) {
            if (next == demand && running == next.required) return
            val previous = demand
            demand = next
            try {
                if (next.required) {
                    requestStart(context)
                } else {
                    context.stopService(Intent(context, ServerHostService::class.java))
                }
            } catch (error: RuntimeException) {
                demand = previous
                throw error
            }
        }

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

        private fun requestStart(context: Context) {
            val intent = Intent(context, ServerHostService::class.java).apply {
                action = if (running) ACTION_UPDATE_STATUS else ACTION_START
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val current = demand
        if (intent == null && !current.required) {
            // Sticky restart after process death: in-process servers/tunnels are gone until UI reconciles.
            startForegroundCompat(buildNotification("Ingot server host", "Reconciling host state"))
            running = false
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
            notifyStopped(STOP_REASON_SYSTEM_RESTART)
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_STOP && !current.remoteEnabled) {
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

        val notice = current.notice()
        val notification = buildNotification(notice.title, notice.detail, current.remoteEnabled)
        startForegroundCompat(notification)
        if (!current.required) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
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

        // Wi-Fi is optional on devices hosting over Ethernet or cellular.
        val wifiManager = applicationContext.getSystemService(WifiManager::class.java) ?: return
        // Android 14 maps HIGH_PERF to LOW_LATENCY, which requires a lit screen.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE && wifiLock?.isHeld != true) {
            @Suppress("DEPRECATION")
            wifiLock = wifiManager.createWifiLock(
                WifiManager.WIFI_MODE_FULL_HIGH_PERF,
                "Ingot::ServerWifiLock"
            ).apply {
                setReferenceCounted(false)
                acquire()
            }
        }

        if (multicastLock?.isHeld != true) {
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

    private fun buildNotification(title: String, detail: String, remote: Boolean = false): Notification {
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
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)

        if (!remote) {
            builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPendingIntent)
        } else if (!getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)) {
            val settings = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            val review = PendingIntent.getActivity(this, 2, settings, PendingIntent.FLAG_IMMUTABLE)
            builder.addAction(android.R.drawable.ic_menu_preferences, "Battery settings", review)
        }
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
