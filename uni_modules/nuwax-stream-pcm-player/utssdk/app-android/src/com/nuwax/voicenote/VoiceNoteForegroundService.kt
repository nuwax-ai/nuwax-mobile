package com.nuwax.voicenote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import java.io.File
import java.util.ArrayDeque

/**
 * 伙伴页录音退后台继续采集。
 * Android 9 起后台麦克风必须挂 microphone 类型的前台服务，否则系统会停掉录音。
 * 通知上带已录时长、暂停/继续和结束。按钮先入队，由录音引擎在下一拍执行。
 * 写在 Kotlin 里：UTS 的 `extends Service` 会生成不带构造调用的父类声明，Release 编译直接失败。
 */
class VoiceNoteNotifyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action == ACTION_PAUSE) {
            VoiceNoteNotifyQueue.push("pause")
        } else if (action == ACTION_RESUME) {
            VoiceNoteNotifyQueue.push("resume")
        } else if (action == ACTION_FINISH) {
            VoiceNoteNotifyQueue.push("finish")
        }
    }
}

object VoiceNoteNotifyQueue {
    private val pending = ArrayDeque<String>()

    @JvmStatic
    fun push(action: String) {
        synchronized(pending) {
            pending.add(action)
        }
    }

    @JvmStatic
    fun poll(): String {
        synchronized(pending) {
            if (pending.isEmpty()) {
                return ""
            }
            return pending.removeFirst()
        }
    }
}

class VoiceNoteForegroundService : Service() {
    private var shownMode = ""
    private var shownElapsed = -1L

    override fun onBind(intent: Intent?): IBinder? {
        return null
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val mode = intent?.getStringExtra(EXTRA_MODE) ?: "recording"
        val elapsed = intent?.getStringExtra(EXTRA_ELAPSED)?.toLongOrNull() ?: 0L
        if (mode == "stop") {
            stopNote()
            return START_NOT_STICKY
        }
        val second = elapsed / 1000
        val shownSecond = if (shownElapsed >= 0) shownElapsed / 1000 else -1
        if (mode == shownMode && second == shownSecond) {
            return START_NOT_STICKY
        }
        val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, "录音", NotificationManager.IMPORTANCE_LOW)
            channel.description = "伙伴页录音在后台继续"
            channel.setSound(null, null)
            manager.createNotificationChannel(channel)
        }
        val recording = mode != "paused"
        val notification = buildNotification(recording, elapsed)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                NOTIFY_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
            )
        } else {
            startForeground(NOTIFY_ID, notification)
        }
        shownMode = mode
        shownElapsed = elapsed
        return START_NOT_STICKY
    }

    private fun buildNotification(recording: Boolean, elapsedMs: Long): Notification {
        var iconId = 17301659
        val info = applicationInfo
        if (info.icon > 0) {
            iconId = info.icon
        }
        val title = if (recording) "正在录音" else "录音已暂停"
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val content = if (launch != null) {
            PendingIntent.getActivity(this, 0, launch, pendingFlags())
        } else {
            null
        }
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        builder
            .setContentTitle(title)
            .setContentText(formatElapsed(elapsedMs))
            .setSmallIcon(iconId)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
        if (content != null) {
            builder.setContentIntent(content)
        }
        if (recording) {
            builder.addAction(action("暂停", ACTION_PAUSE, 1))
        } else {
            builder.addAction(action("继续", ACTION_RESUME, 2))
        }
        builder.addAction(action("结束", ACTION_FINISH, 3))
        return builder.build()
    }

    private fun action(label: String, name: String, request: Int): Notification.Action {
        val intent = Intent(this, VoiceNoteNotifyReceiver::class.java)
        intent.action = name
        val pending = PendingIntent.getBroadcast(this, request, intent, pendingFlags())
        @Suppress("DEPRECATION")
        return Notification.Action.Builder(0, label, pending).build()
    }

    private fun pendingFlags(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
    }

    private fun stopNote() {
        shownMode = ""
        shownElapsed = -1L
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    override fun onDestroy() {
        VoiceNoteM4aBridge.stopActive()
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        VoiceNoteM4aBridge.stopActive()
        VoiceNoteExitMark.mark(this)
        stopNote()
        super.onTaskRemoved(rootIntent)
    }

    companion object {
        private const val CHANNEL = "nuwax_voice_note"
        private const val NOTIFY_ID = 24011
        const val EXTRA_MODE = "nuwax_mode"
        const val EXTRA_ELAPSED = "nuwax_elapsed"

        private fun formatElapsed(elapsedMs: Long): String {
            val total = if (elapsedMs > 0) elapsedMs / 1000 else 0
            val hour = total / 3600
            val minute = (total % 3600) / 60
            val second = total % 60
            return pad(hour) + ":" + pad(minute) + ":" + pad(second)
        }

        private fun pad(value: Long): String {
            return if (value < 10) "0$value" else "$value"
        }
    }
}

private const val ACTION_PAUSE = "com.nuwax.voicenote.PAUSE"
private const val ACTION_RESUME = "com.nuwax.voicenote.RESUME"
private const val ACTION_FINISH = "com.nuwax.voicenote.FINISH"

/** 用户从最近任务划掉应用。进程不一定马上退出，回前台时凭这个标记结束本次录音。 */
object VoiceNoteExitMark {
    private const val NAME = "voice-note-task-removed"

    @JvmStatic
    fun mark(context: android.content.Context) {
        try {
            File(context.filesDir, NAME).writeText("1")
        } catch (_e: Exception) {
        }
    }

    @JvmStatic
    fun consume(context: android.content.Context): Boolean {
        val file = File(context.filesDir, NAME)
        if (!file.exists()) {
            return false
        }
        return file.delete()
    }
}
