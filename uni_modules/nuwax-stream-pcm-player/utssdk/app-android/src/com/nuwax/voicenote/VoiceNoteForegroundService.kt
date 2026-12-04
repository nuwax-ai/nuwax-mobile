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
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.IBinder
import android.util.Log
import android.widget.RemoteViews
import java.io.File
import java.util.ArrayDeque

/**
 * 伙伴页录音退后台继续采集。
 * Android 9 起后台麦克风必须挂 microphone 类型的前台服务，否则系统会停掉录音。
 * 通知交互参考飞书类控制条：头像 + 标题/计时 + 圆形暂停/继续 + 「结束」。
 * 按钮先入队，由录音引擎在下一拍执行。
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
    private var appIconBitmap: Bitmap? = null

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
        val title = if (recording) "正在录音..." else "录音已暂停"
        val elapsed = formatElapsed(elapsedMs)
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
            .setContentText(elapsed)
            .setSmallIcon(iconId)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
        if (content != null) {
            builder.setContentIntent(content)
        }
        val avatar = appAvatarBitmap()
        if (avatar != null) {
            builder.setLargeIcon(avatar)
        }

        // 优先自定义布局（头像 + 大计时 + 圆形暂停 + 「结束」）。资源未打进包时走文字 Action 兜底。
        // 不用 DecoratedCustomViewStyle：三星 One UI 上偶发仍露出系统 Media 双图标，盖住自定义按钮。
        val custom = buildCustomViews(recording, elapsedMs)
        if (custom != null) {
            Log.i(TAG, "voice-note notify using custom layout")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setCustomContentView(custom)
                builder.setCustomBigContentView(custom)
            } else {
                @Suppress("DEPRECATION")
                builder.setContent(custom)
            }
        } else {
            Log.w(TAG, "voice-note notify custom layout missing, fallback text actions")
            applyMediaActions(builder, recording)
        }
        return builder.build()
    }

    /**
     * 自定义 layout 未打进包时的兜底。
     * 不用 MediaStyle：三星 One UI 下 MediaStyle 紧凑态常只剩暂停/关闭两个图标，
     * 与飞书类「圆形控制 + 结束」不一致；普通 Action 会带「暂停/继续」「结束」文案。
     */
    private fun applyMediaActions(builder: Notification.Builder, recording: Boolean) {
        val primaryIcon = if (recording) {
            android.R.drawable.ic_media_pause
        } else {
            android.R.drawable.ic_media_play
        }
        val primaryLabel = if (recording) "暂停" else "继续"
        val primaryAction = if (recording) ACTION_PAUSE else ACTION_RESUME
        val primaryRequest = if (recording) 1 else 2
        @Suppress("DEPRECATION")
        builder.addAction(
            Notification.Action.Builder(
                primaryIcon,
                primaryLabel,
                broadcastPending(primaryAction, primaryRequest),
            ).build(),
        )
        @Suppress("DEPRECATION")
        builder.addAction(
            Notification.Action.Builder(
                0,
                "结束",
                broadcastPending(ACTION_FINISH, 3),
            ).build(),
        )
    }

    private fun buildCustomViews(recording: Boolean, elapsedMs: Long): RemoteViews? {
        val layoutId = resId("layout", "nuwax_voice_note_notify")
        val titleId = resId("id", "nuwax_voice_note_title")
        val elapsedId = resId("id", "nuwax_voice_note_elapsed")
        val primaryId = resId("id", "nuwax_voice_note_primary")
        val finishId = resId("id", "nuwax_voice_note_finish")
        val avatarId = resId("id", "nuwax_voice_note_avatar")
        val pauseIcon = resId("drawable", "nuwax_voice_note_pause")
        val resumeIcon = resId("drawable", "nuwax_voice_note_resume")
        if (layoutId == 0 || titleId == 0 || elapsedId == 0 || primaryId == 0 || finishId == 0) {
            Log.w(
                TAG,
                "voice-note layout ids missing layout=$layoutId title=$titleId elapsed=$elapsedId primary=$primaryId finish=$finishId pkg=$packageName",
            )
            return null
        }
        val views = RemoteViews(packageName, layoutId)
        views.setTextViewText(titleId, if (recording) "正在录音..." else "录音已暂停")
        views.setTextViewText(elapsedId, formatElapsed(elapsedMs))
        // 标题保持灰；计时与标题同字号，黑色常规字重（部分 ROM 会忽略 layout 属性）
        views.setTextColor(titleId, 0xFF646A73.toInt())
        views.setTextColor(elapsedId, 0xFF1F2329.toInt())
        views.setTextViewTextSize(elapsedId, android.util.TypedValue.COMPLEX_UNIT_SP, 13f)
        if (avatarId != 0) {
            val bitmap = appAvatarBitmap()
            if (bitmap != null) {
                views.setImageViewBitmap(avatarId, bitmap)
            } else if (applicationInfo.icon > 0) {
                views.setImageViewResource(avatarId, applicationInfo.icon)
            }
        }
        if (recording) {
            if (pauseIcon != 0) {
                views.setImageViewResource(primaryId, pauseIcon)
            }
            views.setOnClickPendingIntent(primaryId, broadcastPending(ACTION_PAUSE, 1))
        } else {
            if (resumeIcon != 0) {
                views.setImageViewResource(primaryId, resumeIcon)
            }
            views.setOnClickPendingIntent(primaryId, broadcastPending(ACTION_RESUME, 2))
        }
        views.setOnClickPendingIntent(finishId, broadcastPending(ACTION_FINISH, 3))
        return views
    }

    private fun appAvatarBitmap(): Bitmap? {
        val cached = appIconBitmap
        if (cached != null && !cached.isRecycled) {
            return cached
        }
        return try {
            val drawable = packageManager.getApplicationIcon(applicationInfo)
            val bitmap = drawableToBitmap(drawable, 120)
            appIconBitmap = bitmap
            bitmap
        } catch (_e: Exception) {
            null
        }
    }

    private fun drawableToBitmap(drawable: Drawable, size: Int): Bitmap {
        if (drawable is BitmapDrawable && drawable.bitmap != null) {
            return Bitmap.createScaledBitmap(drawable.bitmap, size, size, true)
        }
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        drawable.setBounds(0, 0, size, size)
        drawable.draw(canvas)
        return bitmap
    }

    private fun resId(type: String, name: String): Int {
        return resources.getIdentifier(name, type, packageName)
    }

    private fun broadcastPending(name: String, request: Int): PendingIntent {
        val intent = Intent(this, VoiceNoteNotifyReceiver::class.java)
        intent.action = name
        return PendingIntent.getBroadcast(this, request, intent, pendingFlags())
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
        private const val TAG = "VoiceNoteNotify"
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
