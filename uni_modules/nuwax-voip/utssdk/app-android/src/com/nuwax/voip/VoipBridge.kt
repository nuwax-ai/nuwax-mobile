package com.nuwax.voip

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.telecom.DisconnectCause
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.telecom.*
import com.caverock.androidsvg.SVG
import com.caverock.androidsvg.SVGParseException
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.AudioOptions
import io.livekit.android.audio.NoAudioHandler
import io.livekit.android.events.collect
import io.livekit.android.events.RoomEvent
import io.livekit.android.room.Room
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.DataPublishReliability
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoTrack
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.renderer.TextureViewRenderer
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.math.roundToInt
import android.util.Base64
import android.util.Log

private class VoipHttpFailure(val status: Int) : Exception("CALL_SERVICE_UNAVAILABLE")

/** Singleton survives the UTS page. Cold-start push integrations call incoming() directly. */
object VoipBridge {
    @JvmStatic fun isTestPackage(ctx: Context): Boolean {
        if ((ctx.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) return false
        return runCatching { ctx.packageManager.getApplicationInfo(ctx.packageName, PackageManager.GET_META_DATA).metaData?.getBoolean("nuwax.voip.deviceTest", false) == true }.getOrDefault(false)
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val queue = ConcurrentLinkedQueue<JSONObject>()
    // 诊断缓冲独立于业务事件队列；仅在用户开启本地诊断后使用，开启状态随本地设置持久化，
    // 让推送冷启动、JS 尚未运行时的原生阶段也能先留在内存缓冲中，等 JS 取出后落盘。
    private val diagnosticQueue = ConcurrentLinkedQueue<JSONObject>()
    @Volatile private var diagnosticEnabled = false
    private val diagnosticDropped = java.util.concurrent.atomic.AtomicInteger(0)
    @Volatile private var requestedDiagnostics: Boolean? = null
    @JvmStatic fun setDiagnosticEnabled(enabled: Boolean) {
        scope.launch {
            requestedDiagnostics = enabled
            diagnosticEnabled = enabled
            if (!enabled) { diagnosticQueue.clear(); diagnosticDropped.set(0) }
        }
    }

    // 推送冷启动时 JS 尚未同步开关。只在后台读诊断模块的授权文件，通话不等待读取。
    private fun restoreDiagnostics() {
        requestedDiagnostics?.let { diagnosticEnabled = it; return }
        val app = context ?: return
        val owner = generation
        scope.launch {
            val enabled = withContext(Dispatchers.IO) {
                runCatching { java.io.File(app.noBackupFilesDir, "diagnostic-logs-enabled").isFile }.getOrDefault(false)
            }
            if (owner == generation && requestedDiagnostics == null) diagnosticEnabled = enabled
        }
    }

    private fun diagnosticCategory(type: String): String = when (type) {
        "snapshot", "localEnded", "meetingInvite", "meetingInviteSignal", "busyIncoming", "error", "connected", "openPage" -> type
        else -> "other"
    }
    private fun diagnostic(stage: String, result: String, action: String = "none", category: String = "other",
                           value: Long = 0L, comparison: JSONObject? = null) {
        if (!diagnosticEnabled) return
        diagnosticQueue.add(JSONObject().put("type", "nativeDiagnostic").put("scope", config.optString("scope"))
            .put("stage", stage).put("result", result).put("action", action).put("category", category).put("background", hidden)
            .put("observedAt", System.currentTimeMillis()).put("value", value).put("comparison", comparison)
            .apply { if (stage == "microphone") put("mediaAttempt", microphoneCallSerial) })
        while (diagnosticQueue.size > 128) { if (diagnosticQueue.poll() != null) diagnosticDropped.incrementAndGet() }
    }

    private fun diagnoseSignalMatch(result: String, action: String, payload: JSONObject, call: JSONObject?) {
        if (!diagnosticEnabled) return
        fun compare(key: String): String {
            val received = payload.optString(key)
            val local = call?.optString(key).orEmpty()
            return when {
                received.isEmpty() && local.isEmpty() -> "missing_both"
                received.isEmpty() -> "missing_signal"
                local.isEmpty() -> "missing_local"
                received == local -> "same"
                else -> "different"
            }
        }
        fun ids(source: JSONObject): JSONObject = JSONObject()
            .put("convId", source.optString("convId"))
            .put("callId", source.optString("callId"))
            .put("msgId", source.optString("msgId"))

        val comparison = JSONObject().put("state", call?.optString("state") ?: "none")
            .put("convId", compare("convId")).put("callId", compare("callId")).put("msgId", compare("msgId"))
            .put("signal", ids(payload)).put("local", call?.let { ids(it) })
        diagnostic("signal", result, action, comparison = comparison)
    }

    /** 仅用于诊断的墙钟/uptime 对照，不参与通话状态与收尾决策。 */
    private var adoptedWallAt = 0L
    private var adoptedUptimeAt = 0L
    private var overdueDiagStage = ""
    private var overdueDiagAt = 0L
    private var pausedDiagCallId = ""
    private var notificationDiagCallId = ""

    /**
     * 观测当前响铃在墙钟上已过期却仍处于 ringing（例如 3007 未达、息屏/深睡让定时器暂停）。
     * 只写诊断，不改变收尾行为；[stage] 区分 UI 轮询、页面恢复、回前台和控制重连。
     */
    private fun noteRingingOverdue(stage: String) {
        if (!diagnosticEnabled) return
        val call = current ?: return
        if (!isRingingIncoming(call) || call.optString("scene") == "meeting") return
        val expires = call.optLong("expiresAt")
        if (expires <= 0L) return
        val now = System.currentTimeMillis()
        if (now < expires) return
        if (overdueDiagStage == stage && now - overdueDiagAt < 30_000L) return
        overdueDiagStage = stage
        overdueDiagAt = now
        diagnostic("expiry", stage, "none", "snapshot", (now - expires).coerceIn(0L, 86_400_000L))
        val callId = call.optString("callId")
        if (pausedDiagCallId != callId && adoptedWallAt > 0L) {
            pausedDiagCallId = callId
            val wallGap = (now - adoptedWallAt).coerceAtLeast(0L)
            val uptimeGap = (android.os.SystemClock.uptimeMillis() - adoptedUptimeAt).coerceAtLeast(0L)
            val paused = (wallGap - uptimeGap).coerceIn(0L, 86_400_000L)
            if (paused >= 1_000L) diagnostic("expiry", "paused", "none", "snapshot", paused)
        }
    }
    private val http = OkHttpClient.Builder().callTimeout(4, TimeUnit.SECONDS).build()
    private val streamHttp = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    private var context: Context? = null
    private var config = JSONObject()
    private var generation = 0
    private var current: JSONObject? = null
    private var imSocket: WebSocket? = null
    private var streamCall: Call? = null
    private fun business() = config.optString("protocol") == "im-voip-v1"
    private var streamJob: Job? = null
    private var mediaJob: Job? = null
    private var expiryJob: Job? = null
    private var meetingStatusJob: Job? = null
    private var remoteLeftJob: Job? = null
    private var everHadRemote = false
    private var telecomJob: Job? = null
    private var telecomReady: CompletableDeferred<CallControlScope?>? = null
    private var telecomCleanup: Job? = null
    private var control: CallControlScope? = null
    private var calls: CallsManager? = null
    private var room: Room? = null
    private var mediaId = ""
    private var peerReady = false
    private val mediaIssues = linkedMapOf<String, String>()
    private var connected = false
    private var reconnecting = false
    private var readySent = false
    private var microphone = true
    private var microphoneRequested = true
    private var microphonePaused = false
    private var systemMicrophoneMuted = false
    private var microphoneCallSerial = 0
    private var microphoneTrackReady = false
    private var microphoneJob: Job? = null
    private val microphoneLock = Mutex()
    private var camera = false
    private var cameraHandoffJob: Job? = null
    private var remoteVideo = false
    private var remoteVideoLossJob: Job? = null
    private var switchingCameraTrack: LocalVideoTrack? = null
    private var hidden = false
    private var nativeUiId = ""
    private var onNativeUiEnded: (() -> Unit)? = null
    private var appCallUiId = ""
    /** 通话中收到的会议/消息轻提示；只投影到通话 UI，不改变当前媒体会话。 */
    private var mediaHint: JSONObject? = null
    private var incomingUiWait: Job? = null
    private var incomingAvatarJob: Job? = null
    private var incomingAvatar: Bitmap? = null
    /** 主叫系统横幅（CallStyle）显示的被叫头像；拿不到时留空，别退回首字圆。 */
    private var outgoingAvatarJob: Job? = null
    private var outgoingAvatar: Bitmap? = null
    private val currentEndpointType = MutableStateFlow<Int?>(null)
    private val availableCallEndpoints = MutableStateFlow<List<CallEndpointCompat>>(emptyList())
    private var speaker = false
    private var onEarpiece = false
    private var audioRouteChosen = false
    private var defaultAudioRoutePending = false
    private var outgoingRingback: MediaPlayer? = null
    private var outgoingRingbackId = ""
    private var outgoingRingbackTimeout: Job? = null
    private var proximityLock: PowerManager.WakeLock? = null
    private val terminal = LinkedHashSet<String>()
    private val incomingNotifications = VoipIncomingNotificationGate()
    private val views = mutableMapOf<FrameLayout, String>()
    private val renderers = mutableMapOf<FrameLayout, TextureViewRenderer>()
    private val bindings = mutableMapOf<FrameLayout, VideoTrack>()
    private var activity = WeakReference<Activity>(null)
    private var resumedAppActivity = WeakReference<Activity>(null)
    private var observingAppActivities = false
    private val appActivityLifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityResumed(host: Activity) {
            if (!isAppActivity(host)) return
            resumedAppActivity = WeakReference(host)
            if (hidden && cameraHandoffJob == null) scope.launch { updateCameraVisibility() }
        }
        override fun onActivityPaused(host: Activity) {
            if (resumedAppActivity.get() === host) resumedAppActivity.clear()
        }
        override fun onActivityCreated(host: Activity, state: Bundle?) {}
        override fun onActivityStarted(host: Activity) {}
        override fun onActivityStopped(host: Activity) {
            if (isAppActivity(host) && hidden && resumedAppActivity.get() == null && cameraHandoffJob == null) {
                scope.launch { updateCameraVisibility() }
            }
        }
        override fun onActivitySaveInstanceState(host: Activity, state: Bundle) {}
        override fun onActivityDestroyed(host: Activity) {}
    }
    private const val PREFIX = "/api/instant-message/calls"
    /**
     * 通知/通话样式里 person 头像的目标像素。64px 只有 ~21dp，远低于 CallStyle 建议的 100dp，
     * Samsung 等 ROM 会直接忽略 person icon 改画应用图标；按 xxhdpi 3x 取 256px。
     */
    private const val NOTIFICATION_AVATAR_PX = 256
    private const val CAMERA_HANDOFF_MS = 750L
    // 远端轨短暂消失（重协商/层切换）时的保持窗口：太短会在页面层触发原生视图卸载重建，
    // 表现为通话画面间歇黑屏；保持期间冻结最后一帧，超过窗口才真正收起视频层。
    private const val REMOTE_VIDEO_LOSS_MS = 1500L
    /** 会议邀请响铃期间核对房间状态的间隔：对齐应用内邀请条（ROOM_POLL_INTERVAL_MS）。 */
    private const val MEETING_STATUS_POLL_MS = 20_000L

    /** Only lifecycle stages: never log invitations, identities, URLs or credentials. */
    private fun trace(stage: String) {
        if (((context?.applicationInfo?.flags ?: 0) and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) Log.d("NuwaxVoip", stage)
    }

    private fun stopOutgoingRingback(id: String = "") {
        if (id.isNotEmpty() && outgoingRingbackId != id) return
        outgoingRingbackId = ""
        outgoingRingbackTimeout?.cancel(); outgoingRingbackTimeout = null
        val player = outgoingRingback; outgoingRingback = null
        if (player != null) {
            runCatching { player.stop() }
            runCatching { player.release() }
        }
    }

    private fun startOutgoingRingback(id: String) {
        val call = current ?: return
        if (id.isEmpty() || hidden || !connected || call.optString("callId") != id ||
            call.optString("state") != "ringing" || call.optString("callerId") != config.optString("userId")) return
        if (outgoingRingbackId == id && outgoingRingback != null) return
        stopOutgoingRingback()
        val ctx = context ?: return
        try {
            val player = MediaPlayer()
            outgoingRingback = player; outgoingRingbackId = id
            player.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            ctx.assets.openFd("apps/__UNI__8BF05E4/www/static/ringtones/ringtone.m4a").use {
                player.setDataSource(it.fileDescriptor, it.startOffset, it.length)
            }
            player.isLooping = true
            player.setOnPreparedListener {
                if (outgoingRingback === it && outgoingRingbackId == id && current?.optString("callId") == id &&
                    current?.optString("state") == "ringing" && !hidden) it.start()
                else if (outgoingRingback === it) stopOutgoingRingback(id)
                else runCatching { it.release() }
            }
            player.setOnErrorListener { _, _, _ ->
                Log.w("NuwaxVoip", "outgoing waiting sound failed")
                if (outgoingRingback === player) stopOutgoingRingback(id)
                true
            }
            outgoingRingbackTimeout = scope.launch { delay(95_000); stopOutgoingRingback(id) }
            player.prepareAsync()
        } catch (error: Exception) {
            Log.w("NuwaxVoip", "outgoing waiting sound unavailable: ${error.javaClass.simpleName}")
            stopOutgoingRingback(id)
        }
    }

    @JvmStatic fun setActivity(value: Activity) {
        activity = WeakReference(value)
        scope.launch {
            observeAppActivities(value.application)
            if (value.hasWindowFocus() && isAppActivity(value)) resumedAppActivity = WeakReference(value)
        }
    }

    private fun observeAppActivities(application: Application) {
        if (observingAppActivities) return
        application.registerActivityLifecycleCallbacks(appActivityLifecycle)
        observingAppActivities = true
    }

    private fun isAppActivity(host: Activity): Boolean {
        // uni-app x uses different Activity classes for the main app and for native pages.
        var type: Class<*>? = host.javaClass
        while (type != null) {
            if (type.name == "io.dcloud.uniapp.UniAppActivity" ||
                type.name == "io.dcloud.uniapp.appframe.activity.UniPageActivity") return true
            type = type.superclass
        }
        return false
    }

    private fun cameraVisible() = !hidden || resumedAppActivity.get() != null || nativeUiId == current?.optString("callId")

    // MIUI/HyperOS AppOps codes for the app's own call presentation settings.
    private const val XIAOMI_OP_BACKGROUND_POPUP = 10021
    private const val XIAOMI_OP_SHOW_ON_LOCK_SCREEN = 10020
    private val xiaomiCheckOp by lazy {
        // The numeric overload may be hidden on some ROMs. Leave the state unknown in that case.
        runCatching {
            AppOpsManager::class.java.getMethod("checkOpNoThrow", Integer.TYPE, Integer.TYPE, String::class.java)
        }.getOrNull()
    }

    private fun xiaomiCallPermission(ctx: Context, op: Int): Boolean? {
        val check = xiaomiCheckOp ?: return null
        return runCatching {
            val manager = ctx.getSystemService(AppOpsManager::class.java)
            when (check.invoke(manager, op, ctx.applicationInfo.uid, ctx.packageName) as? Int) {
                AppOpsManager.MODE_ALLOWED -> true
                AppOpsManager.MODE_IGNORED, AppOpsManager.MODE_ERRORED -> false
                else -> null
            }
        }.getOrNull()
    }

    private fun vendorAllowsCallUi(ctx: Context, locked: Boolean): Boolean =
        !Build.MANUFACTURER.equals("xiaomi", ignoreCase = true) ||
            (xiaomiCallPermission(ctx, XIAOMI_OP_BACKGROUND_POPUP) != false &&
                (!locked || xiaomiCallPermission(ctx, XIAOMI_OP_SHOW_ON_LOCK_SCREEN) != false))

    @JvmStatic fun presentationStatus(ctx: Context): String {
        val manager = ctx.getSystemService(NotificationManager::class.java)
        val channel = VoipNotificationChannels.incoming(manager)
        val presented = manager.getNotificationChannel(VoipNotificationChannels.PRESENTED_INCOMING)
        val audio = ctx.getSystemService(AudioManager::class.java)
        val interruptionFilter = manager.currentInterruptionFilter
        val status = JSONObject().put("supported", true)
            .put("bundleId", ctx.packageName)
            .put("developmentListener", VoipDevControlService.running)
            .put("uniPushConfigured", ctx.packageManager.getApplicationInfo(ctx.packageName, PackageManager.GET_META_DATA).metaData?.getBoolean("nuwax.voip.uniPush", false) == true)
            .put("notificationsAllowed", NotificationManagerCompat.from(ctx).areNotificationsEnabled())
            .put("overlayAllowed", Settings.canDrawOverlays(ctx))
            .put("fullScreenAllowed", Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent())
            .put("fullScreenPermissionChecked", Build.VERSION.SDK_INT >= 34)
            .put("sdk", Build.VERSION.SDK_INT).put("manufacturer", Build.MANUFACTURER)
            .put("channelEnabled", channel == null || channel.importance >= NotificationManager.IMPORTANCE_HIGH)
            .put("channelId", channel?.id ?: VoipNotificationChannels.INCOMING)
            .put("channelImportance", channel?.importance ?: -1)
            .put("channelSoundEnabled", channel?.sound?.let { it != Uri.EMPTY } == true)
            .put("presentedChannelExists", presented != null && channel != null && channel.importance > NotificationManager.IMPORTANCE_DEFAULT)
            .put("presentedChannelAudible", presented != null && presented.importance >= NotificationManager.IMPORTANCE_DEFAULT &&
                presented.sound?.let { it != Uri.EMPTY } == true)
            .put("ringerMode", audio.ringerMode).put("ringVolume", audio.getStreamVolume(AudioManager.STREAM_RING))
            .put("interruptionFilter", interruptionFilter)
            .put("doNotDisturbActive", interruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL &&
                interruptionFilter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN)
            .put("ringerAudible", audio.ringerMode == AudioManager.RINGER_MODE_NORMAL && audio.getStreamVolume(AudioManager.STREAM_RING) > 0)
            .put("keyguardLocked", ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked)
        if (Build.MANUFACTURER.equals("xiaomi", ignoreCase = true)) {
            status.put("vendorPopup", xiaomiCallPermission(ctx, XIAOMI_OP_BACKGROUND_POPUP))
            status.put("vendorLockScreen", xiaomiCallPermission(ctx, XIAOMI_OP_SHOW_ON_LOCK_SCREEN))
        }
        return status.toString()
    }
    @JvmStatic fun openPresentationSettings(ctx: Context) {
        openAlertSettings(ctx, if (Build.VERSION.SDK_INT >= 34) "fullScreen" else "notifications")
    }
    @JvmStatic fun openAlertSettings(ctx: Context, setting: String): Boolean {
        val packageUri = Uri.fromParts("package", ctx.packageName, null)
        val notifications = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
        val intent = when (setting) {
            "notifications" -> notifications
            "channel", "presentedChannel" -> {
                val manager = ctx.getSystemService(NotificationManager::class.java)
                val channel = if (setting == "channel") {
                    runCatching { ensureNotificationChannels(ctx) }
                    VoipNotificationChannels.incoming(manager)
                } else manager.getNotificationChannel(VoipNotificationChannels.PRESENTED_INCOMING)
                if (channel != null) Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                    .putExtra(Settings.EXTRA_CHANNEL_ID, channel.id)
                else notifications
            }
            "overlay" -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, packageUri)
            "fullScreen" -> Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, packageUri)
            "ringer" -> return startSettings(ctx, Intent(Settings.ACTION_SOUND_SETTINGS))
            "vivoPermissions" -> Intent("com.iqoo.secure.PERMISSION_MANAGER").setPackage("com.vivo.permissionmanager")
            "vendorPopup", "vendorLockScreen" -> {
                if (Build.MANUFACTURER.equals("xiaomi", ignoreCase = true)) {
                    val miuiPermissions = Intent("miui.intent.action.APP_PERM_EDITOR")
                        .setPackage("com.miui.securitycenter")
                        .putExtra("extra_pkgname", ctx.packageName)
                    if (startSettings(ctx, miuiPermissions)) return true
                }
                return startSettings(ctx, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri))
            }
            "background" -> return startSettings(ctx, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri))
            else -> return false
        }
        if (startSettings(ctx, intent)) return true
        if ((setting == "channel" || setting == "presentedChannel") && intent !== notifications && startSettings(ctx, notifications)) return true
        return startSettings(ctx, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri))
    }
    @JvmStatic fun openAppSettings(ctx: Context) {
        startSettings(ctx, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)))
    }
    private fun startSettings(ctx: Context, intent: Intent): Boolean {
        return runCatching { ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
    }
    internal fun label(key: String): String {
        val fallback = when (key) {
            "meetingInvitation" -> "会议邀请"
            "meetingNumber" -> "会议号"
            "meetingInvitedBy" -> "{name} 邀请你加入会议"
            "meetingJoin" -> "入会"
            "meetingIgnore" -> "忽略"
            "reject" -> "拒接"
            "answerAudio" -> "语音接听"
            "answerVideo" -> "视频接听"
            "meetingJoining" -> "正在加入会议…"
            "meetingMinimize" -> "收起"
            "busyInCall" -> "你正在通话中"
            "finishCurrentMediaFirst" -> "请先结束当前通话或会议，再加入新会议"
            "speaker" -> "扬声器"
            "earpiece" -> "听筒"
            "speakerOn" -> "扬声器已打开"
            "speakerOff" -> "扬声器已关闭"
            "switchedToEarpiece" -> "声音已切换为“听筒”"
            "bluetooth" -> "蓝牙"
            "headset" -> "耳机"
            else -> key
        }
        return config.optJSONObject("labels")?.optString(key, fallback) ?: fallback
    }
    /** 头像专用 HTTP：冷启动（划掉进程后被推送拉起）首请求常超过通用 4s，单独放宽。 */
    private val avatarHttp = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS).readTimeout(8, TimeUnit.SECONDS).callTimeout(12, TimeUnit.SECONDS).build()

    /**
     * 头像相关诊断：**release 也输出**，只含阶段与 HTTP 状态，不含 URL / 姓名 / ID。
     * 用于定位「振铃页只有首字圆」到底卡在哪一步；排查完可整体删除。
     */
    internal fun avatarDiag(stage: String) { Log.i("NuwaxVoip", "avatar: " + stage) }

    internal fun avatarRefKind(raw: String): String = when {
        raw.contains("/api/user/avatar/") -> "user-avatar"
        raw.contains("/api/f/") -> "f"
        raw.startsWith("https://") -> "https"
        raw.startsWith("http://") -> "http"
        raw.startsWith("/") -> "relative"
        else -> "other"
    }

    internal suspend fun loadPeerAvatar(raw: String, sizePx: Int, outcome: ((String) -> Unit)? = null): Bitmap? {
        val base = config.optString("apiBaseUrl").toHttpUrlOrNull()
        if (base == null) { outcome?.invoke("no-base"); return null }
        val url = base.resolve(raw)
        if (url == null) { outcome?.invoke("bad-url"); return null }
        val sameOrigin = url.scheme == base.scheme && url.host == base.host && url.port == base.port
        if (url.scheme != "https" && !(sameOrigin && config.optBoolean("development"))) { outcome?.invoke("scheme"); return null }
        if (url.username.isNotEmpty() || url.password.isNotEmpty()) { outcome?.invoke("userinfo"); return null }
        val request = Request.Builder().url(url)
        // /api/f/ 与动态头像端点 /api/user/avatar/ 都可能要登录头；仅同源才带，避免把 token 发给第三方地址。
        if (sameOrigin && (url.encodedPath.startsWith("/api/f/", ignoreCase = true) ||
                url.encodedPath.startsWith("/api/user/avatar/", ignoreCase = true))) {
            request.header("Authorization", "Bearer " + config.optString("accessToken"))
        }
        return withContext(Dispatchers.IO) {
            try {
                avatarHttp.newCall(request.build()).execute().use { response ->
                    if (!response.isSuccessful) { outcome?.invoke("http-" + response.code); return@use null }
                    val source = response.body?.source()
                    if (source == null) { outcome?.invoke("no-body"); return@use null }
                    if (source.request(4 * 1024 * 1024L + 1)) { outcome?.invoke("too-large"); return@use null }
                    val bytes = source.readByteArray()
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                        val svg = decodeSvgAvatar(bytes, sizePx)
                        outcome?.invoke(if (svg == null) "decode" else "ok")
                        return@use svg
                    }
                    val largestSide = maxOf(bounds.outWidth, bounds.outHeight)
                    val options = BitmapFactory.Options()
                    options.inSampleSize = 1
                    while (largestSide / options.inSampleSize > sizePx * 2) options.inSampleSize *= 2
                    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                    outcome?.invoke(if (bitmap == null) "decode" else "ok")
                    bitmap
                }
            } catch (_: java.io.IOException) { outcome?.invoke("io"); null }
        }
    }

    private fun prepareIncomingAvatar(call: JSONObject) {
        clearIncomingAvatar()
        val run = generation
        val id = call.optString("callId")
        val caller = call.optString("callerId")
        val displayName = call.optString("callerDisplayName").trim()
        val conv = call.optString("convId")
        // callerId 可能缺失（后端事件版信封只给 senderName）：此时仍按会话坐标/昵称兜底，
        // 不能用 caller 非空把整条补齐链路直接挡掉。
        val canResolve = business() && (caller.isNotEmpty() || conv.isNotEmpty() || displayName.isNotEmpty())
        val settings = config
        incomingAvatarJob = scope.launch {
            var url = (call.opt("callerAvatar") as? String)?.trim().orEmpty()
            avatarDiag("incoming push=" + url.isNotEmpty() + " caller=" + caller.isNotEmpty() +
                " name=" + displayName.isNotEmpty() + " conv=" + conv.isNotEmpty() +
                (if (url.isNotEmpty()) " kind=" + avatarRefKind(url) else ""))
            if (url.isEmpty() && canResolve) {
                url = resolveCallerAvatar(caller, call, settings)
                applyIncomingAvatar(url, id, run)
            }
            trace(if (url.isEmpty()) "incoming avatar missing" else "incoming avatar resolved")
            if (url.isEmpty()) return@launch
            var bitmap = loadPeerAvatar(url, NOTIFICATION_AVATAR_PX) { avatarDiag("probe " + avatarRefKind(url) + " " + it) }
            // 推送里的头像地址可能已过期/跨域不可读。别让一个坏地址顶掉联系人，
            // 按与 1:1 相同的顺序重新解析一次再退回首字圆。
            if (bitmap == null && canResolve) {
                val fallback = resolveCallerAvatar(caller, call, settings, skip = url)
                if (fallback.isNotEmpty() && fallback != url) {
                    url = fallback
                    // 原地址确认不可读：允许覆盖快照里的 callerAvatar，否则原生页会一直重试坏地址。
                    applyIncomingAvatar(url, id, run, force = true)
                    bitmap = loadPeerAvatar(url, NOTIFICATION_AVATAR_PX) { avatarDiag("retry " + avatarRefKind(url) + " " + it) }
                }
            }
            if (bitmap == null) { trace("incoming avatar unavailable"); return@launch }
            if (run == generation && current?.optString("callId") == id) incomingAvatar = circularAvatar(bitmap)
        }
    }

    /**
     * 解析出的发起人头像写回当前快照；默认只在原本为空时写入，避免晚到响应盖掉更好的结果。
     * force=true 仅用于「原地址已确认不可读」的回退覆盖。
     */
    private fun applyIncomingAvatar(url: String, id: String, run: Int, force: Boolean = false): Boolean {
        if (url.isEmpty() || run != generation) return false
        val active = current ?: return false
        if (active.optString("callId") != id) return false
        if (!force && !(active.opt("callerAvatar") as? String).isNullOrBlank()) return false
        val previous = (active.opt("callerAvatar") as? String)?.trim().orEmpty()
        if (previous == url) return false
        active.put("callerAvatar", url)
        if (active.optString("scene") != "meeting") {
            active.put("version", active.optLong("version") + 1)
            emitSnapshot(active)
        }
        return true
    }

    /**
     * 发起人头像补齐（顺序对齐 1:1：「会话对端 → 联系人 → 平台联系人搜索」）。
     *
     * ★事件版会议/群通话邀请没有 convId/msgId，原生只能靠推送自带的 senderAvatar；
     *   一旦推送缺字段或地址不可读，这里用 callerId 逐级兜底，保证展示的是**发起人**
     *   本人的头像（不是群头像）。查询失败一律返回空串，调用方退回首字圆。
     */
    private suspend fun resolveCallerAvatar(caller: String, call: JSONObject, settings: JSONObject, skip: String = ""): String {
        val conv = call.optString("convId")
        val displayName = call.optString("callerDisplayName")
        if (conv.isNotEmpty()) {
            val peer = conversationCallerAvatar(conv, caller, displayName, settings)
            if (peer.isNotEmpty() && peer != skip) { avatarDiag("source=conversation"); return peer }
        }
        if (caller.isNotEmpty()) {
            val contact = contactCallerAvatar(caller, settings)
            if (contact.isNotEmpty() && contact != skip) { avatarDiag("source=contacts"); return contact }
        }
        val searched = searchCallerAvatar(caller, displayName, settings)
        if (searched.isNotEmpty() && searched != skip) { avatarDiag("source=search"); return searched }
        avatarDiag("source=none")
        return ""
    }

    /**
     * 带会话坐标时的发起人头像：单聊直接取对端头像；群会话从成员列表里找人。
     * ★callerId 缺失时（后端事件版信封）单聊仍可用（对端就是发起人），群会话退化为按昵称匹配。
     */
    private suspend fun conversationCallerAvatar(convId: String, caller: String, displayName: String, settings: JSONObject): String {
        val conv = try {
            api("/api/instant-message/conversations/" + Uri.encode(convId), absolute = true, captured = settings)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { avatarDiag("conversation-error"); return "" }
        if (conv.optInt("convType") == 1) {
            // 单聊：有 callerId 时必须是对端本人；没有时对端即邀请发起人。
            if (caller.isNotEmpty() && conv.optString("peerUserId") != caller) { avatarDiag("conversation-miss"); return "" }
            return (conv.opt("peerAvatar") as? String)?.trim().orEmpty()
        }
        // 群会话：群头像不是发起人头像，必须按成员行匹配。
        val members = try {
            api("/api/instant-message/conversations/" + Uri.encode(convId) + "/members?limit=100",
                absolute = true, captured = settings).optJSONArray("records")
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { avatarDiag("members-error"); return "" }
        if (members == null) { avatarDiag("members-none"); return "" }
        val name = displayName.trim()
        var matched = ""
        var count = 0
        for (index in 0 until members.length()) {
            val member = members.optJSONObject(index) ?: continue
            val hit = if (caller.isNotEmpty()) {
                member.optString("userId") == caller
            } else if (name.isNotEmpty()) {
                // 群成员 name=全局昵称、nickName=群名片；与推送 senderName 做精确匹配。
                val globalName = member.optString("name").trim()
                val cardName = member.optString("nickName").trim()
                (globalName.isNotEmpty() && globalName.equals(name, ignoreCase = true)) ||
                    (cardName.isNotEmpty() && cardName.equals(name, ignoreCase = true))
            } else false
            if (!hit) continue
            count += 1
            if (count == 1) matched = (member.opt("avatar") as? String)?.trim().orEmpty()
            if (count > 1) break
        }
        if (count == 1 && matched.isNotEmpty()) return matched
        avatarDiag(if (count > 1) "members-ambiguous" else "members-miss")
        return ""
    }

    private suspend fun contactCallerAvatar(caller: String, settings: JSONObject): String {
        val contacts = try {
            api("/api/instant-message/contacts", absolute = true, captured = settings).optJSONArray("items")
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { avatarDiag("contacts-error"); return "" }
        if (contacts == null) { avatarDiag("contacts-none"); return "" }
        for (index in 0 until contacts.length()) {
            val contact = contacts.optJSONObject(index) ?: continue
            if (contact.optString("userId") != caller) continue
            // subjectType 缺省按「人」处理（旧实现缺省 0 会整行跳过）；展示头像不要求已互为联系人。
            if (contact.optInt("subjectType", 1) != 1) continue
            val avatar = (contact.opt("avatar") as? String)?.trim().orEmpty()
            if (avatar.isNotEmpty()) return avatar
        }
        avatarDiag("contacts-miss")
        return ""
    }

    /**
     * 非联系人（同群成员常见）：用推送里的发起人昵称搜人。
     * ★有 callerId 时按 userId 精确命中；没有时只接受昵称/账号名与关键词完全一致且**唯一**的结果，
     *   宁可不显示，也不拿一个同名的人的头像顶上去。
     */
    private suspend fun searchCallerAvatar(caller: String, displayName: String, settings: JSONObject): String {
        val keyword = displayName.trim()
        if (keyword.isEmpty()) { avatarDiag("search-skip"); return "" }
        val data = try {
            api("/api/instant-message/search/contacts?keyword=" + Uri.encode(keyword) + "&limit=20",
                absolute = true, captured = settings)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { avatarDiag("search-error"); return "" }
        val items = data.optJSONArray("items")
        if (items == null) { avatarDiag("search-none"); return "" }
        if (caller.isNotEmpty()) {
            for (index in 0 until items.length()) {
                val item = items.optJSONObject(index) ?: continue
                if (item.optString("userId") == caller) return (item.opt("avatar") as? String)?.trim().orEmpty()
            }
            avatarDiag("search-miss")
            return ""
        }
        var matched = ""
        var count = 0
        for (index in 0 until items.length()) {
            val item = items.optJSONObject(index) ?: continue
            val nick = item.optString("nickName").trim()
            val account = item.optString("userName").trim()
            val exact = (nick.isNotEmpty() && nick.equals(keyword, ignoreCase = true)) ||
                (nick.isEmpty() && account.equals(keyword, ignoreCase = true))
            if (!exact) continue
            count += 1
            if (count == 1) matched = (item.opt("avatar") as? String)?.trim().orEmpty()
            if (count > 1) break
        }
        if (count == 1 && matched.isNotEmpty()) { avatarDiag("source=search-name"); return matched }
        avatarDiag(if (count > 1) "search-ambiguous" else "search-miss")
        return ""
    }

    private fun clearIncomingAvatar() {
        incomingAvatarJob?.cancel()
        incomingAvatarJob = null
        incomingAvatar = null
    }

    /**
     * 主叫横幅头像是被叫方的 `calleeAvatar`（受保护地址同源带 Bearer）。
     * 与来电不同，主叫没有「首字圆」兜底：拿不到就保持空，交给系统默认。
     */
    private fun prepareOutgoingAvatar(call: JSONObject) {
        clearOutgoingAvatar()
        val run = generation
        val id = call.optString("callId")
        val reference = (call.opt("calleeAvatar") as? String)?.trim().orEmpty()
        if (reference.isEmpty()) { trace("outgoing avatar missing"); return }
        outgoingAvatarJob = scope.launch {
            val bitmap = loadPeerAvatar(reference, NOTIFICATION_AVATAR_PX) { avatarDiag("outgoing probe " + avatarRefKind(reference) + " " + it) }
            if (bitmap == null) { trace("outgoing avatar unavailable"); return@launch }
            val active = current ?: return@launch
            if (run != generation || active.optString("callId") != id ||
                active.optString("callerId") != config.optString("userId")) return@launch
            outgoingAvatar = circularAvatar(bitmap)
            // 横幅已经发过一次，补头像只能重新 post；主叫通知 setOnlyAlertOnce，不会重复响铃。
            publishCall()
        }
    }

    private fun clearOutgoingAvatar() {
        outgoingAvatarJob?.cancel()
        outgoingAvatarJob = null
        outgoingAvatar = null
    }

    private fun callerInitialAvatar(displayName: String): Bitmap {
        val name = displayName.trim().ifEmpty { "?" }
        val initial = name.substring(0, Character.charCount(name.codePointAt(0)))
        val size = NOTIFICATION_AVATAR_PX.toFloat()
        return Bitmap.createBitmap(NOTIFICATION_AVATAR_PX, NOTIFICATION_AVATAR_PX, Bitmap.Config.ARGB_8888).also { bitmap ->
            val canvas = Canvas(bitmap)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(113, 134, 124) }
            canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
            paint.color = Color.WHITE
            paint.textAlign = Paint.Align.CENTER
            paint.textSize = size * 0.5f
            canvas.drawText(initial, size / 2f, size / 2f - (paint.ascent() + paint.descent()) / 2f, paint)
        }
    }

    /**
     * 通知头像统一裁成圆形。部分 ROM（Samsung One UI 6）不按 CallStyle 布局渲染通话通知，
     * 而是把 largeIcon 铺成方形缩略图；源图先裁圆后，方形容器里看到的仍是圆形头像。
     * 圆圈外的像素保持透明，系统再裁一次圆也不会变形。
     */
    private fun circularAvatar(source: Bitmap): Bitmap {
        val size = NOTIFICATION_AVATAR_PX
        val output = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        canvas.drawColor(Color.TRANSPARENT)
        val scale = maxOf(size.toFloat() / source.width, size.toFloat() / source.height)
        val matrix = Matrix().apply {
            postScale(scale, scale)
            postTranslate((size - source.width * scale) / 2f, (size - source.height * scale) / 2f)
        }
        val shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply { setLocalMatrix(matrix) }
        canvas.drawCircle(size / 2f, size / 2f, size / 2f,
            Paint(Paint.ANTI_ALIAS_FLAG).apply { this.shader = shader })
        return output
    }

    private fun decodeSvgAvatar(bytes: ByteArray, sizePx: Int): Bitmap? {
        val content = bytes.toString(Charsets.UTF_8)
        // The profile uploader accepts SVG. Profile images need no XML entities.
        if (!content.contains("<svg") || content.contains("<!ENTITY")) return null
        return try {
            val svg = SVG.getFromString(content)
            // ★renderToCanvas(canvas) 按 SVG 自身尺寸落图：512/1024 的头像画进 64px 画布时
            //   只会留下左上角一块纯色（小初的 SVG 头像在通知里因此变成黑方块）。
            //   先把文档尺寸改成目标像素，再交给 viewBox 等比缩放。
            svg.setDocumentWidth(sizePx.toString())
            svg.setDocumentHeight(sizePx.toString())
            Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888).also {
                val canvas = Canvas(it)
                canvas.drawColor(Color.TRANSPARENT)
                svg.renderToCanvas(canvas)
            }
        } catch (_: SVGParseException) { null }
        catch (_: RuntimeException) { null }
        catch (_: StackOverflowError) { null }
    }
    internal fun developmentListenerAllowed(ctx: Context): Boolean = isTestPackage(ctx) && config.optBoolean("development") && config.optString("accessToken").isNotEmpty()
    internal fun uiSnapshot(id: String): JSONObject? {
        val value = current ?: return null
        if (value.optString("callId") != id || value.optString("state") == "ended" || terminal.contains(id)) return null
        noteRingingOverdue("overdue_ui")
        val snapshot = JSONObject(value.toString()).put("incoming", value.optString("calleeId") == config.optString("userId"))
            .put("microphone", microphone).put("camera", camera).put("speaker", speaker)
            .put("audioOutput", audioOutputKind())
            .put("remoteVideo", remoteVideo).put("cameraSwitching", switchingCameraTrack != null)
            .put("defaultAudioRoutePending", defaultAudioRoutePending)
            .put("mediaReady", connected && peerReady).put("reconnecting", reconnecting)
            .put("mediaWarnings", mediaIssues.entries.joinToString("\n") { (device, reason) ->
                label(device).takeUnless { it == device }?.replace("{reason}", label("mediaIssue_$reason")).orEmpty()
            }.trim())
        activeMediaHint()?.let {
            snapshot.put("mediaHintTitle", it.optString("title"))
                .put("mediaHintDetail", it.optString("detail"))
                // 会议邀请才有操作按钮；普通消息提示保持纯展示。
                .put("mediaHintInviteId", it.optString("inviteId"))
                .put("mediaHintBusy", it.optString("inviteId").isNotEmpty())
        }
        return snapshot
    }

    private fun activeMediaHint(): JSONObject? {
        val hint = mediaHint ?: return null
        if (hint.optLong("expiresAt") > System.currentTimeMillis()) return hint
        mediaHint = null
        return null
    }

    private fun showMediaHint(title: String, detail: String, inviteId: String = "", msgId: String = "",
                              expiresAt: Long = System.currentTimeMillis() + 60_000L, roomName: String = "",
                              convId: String = "", passcode: String = "", mediaType: String = "") {
        val call = current ?: return
        if (call.optString("scene") == "meeting" || call.optString("state") !in listOf("ringing", "connecting", "active")) return
        val safeTitle = title.trim().take(60)
        val safeDetail = detail.trim().take(120)
        if (safeTitle.isEmpty() && safeDetail.isEmpty()) return
        mediaHint = JSONObject().put("title", safeTitle).put("detail", safeDetail)
            .put("inviteId", inviteId).put("msgId", msgId).put("roomName", roomName)
            .put("convId", convId).put("passcode", passcode).put("mediaType", mediaType)
            .put("expiresAt", expiresAt.coerceAtMost(System.currentTimeMillis() + 60_000L))
    }

    private fun clearMediaHint(msgId: String = "", inviteId: String = "") {
        val hint = mediaHint ?: return
        if ((msgId.isNotEmpty() && hint.optString("msgId") == msgId) ||
            (inviteId.isNotEmpty() && hint.optString("inviteId") == inviteId)) mediaHint = null
    }

    /**
     * 原生通话页轻提示上的「忽略」：只收起这条邀请并让 JS 按拒绝上报，
     * 绝不结束/影响当前正在进行的通话（通话结束前不允许入会，见 showMediaHint 调用方）。
     */
    internal fun rejectMediaHint(id: String) {
        val hint = mediaHint ?: return
        if (id.isNotEmpty() && id != current?.optString("callId")) return
        if (hint.optString("inviteId").isEmpty()) return
        mediaHint = null
        // 复用会议来电的拒绝通道：JS 收到 meetingInvite(action=reject) 后回写 handled。
        emitMeeting("reject", hint)
        trace("media hint rejected")
    }

    private fun meetingHintTitle(sender: String): String = if (sender.isBlank()) label("meetingInvitation")
        else label("meetingInvitedBy").replace("{name}", sender.trim())

    private fun emitMeetingInviteSignal(event: JSONObject) {
        queue.add(JSONObject().put("type", "meetingInviteSignal").put("scope", config.optString("scope"))
            .put("event", event))
        while (queue.size > 256) { val removed = queue.poll(); if (removed != null) diagnostic("queue", "overflow", category = diagnosticCategory(removed.optString("type"))) }
    }
    internal fun nativeVisible(id: String, visible: Boolean, onEnded: (() -> Unit)? = null) {
        trace(if (visible) "native call activity visible" else "native call activity hidden")
        if (visible && current?.optString("callId") == id) {
            nativeUiId = id
            onNativeUiEnded = onEnded
            cancelCameraHandoff()
            updatePresentedIncoming(id)
            noteRingingOverdue("overdue_resume")
        } else if (!visible && nativeUiId == id) {
            nativeUiId = ""
            onNativeUiEnded = null
        } else return
        diagnostic("presentation", if (visible) "visible" else "hidden")
        updateProximity()
        if (cameraHandoffJob == null) scope.launch { updateCameraVisibility() }
    }

    internal fun beginVideoMinimize(id: String, application: Application) {
        val target = room ?: return
        if (nativeUiId != id || !camera || target.localParticipant.getTrackPublication(Track.Source.CAMERA)?.muted != false) return
        if (context?.getSystemService(PowerManager::class.java)?.isInteractive != true ||
            context?.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != false) return
        observeAppActivities(application)
        cancelCameraHandoff()
        // The UTS foreground event can arrive after the resumed Android Activity is visible.
        cameraHandoffJob = scope.launch {
            delay(CAMERA_HANDOFF_MS)
            cameraHandoffJob = null
            if (room === target) updateCameraVisibility()
        }
    }

    private fun cancelCameraHandoff() {
        cameraHandoffJob?.cancel()
        cameraHandoffJob = null
    }

    private suspend fun updateCameraVisibility() {
        val target = room ?: return
        val id = current?.optString("callId") ?: return
        if (camera && cameraVisible()) { setCamera(true); return }
        try {
            target.localParticipant.setCameraEnabled(false)
            if (room !== target || (camera && cameraVisible())) return
            VoipCallService.setCapture(id, camera = false)
            refreshViews()
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { if (room === target) emit("error", "code", "CALL_NATIVE_FAILED") }
    }
    internal fun uiCommand(id: String, op: String, enabled: Boolean = false, mediaType: String = "audio") {
        if (id != current?.optString("callId")) return
        val command = JSONObject().put("scope", config.optString("scope")).put("callId", id).put("op", op).put("enabled", enabled)
        if (op == "action") command.put("action", "accept").put("answerMediaType", mediaType)
        context?.let { execute(it, command.toString()) }
    }
    @JvmStatic fun execute(ctx: Context, raw: String) {
        context = ctx.applicationContext
        scope.launch {
            try {
                val command = JSONObject(raw)
                if (command.optString("op") == "initialize") { initialize(command); return@launch }
                if (command.optString("op") == "reset") { reset(); return@launch }
                if (command.optString("scope") != config.optString("scope")) return@launch
                if (command.optString("op") in listOf("action", "microphone", "camera", "speaker", "audioRoute", "switchCamera", "restoreCall") &&
                    command.optString("callId") != current?.optString("callId")) return@launch
                when (command.optString("op")) {
                    "developmentListener" -> {
                        if (command.optBoolean("enabled")) {
                            check(developmentListenerAllowed(ctx) && !hidden)
                            ContextCompat.startForegroundService(ctx, Intent(ctx, VoipDevControlService::class.java))
                        } else ctx.stopService(Intent(ctx, VoipDevControlService::class.java))
                    }
                    "refreshAccessToken" -> {
                        val token = command.optString("accessToken")
                        if (token.isNotEmpty() && config.optString("accessToken").isNotEmpty()) {
                            config = JSONObject(config.toString()).put("accessToken", token)
                            saveConfig()
                        }
                    }
                    "reset" -> reset()
                    "watch" -> adopt(command.getJSONObject("snapshot"))
                    "restoreCall" -> {
                        val id = command.optString("callId")
                        val call = uiSnapshot(id) ?: return@launch
                        if (isRingingIncoming(call) && call.optLong("expiresAt") <= System.currentTimeMillis()) return@launch
                        try {
                            ctx.startActivity(VoipIncomingActivity.intent(ctx, id))
                        } catch (_: RuntimeException) {
                            emit("openPage")
                        }
                    }
                    "invitation" -> if (business()) {
                        val conv = command.getString("convId")
                        val msg = command.getString("msgId")
                        val message = api("/api/instant-message/messages/" + Uri.encode(msg) + "?convId=" + Uri.encode(conv), absolute = true)
                        val callId = command.optString("callId")
                        if (message.optString("convId") == conv && message.optString("msgId") == msg &&
                            (callId.isEmpty() || callId == message.optJSONObject("body")?.optString("callId"))) {
                            receiveInvitation(message, sessionScope = command.getString("scope"),
                                senderAvatar = VoipPushPayload.avatarReference(command.opt("senderAvatar")).orEmpty())
                        }
                    }
                    "dismissMeetingInvite" -> dismissMeetingInvite(command.optString("roomName"))
                    "mediaHint" -> {
                        val expiry = command.optLong("expiresAt").takeIf { it > 0 } ?: (System.currentTimeMillis() + 60_000L)
                        showMediaHint(command.optString("title"), command.optString("detail"),
                            command.optString("inviteId"), command.optString("msgId"), expiry,
                            command.optString("roomName"), command.optString("convId"),
                            command.optString("passcode"), command.optString("mediaType"))
                    }
                    "action" -> act(command.optString("action"), command.optString("answerMediaType", "audio"))
                    "microphone" -> {
                        microphoneRequested = command.optBoolean("enabled")
                        updateMicrophone(if (microphoneRequested) "user_enable" else "user_mute", replacePending = true)
                    }
                    "camera" -> setCamera(command.optBoolean("enabled"))
                    "speaker" -> setSpeaker(command.optBoolean("enabled"))
                    "ringback" -> {
                        val id = command.optString("callId")
                        if (id.isNotEmpty()) {
                            if (command.optBoolean("enabled")) startOutgoingRingback(id) else stopOutgoingRingback(id)
                        }
                    }
                    "switchCamera" -> switchCamera()
                    "background" -> {
                        hidden = command.optBoolean("hidden")
                        if (hidden) stopOutgoingRingback()
                        else noteRingingOverdue("overdue_foreground")
                        updateProximity()
                        if (!hidden && appCallUiId.isNotEmpty()) updatePresentedIncoming(appCallUiId)
                        if (cameraHandoffJob == null) updateCameraVisibility()
                        if (!hidden && activity.get()?.intent?.getBooleanExtra("nuwaxVoip", false) == true) {
                            activity.get()?.intent?.removeExtra("nuwaxVoip"); emit("openPage")
                        }
                    }
                    "callPageVisibility" -> {
                        val id = command.optString("callId")
                        val visible = command.optBoolean("visible")
                        if (visible && id == current?.optString("callId")) {
                            appCallUiId = id
                            updatePresentedIncoming(id)
                        } else if (!visible && appCallUiId == id) appCallUiId = ""
                        updateProximity()
                    }
                    "audioRoute" -> setAudioRoute(command.optString("route"))
                }
            } catch (_: Exception) { emit("error", "code", "CALL_NATIVE_FAILED") }
        }
    }

    private fun initialize(value: JSONObject) {
        trace("initialize requested")
        if (!qaOriginAllowed(value)) return
        val debug = ((context?.applicationInfo?.flags ?: 0) and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (!value.optBoolean("development") && !businessSessionAllowed(value, debug)) return
        if (value.optBoolean("development") && ((context?.applicationInfo?.flags ?: 0) and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) return
        val base = Uri.parse(value.optString("apiBaseUrl"))
        if (base.host.isNullOrEmpty() || (base.scheme != "https" && !(value.optBoolean("development") && base.scheme == "http"))) return
        if (value.optString("userId").isEmpty() || value.optString("accessToken").isEmpty()) return
        val same = config.optString("userId") == value.optString("userId") && config.optString("apiBaseUrl") == value.optString("apiBaseUrl") && config.optString("deviceId") == value.optString("deviceId")
        if (!same) reset()
        config = value
        if (same) {
            // 锁屏入会唤醒 UTS 后会更换 scope；同一账号的已确认入会意图不能因此丢失。
            queue.forEach { event ->
                if (event.optString("type") == "meetingInvite" && event.optString("action") == "accept") {
                    event.put("scope", config.optString("scope"))
                }
            }
        }
        restoreDiagnostics()
        trace(if (business()) "business session accepted" else "development session accepted")
        hidden = activity.get() == null || value.optBoolean("background")
        saveConfig()
        if (calls == null) {
            calls = CallsManager(context!!)
            calls!!.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE or CallsManager.CAPABILITY_SUPPORTS_VIDEO_CALLING)
        }
        startStream()
        current?.takeUnless { it.optString("scene") == "meeting" }?.let {
            emitSnapshot(it)
            emitAudioOutput()
            emit("audioRoutePending", "enabled", defaultAudioRoutePending)
            if (connected) emit("connected")
            if (peerReady) emit("peerMediaReady")
            emit("microphone", "enabled", microphone)
            emit("camera", "enabled", camera)
            mediaIssues.forEach { (device, reason) -> emit(device, "code", reason) }
            emit("remoteVideo", "enabled", remoteVideo)
            emit("cameraSwitching", "enabled", switchingCameraTrack != null)
        }
    }

    private fun emit(type: String, key: String = "", value: Any = "") {
        val event = JSONObject().put("type", type).put("scope", config.optString("scope")).put("callId", current?.optString("callId") ?: "")
        if (key.isNotEmpty()) event.put(key, value)
        queue.add(event)
        while (queue.size > 256) { val removed = queue.poll(); if (removed != null) diagnostic("queue", "overflow", category = diagnosticCategory(removed.optString("type"))) }
    }
    private fun emitSnapshot(value: JSONObject) {
        val event = JSONObject().put("type", "snapshot").put("scope", config.optString("scope"))
            .put("callId", value.optString("callId")).put("snapshot", JSONObject(value.toString())).put("nativeIncomingUI", true)
        queue.add(event)
        while (queue.size > 256) { val removed = queue.poll(); if (removed != null) diagnostic("queue", "overflow", category = diagnosticCategory(removed.optString("type"))) }
    }
    @JvmStatic fun drainEvents(): String {
        val result = JSONArray()
        while (true) result.put(queue.poll() ?: break)
        // JS 首次确认采集状态前保留原生诊断缓冲，不延迟上面的业务事件。
        if (requestedDiagnostics != true) return result.toString()
        while (true) result.put(diagnosticQueue.poll() ?: break)
        val dropped = diagnosticDropped.getAndSet(0)
        if (dropped > 0) result.put(JSONObject().put("type", "nativeDiagnostic").put("scope", config.optString("scope"))
            .put("stage", "diagnostic_queue").put("result", "overflow").put("count", dropped).put("observedAt", System.currentTimeMillis()))
        return result.toString()
    }

    private suspend fun api(path: String, data: JSONObject? = null, absolute: Boolean = false, captured: JSONObject? = null): JSONObject {
        val owner = generation
        val settings = captured ?: JSONObject(config.toString())
        val result = try { withContext(Dispatchers.IO) {
            val request = Request.Builder().url(settings.getString("apiBaseUrl") + (if (absolute) "" else PREFIX) + path)
                .header("Authorization", "Bearer " + settings.getString("accessToken"))
                .header("X-Call-Device-Id", settings.getString("deviceId"))
            if (data != null) request.post(data.toString().toRequestBody("application/json".toMediaType()))
            http.newCall(request.build()).execute().use { response ->
                if (!response.isSuccessful) throw VoipHttpFailure(response.code)
                val envelope = JSONObject(response.body?.string() ?: "{}")
                if (envelope.optString("code") != "0000") error(envelope.optString("code", "CALL_SERVICE_UNAVAILABLE"))
                envelope.getJSONObject("data")
            }
        } } catch (error: VoipHttpFailure) {
            if (captured == null && owner == generation && settings.optString("accessToken") == config.optString("accessToken") && VoipCallPolicy.isAuthenticationFailure(error.status)) expireSession()
            throw error
        }
        if (captured == null) check(owner == generation) { "CALL_SESSION_CHANGED" }
        return result
    }

    private fun startStream() {
        imSocket?.cancel(); imSocket = null; streamCall?.cancel(); streamJob?.cancel()
        if (business()) { startImStream(); return }
        val run = generation
        streamJob = scope.launch {
            var cursor = ""
            while (isActive && run == generation) {
                val settings = JSONObject(config.toString())
                try {
                    withContext(Dispatchers.IO) {
                        val request = Request.Builder().url(settings.getString("apiBaseUrl") + PREFIX + "/events")
                            .header("Authorization", "Bearer " + settings.getString("accessToken"))
                            .header("X-Call-Device-Id", settings.getString("deviceId")).header("Last-Event-ID", cursor).build()
                        val connection = streamHttp.newCall(request); streamCall = connection
                        connection.execute().use { response ->
                            if (response.code == 401 || response.code == 403) { withContext(Dispatchers.Main) { if (settings.optString("accessToken") == config.optString("accessToken")) expireSession() }; return@use }
                            check(response.isSuccessful && response.header("Content-Type", "")!!.startsWith("text/event-stream"))
                            val source = response.body!!.source()
                            var data = ""
                            while (isActive && run == generation && !source.exhausted()) {
                                val line = source.readUtf8Line() ?: break
                                if (line.startsWith("id: ")) cursor = line.substring(4)
                                if (line.startsWith("data: ")) data = line.substring(6)
                                if (line.isEmpty() && data.isNotEmpty()) {
                                    val snapshot = JSONObject(data); data = ""
                                    withContext(Dispatchers.Main) { if (run == generation) adopt(snapshot) }
                                }
                            }
                        }
                    }
                } catch (_: Exception) { /* bounded reconnect; no credentials in logs */ }
                delay(1000)
            }
        }
    }

    /** Independent IM route: same physical base, separate tab; never registers a push device. */
    private fun startImStream() {
        val run = generation
        streamJob = scope.launch {
            var retry = 1000L
            while (isActive && run == generation) {
                val settings = JSONObject(config.toString())
                val closed = CompletableDeferred<Unit>()
                var rejected = false
                var heartbeat: Job? = null
                var pongTimeout: Job? = null
                var pendingPingId: String? = null
                fun frame(op: Int, body: JSONObject = JSONObject(), reqId: String = UUID.randomUUID().toString()) =
                    JSONObject().put("v", 1).put("op", op).put("reqId", reqId)
                        .put("ts", System.currentTimeMillis()).put("body", body).toString()
                val base = settings.getString("apiBaseUrl").replaceFirst("https://", "wss://").replaceFirst("http://", "ws://")
                val request = Request.Builder().url(base + "/instant-message/ws").header("Sec-WebSocket-Protocol", "im-v1").build()
                val socket = streamHttp.newWebSocket(request, object : WebSocketListener() {
                    override fun onOpen(ws: WebSocket, response: Response) {
                        trace("control socket opened")
                        if (run == generation) scope.launch { if (run == generation) diagnostic("control", "opened") }
                        val connect = JSONObject().put("token", settings.getString("accessToken"))
                            .put("deviceId", settings.getString("deviceId").substringBefore('#') + "#voip")
                            .put("platform", "android").put("lastAckSeq", 0)
                        if (!ws.send(frame(1000, connect))) closed.complete(Unit)
                    }
                    override fun onMessage(ws: WebSocket, text: String) { scope.launch {
                        if (run != generation || imSocket !== ws) return@launch
                        try {
                            val envelope = JSONObject(text); val body = envelope.optJSONObject("body") ?: JSONObject()
                            when (envelope.optInt("op")) {
                                1001 -> {
                                    trace("control authenticated")
                                    diagnostic("control", "authenticated")
                                    noteRingingOverdue("overdue_control")
                                    if (heartbeat != null) return@launch
                                    retry = 1000L
                                    val interval = body.optLong("heartbeatInterval", 30).coerceIn(5, 300) * 1000
                                    heartbeat = launch {
                                        while (isActive) {
                                            delay(interval)
                                            if (pendingPingId != null) continue
                                            val reqId = UUID.randomUUID().toString()
                                            pendingPingId = reqId
                                            if (!ws.send(frame(2000, reqId = reqId))) {
                                                trace("control heartbeat send failed")
                                                closed.complete(Unit)
                                                break
                                            }
                                            pongTimeout = launch {
                                                delay(10_000L)
                                                diagnostic("control", "heartbeat_timeout", "none", "error")
                                                closed.complete(Unit)
                                            }
                                        }
                                    }
                                }
                                2001 -> {
                                    if (pendingPingId != null && envelope.optString("reqId") == pendingPingId) {
                                        pendingPingId = null
                                        pongTimeout?.cancel()
                                        pongTimeout = null
                                    }
                                }
                                1002, 9000 -> {
                                    trace("control rejected")
                                    val op = envelope.optInt("op")
                                    diagnostic("control", "rejected", "none", "error", op.toLong())
                                    // Keep retryable CONNECT_REJECT codes aligned with utils/im/imProtocol.uts.
                                    val code = body.optString("code", envelope.optString("code"))
                                    val retryable = code == "IM_90002" || code == "IM_10503"
                                    rejected = op == 9000 || (!retryable && settings.optString("accessToken") == config.optString("accessToken"))
                                    if (rejected) emit("error", "code", "CALL_CONTROL_REJECTED")
                                    ws.close(1000, null); closed.complete(Unit)
                                }
                                3002 -> {
                                    val type = body.optString("msgType")
                                    if (type == "voip" || (type == "meeting_invite" && hidden)) {
                                        trace("control invitation received")
                                        ws.send(frame(3003, JSONObject().put("convId", body.optString("convId")).put("seq", body.optLong("seq"))))
                                        receiveInvitation(body)
                                    }
                                }
                                3007 -> receiveSignal(body)
                            }
                        } catch (_: Exception) { trace("control event failed"); emit("error", "code", "CALL_INVALID_EVENT") }
                    } }
                    override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                        trace("control socket failed")
                        if (run == generation) scope.launch { if (run == generation) diagnostic("control", "failed", "none", "error") }
                        closed.complete(Unit)
                    }
                    override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                        trace("control socket closed")
                        if (run == generation) scope.launch { if (run == generation) diagnostic("control", "closed", "none", "other", code.toLong()) }
                        closed.complete(Unit)
                    }
                })
                imSocket = socket
                try { withTimeoutOrNull(10000) { while (heartbeat == null && !closed.isCompleted) delay(100) }; if (heartbeat == null) socket.cancel(); else closed.await() }
                finally {
                    heartbeat?.cancel()
                    pongTimeout?.cancel()
                    socket.cancel()
                    if (imSocket === socket) imSocket = null
                }
                if (rejected) return@launch
                if (run == generation) diagnostic("control", "retry", "none", "other", retry)
                delay(retry); retry = (retry * 2).coerceAtMost(30000)
            }
        }
    }
    private suspend fun receiveInvitation(message: JSONObject, push: JSONObject? = null, sessionScope: String? = null,
                                          senderAvatar: String = "") {
        trace("invitation validating")
        if (message.optString("msgType") == "meeting_invite") { receiveMeetingInvitation(message, push, sessionScope, senderAvatar); return }
        // ★智能体主动拨号：后端 meetings/agent-call 以 senderType=BOT(2) 发 voip 邀请
        //   （与真人拨号 HUMAN(1) 同构，见 ImMeetingRpcServiceImpl#agentCall）；
        //   只放行 HUMAN/BOT，SYSTEM 等其它类型仍拒绝。
        val senderType = message.optInt("senderType", 1)
        if (message.optString("msgType") != "voip" || (senderType != 1 && senderType != 2) || message.optInt("msgStatus", 1) != 1) return
        val body = message.optJSONObject("body") ?: return
        val id = body.optString("callId"); val conv = message.optString("convId"); val sender = message.optString("senderId")
        val media = body.optString("mediaType")
        if (!id.matches(Regex("[A-Za-z0-9_-]{1,128}")) || body.optString("roomName").isEmpty() || media !in listOf("audio", "video") || sender == config.optString("userId")) return
        val sent = message.optLong("sendTime")
        if (sent <= 0 || sent + 60000 <= System.currentTimeMillis() || terminal.contains(id) || current?.optString("callId") == id) {
            diagnostic("incoming", "ignored", "none", "snapshot")
            return
        }
        val conversation = api("/api/instant-message/conversations/" + Uri.encode(conv), absolute = true)
        if (sessionScope != null && config.optString("scope") != sessionScope) return
        if (conversation.optInt("convType") != 1 || conversation.optString("peerUserId") != sender) return
        val deadline = if (push == null) sent + 60000 else push.optLong("expiresAt")
        if (deadline <= System.currentTimeMillis() || terminal.contains(id) || current?.optString("callId") == id) {
            diagnostic("incoming", "ignored", "none", "snapshot")
            return
        }
        val peerAvatar = (conversation.opt("peerAvatar") as? String)?.trim().orEmpty()
            .ifEmpty { (message.opt("senderAvatar") as? String)?.trim().orEmpty() }
            .ifEmpty { senderAvatar }
        val next = JSONObject().put("protocol", "im-voip-v1").put("callId", id).put("roomName", body.getString("roomName")).put("msgId", message.getString("msgId")).put("convId", conv)
            .put("version", 1).put("state", "ringing").put("callerId", sender).put("calleeId", config.getString("userId")).put("callerDeviceId", "").put("acceptedDeviceId", "")
            .put("mediaType", media).put("callerDisplayName", conversation.optString("peerName", sender)).put("calleeDisplayName", config.getString("userId"))
            .put("callerAvatar", peerAvatar).put("expiresAt", deadline)
        if (current != null && current?.optString("callId") != id) {
            diagnostic("incoming", "busy", "none", "busyIncoming")
            queue.add(JSONObject().put("type", "busyIncoming").put("scope", config.optString("scope"))
                .put("callId", id).put("callerName", next.optString("callerDisplayName"))
                .put("callerAvatar", next.optString("callerAvatar")).put("mediaType", media))
            while (queue.size > 256) { val removed = queue.poll(); if (removed != null) diagnostic("queue", "overflow", category = diagnosticCategory(removed.optString("type"))) }
            context?.let { Toast.makeText(it, label("busyIncomingNotice"), Toast.LENGTH_LONG).show() }
            notifyBusinessEnd(next, "busy"); terminal.add(id); return
        }
        trace("invitation accepted")
        diagnostic("incoming", if (push != null) "push" else "ws", "none", "snapshot")
        adopt(next)
    }
    /**
     * 会议来电只借用系统来电界面和铃声，不进入 1:1 通话状态机：
     * 接听后由 JS 打开会议页，忽略/超时回写 meeting-invite-handled。
     */
    private fun receiveMeetingInvitation(message: JSONObject, push: JSONObject?, sessionScope: String?, senderAvatar: String) {
        // Foreground meeting invitations are presented by the existing in-app banner.
        if (!hidden) return
        if (message.optInt("senderType", 1) != 1 || message.optInt("msgStatus", 1) != 1) return
        val sender = message.optString("senderId")
        if (sender == config.optString("userId")) return
        val body = message.optJSONObject("body") ?: return
        if (VoipPushPayload.isSilentMeeting(body)) return
        val inviteId = body.optString("inviteId")
        val room = body.optString("roomName")
        val title = body.optString("title")
        val media = body.optString("mediaType")
        val conv = message.optString("convId")
        val msg = message.optString("msgId")
        if (!inviteId.matches(Regex("[A-Za-z0-9._-]{1,128}")) || !room.matches(Regex("[A-Za-z0-9._-]{1,128}")) ||
            title.isBlank() || media !in listOf("audio", "video")) return
        if (sessionScope != null && config.optString("scope") != sessionScope) return
        if (push != null && (push.optString("inviteId") != inviteId || push.optString("roomName") != room)) return
        if (terminal.contains(inviteId) || current?.optString("callId") == inviteId) return
        val sent = message.optLong("sendTime")
        val now = System.currentTimeMillis()
        if (sent <= 0 || sent + 60000 <= now) return
        val deadline = if (push == null) sent + 60000 else push.optLong("expiresAt")
        if (deadline <= now) return
        // 忙线不打断：原生通话 Activity 覆盖 uvue 页面时，在顶部保留可见提示；
        // 同时把邀请转给 JS，收起原生页后仍能看到原来的应用内横幅。
        if (current != null) {
            showMediaHint(meetingHintTitle(message.optString("senderName")), title, inviteId, msg, deadline,
                room, conv, body.optString("passcode"), media)
            val payload = JSONObject().put("inviteId", inviteId).put("roomName", room).put("title", title)
                .put("mediaType", media).put("passcode", body.optString("passcode"))
                .put("fromUserId", sender).put("fromName", message.optString("senderName"))
                .put("fromAvatar", (message.opt("senderAvatar") as? String)?.trim().orEmpty())
                .put("sentAt", sent)
            emitMeetingInviteSignal(JSONObject().put("eventType", "meeting:invite").put("payload", payload))
            return
        }
        val next = JSONObject().put("protocol", "im-voip-v1").put("scene", "meeting")
            .put("callId", inviteId).put("inviteId", inviteId).put("roomName", room).put("title", title)
            .put("passcode", body.optString("passcode"))
            .put("msgId", msg).put("convId", conv).put("version", 1).put("state", "ringing")
            .put("callerId", sender).put("calleeId", config.optString("userId")).put("acceptedDeviceId", "")
            .put("mediaType", media)
            .put("callerDisplayName", message.optString("senderName", title))
            .put("callerAvatar", (message.opt("senderAvatar") as? String)?.trim().orEmpty().ifEmpty { senderAvatar })
            .put("calleeDisplayName", config.optString("userId"))
            .put("expiresAt", deadline)
        current = next
        prepareIncomingAvatar(next)
        trace("meeting invitation accepted")
        expiryJob?.cancel()
        expiryJob = scope.launch {
            delay((deadline - System.currentTimeMillis()).coerceIn(0L, 60_000L))
            val active = current
            if (active?.optString("callId") == inviteId && active.optString("scene") == "meeting") {
                emitMeeting("timeout", active)
                closeMeeting()
            }
        }
        requestBackgroundCallUi(inviteId)
        publishCall()
        startMeetingStatusPoll(inviteId, room)
    }

    /**
     * 事件版会议邀请（`inviteSource=signal`）：IM 只发在线 3007，进程被杀/无在线端时
     * 由云函数按已登记设备直接推这一条。没有消息坐标，全部校验与展示字段都取自推送本身。
     */
    private fun receiveSignalMeetingInvitation(invitation: JSONObject, sessionScope: String) {
        if (sessionScope.isEmpty() || config.optString("scope") != sessionScope) return
        val inviteId = invitation.optString("inviteId")
        val room = invitation.optString("roomName")
        val title = invitation.optString("title")
        val media = invitation.optString("mediaType")
        val sender = invitation.optString("callerId")
        val deadline = invitation.optLong("expiresAt")
        val now = System.currentTimeMillis()
        if (!inviteId.matches(Regex("[A-Za-z0-9._-]{1,128}")) ||
            !room.matches(Regex("[A-Za-z0-9._-]{1,128}")) ||
            media !in listOf("audio", "video") || deadline <= now || terminal.contains(inviteId) ||
            current?.optString("callId") == inviteId) return
        val signal = signalMeetingPayload(invitation)
        // 前台由应用内邀请条展示；原生只负责熄屏/后台的来电响铃。
        if (!hidden) {
            emitMeetingInviteSignal(signal)
            return
        }
        if (current != null) {
            showMediaHint(meetingHintTitle(invitation.optString("displayName")), title, inviteId, "", deadline,
                room, "", invitation.optString("passcode"), media)
            emitMeetingInviteSignal(signal)
            return
        }
        if (sender == config.optString("userId")) return
        val next = JSONObject().put("protocol", "im-voip-v1").put("scene", "meeting")
            .put("callId", inviteId).put("inviteId", inviteId).put("roomName", room).put("title", title)
            .put("passcode", invitation.optString("passcode"))
            // 后端事件版信封可能带会话坐标（numeric）但不带 callerId/senderAvatar，留给头像反查用。
            .put("msgId", "").put("convId", invitation.optString("convId")).put("version", 1).put("state", "ringing")
            .put("callerId", sender).put("calleeId", config.optString("userId")).put("acceptedDeviceId", "")
            .put("mediaType", media)
            .put("callerDisplayName", invitation.optString("displayName", title))
            .put("callerAvatar", (invitation.opt("senderAvatar") as? String)?.trim().orEmpty())
            .put("calleeDisplayName", config.optString("userId"))
            .put("expiresAt", deadline)
        current = next
        prepareIncomingAvatar(next)
        trace("event meeting invitation accepted")
        expiryJob?.cancel()
        expiryJob = scope.launch {
            delay((deadline - System.currentTimeMillis()).coerceIn(0L, 60_000L))
            val active = current
            if (active?.optString("callId") == inviteId && active.optString("scene") == "meeting") {
                emitMeeting("timeout", active)
                closeMeeting()
            }
        }
        requestBackgroundCallUi(inviteId)
        publishCall()
        startMeetingStatusPoll(inviteId, room)
    }

    private fun signalMeetingPayload(invitation: JSONObject): JSONObject {
        val deadline = invitation.optLong("expiresAt")
        return JSONObject().put("eventType", "meeting:invite").put("payload", JSONObject()
            .put("inviteId", invitation.optString("inviteId"))
            .put("roomName", invitation.optString("roomName"))
            .put("title", invitation.optString("title"))
            .put("mediaType", invitation.optString("mediaType"))
            .put("passcode", invitation.optString("passcode"))
            .put("fromUserId", invitation.optString("callerId"))
            .put("fromName", invitation.optString("displayName"))
            .put("fromAvatar", invitation.optString("senderAvatar"))
            .put("sentAt", deadline - 60_000L))
    }

    private fun emitMeeting(action: String, meeting: JSONObject) {
        val event = JSONObject().put("type", "meetingInvite").put("scope", config.optString("scope"))
            .put("action", action).put("callId", meeting.optString("callId"))
            .put("inviteId", meeting.optString("inviteId")).put("roomName", meeting.optString("roomName"))
            .put("title", meeting.optString("title")).put("mediaType", meeting.optString("mediaType"))
            .put("passcode", meeting.optString("passcode"))
            .put("convId", meeting.optString("convId")).put("msgId", meeting.optString("msgId"))
        queue.add(event)
        while (queue.size > 256) { val removed = queue.poll(); if (removed != null) diagnostic("queue", "overflow", category = diagnosticCategory(removed.optString("type"))) }
    }

    /**
     * 会议/群通话邀请响铃期间每 20 秒核对一次房间状态（与应用内邀请条同款口径）：
     * 主持人结束（status=2）或取消（status=3）后立刻收铃，不必等 60 秒自然过期。
     *
     * ★只有原生来电需要这份轮询：进程被划掉后应用内邀请条（JS）根本不会运行，
     *   而 IM 的 `meeting:invite-handled` 只发给在线设备，挂断帧漏收就会一直响到过期。
     * ★查询失败 / 无记录（status 缺失）一律保持响铃：绝不凭一次网络抖动把还能进的会判成结束。
     */
    private fun startMeetingStatusPoll(inviteId: String, room: String) {
        stopMeetingStatusPoll()
        if (inviteId.isEmpty() || room.isEmpty()) return
        val run = generation
        meetingStatusJob = scope.launch {
            while (isActive) {
                delay(MEETING_STATUS_POLL_MS)
                if (run != generation) return@launch
                val active = current ?: return@launch
                if (active.optString("callId") != inviteId || active.optString("state") != "ringing" ||
                    active.optString("scene") != "meeting" || terminal.contains(inviteId)) return@launch
                val status = meetingRoomStatus(room) ?: continue
                if (status != 2 && status != 3) continue
                val latest = current ?: return@launch
                if (latest.optString("callId") != inviteId) return@launch
                trace("meeting ended while ringing")
                // 与 60 秒自然过期同一条收尾路径：通知其它端「未接/已忽略」并停铃、关原生页。
                emitMeeting("timeout", latest)
                closeMeeting()
                return@launch
            }
        }
    }

    private fun stopMeetingStatusPoll() {
        meetingStatusJob?.cancel()
        meetingStatusJob = null
    }

    /** 匿名可调的会议房间状态（{@code im_meeting.status}）：0 未开始 / 1 进行中 / 2 已结束 / 3 已取消。 */
    private suspend fun meetingRoomStatus(room: String): Int? {
        val settings = JSONObject(config.toString())
        val base = settings.optString("apiBaseUrl")
        if (base.isEmpty()) return null
        val request = Request.Builder()
            .url(base + "/api/instant-message/meetings/public/rooms/" + Uri.encode(room))
            .header("Authorization", "Bearer " + settings.optString("accessToken")).build()
        return withContext(Dispatchers.IO) {
            try {
                http.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) return@use null
                    val envelope = JSONObject(response.body?.string() ?: "{}")
                    if (envelope.optString("code") != "0000") return@use null
                    val data = envelope.optJSONObject("data") ?: return@use null
                    data.optInt("status", -1).takeIf { it >= 0 }
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { null }
        }
    }

    private fun closeMeeting() {
        val ctx = context
        val id = current?.optString("callId") ?: ""
        if (id.isNotEmpty()) { terminal.add(id); if (terminal.size > 128) terminal.remove(terminal.first()) }
        current = null
        expiryJob?.cancel(); expiryJob = null
        stopMeetingStatusPoll()
        clearIncomingUiWait()
        clearIncomingAvatar()
        clearOutgoingAvatar()
        incomingNotifications.reset()
        try { VoipCallService.removeNotification() } catch (_: Exception) { }
        ctx?.stopService(Intent(ctx, VoipCallService::class.java))
        try { if (ctx != null) NotificationManagerCompat.from(ctx).cancel(9090) } catch (_: Exception) { }
    }

    /** 业务页已经进入同一房间时，立即关闭系统会议来电及其循环铃声。 */
    private fun dismissMeetingInvite(roomName: String) {
        if (roomName.isBlank()) return
        // 通话中的轻提示同房间也要收起（用户可能已从应用内邀请条/其它入口入会）。
        if (mediaHint?.optString("roomName") == roomName) mediaHint = null
        val meeting = current ?: return
        if (meeting.optString("scene") != "meeting" || meeting.optString("roomName") != roomName) return
        closeMeeting()
    }

    private fun receiveSignal(event: JSONObject) {
        val payload = event.optJSONObject("payload") ?: return
        val type = event.optString("eventType")
        if (type == "meeting:invite") {
            val inviteId = payload.optString("inviteId")
            val room = payload.optString("roomName")
            val senderId = payload.optString("fromUserId")
            val sentAt = payload.optLong("sentAt")
            val now = System.currentTimeMillis()
            if (!inviteId.matches(Regex("[A-Za-z0-9._-]{1,128}")) ||
                !room.matches(Regex("[A-Za-z0-9._-]{1,128}")) || senderId == config.optString("userId") ||
                sentAt <= 0 || sentAt > now + 5_000L || sentAt + 60_000L <= now || terminal.contains(inviteId) ||
                current?.optString("callId") == inviteId) return
            if (hidden && current == null) {
                // The JS banner defers to native presentation while the app is in the background.
                val invitation = JSONObject().put("inviteId", inviteId).put("roomName", room)
                    .put("title", payload.optString("title")).put("passcode", payload.optString("passcode"))
                    .put("mediaType", if (payload.optString("mediaType") == "video") "video" else "audio")
                    .put("callerId", senderId).put("displayName", payload.optString("fromName"))
                    .put("senderAvatar", payload.optString("fromAvatar")).put("expiresAt", sentAt + 60_000L)
                receiveSignalMeetingInvitation(invitation, config.optString("scope"))
                return
            }
            showMediaHint(meetingHintTitle(payload.optString("fromName")), payload.optString("title"),
                inviteId, expiresAt = sentAt + 60_000L, roomName = room,
                passcode = payload.optString("passcode"), mediaType = payload.optString("mediaType"))
            // Foreground and busy calls keep the existing in-app invitation handling.
            emitMeetingInviteSignal(event)
            return
        }
        if (type == "meeting:invite-handled") {
            val invite = payload.optString("inviteId")
            clearMediaHint(payload.optString("msgId"), invite)
            if (invite.isNotEmpty()) {
                terminal.add(invite)
                if (terminal.size > 128) terminal.remove(terminal.first())
            }
            val call = current ?: return
            if (call.optString("scene") != "meeting") return
            val msg = payload.optString("msgId")
            if ((msg.isNotEmpty() && msg == call.optString("msgId")) ||
                (invite.isNotEmpty() && invite == call.optString("inviteId"))) closeMeeting()
            return
        }
        val id = payload.optString("callId")
        val signalKind = if (type in listOf("voip:cancel", "voip:timeout", "voip:decline", "voip:answered")) type.removePrefix("voip:") else "none"
        val conv = payload.optString("convId")
        val call = current
        if (conv.isEmpty()) { diagnoseSignalMatch("missing_conv", signalKind, payload, call); return }
        if (call != null && conv == call.optString("convId") && VoipCallPolicy.matches(id, payload.optString("msgId"), call.optString("callId"), call.optString("msgId"))) {
            if (signalKind != "none") diagnoseSignalMatch("matched", signalKind, payload, call)
            if (type == "voip:answered") {
                if (call.optString("calleeId") == config.optString("userId") && call.optString("acceptedDeviceId").isEmpty()) {
                    diagnostic("signal", "answered_elsewhere", "answered", "localEnded")
                    finish("answeredElsewhere", false)
                } else if (call.optString("callerId") == config.optString("userId") && call.optString("state") == "ringing") {
                    diagnostic("signal", "caller_connecting", "answered", "other")
                    project("connecting")
                } else {
                    diagnostic("signal", "answered_ignored", "answered", "other")
                }
            } else {
                val state = call.optString("state")
                val reason = if (type == "voip:decline" && payload.optString("reason") == "busy" && state in listOf("ringing", "connecting")) "busy"
                    else VoipCallPolicy.signalEndReason(type, state)
                reason?.let { finish(it, false) }
            }
            return
        }
        if (signalKind != "none") diagnoseSignalMatch("unmatched", signalKind, payload, call)
        if (id.isEmpty()) return
        if (call?.optString("callId") == id) {
            if (signalKind != "none") diagnostic("signal", "conv_mismatch", signalKind)
            return
        }
        if (type in listOf("voip:cancel", "voip:timeout", "voip:decline") || (type == "voip:answered" && payload.optString("userId") == config.optString("userId"))) {
            val first = !terminal.contains(id)
            terminal.add(id); if (terminal.size > 128) terminal.remove(terminal.first())
            if (first && signalKind != "none") diagnostic("signal", "early_terminal", signalKind)
        } else if (type == "voip:answered") {
            diagnostic("signal", "answered_ignored", "answered")
        }
    }
    private fun project(state: String, media: String? = null) {
        val old = current ?: return
        val next = JSONObject(old.toString()).put("state", state).put("version", old.optLong("version") + 1)
        if (media != null) next.put("mediaType", media)
        if (state == "connecting") {
            if (old.optString("calleeId") == config.optString("userId")) next.put("acceptedDeviceId", config.getString("deviceId"))
            next.put("connectExpiresAt", System.currentTimeMillis() + 30000)
        }
        if (state == "active") next.put("connectedAt", System.currentTimeMillis())
        adopt(next)
    }
    private suspend fun businessCredentials(call: JSONObject): JSONObject {
        val data = api("/api/instant-message/meetings/rtc/rooms/" + Uri.encode(call.getString("roomName")) + "/tokens", JSONObject().put("platform", "android").put("deviceId", config.getString("deviceId")).put("displayName", config.getString("userId")), true)
        return JSONObject().put("serverUrl", data.getString("wsUrl")).put("participantToken", data.getString("token"))
    }
    private fun businessBody(call: JSONObject) = JSONObject().put("convId", call.getString("convId")).put("msgId", call.getString("msgId")).put("callId", call.getString("callId")).put("roomName", call.getString("roomName"))
    private suspend fun mediaJoined() = withContext(NonCancellable) {
        val call = current ?: return@withContext
        val settings = JSONObject(config.toString()); val run = generation
        if (call.optString("callerId") == config.optString("userId")) {
            val invitation = JSONObject().put("convId", call.getString("convId")).put("deviceId", config.getString("deviceId")).put("clientMsgId", call.getString("callId")).put("msgType", "voip")
                .put("body", JSONObject().put("callId", call.getString("callId")).put("roomName", call.getString("roomName")).put("mediaType", call.getString("mediaType")))
            val response = api("/api/instant-message/messages", invitation, true, settings)
            if (run != generation || current?.optString("callId") != call.optString("callId")) { notifyBusinessEnd(JSONObject(call.toString()).put("msgId", response.getString("msgId")), "cancel", settings); return@withContext }
            val now = System.currentTimeMillis()
            val next = JSONObject(current.toString()).put("msgId", response.getString("msgId"))
                .put("expiresAt", VoipCallPolicy.ringDeadline(response.optLong("sendTime"), now)).put("version", current!!.optLong("version") + 1)
            if (next.optString("state") == "ringing" && next.optLong("expiresAt") <= now) { current = next; finish("timeout"); return@withContext }
            adopt(next)
        } else {
            try { api("/answered", businessBody(call)) }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { if (run == generation && current?.optString("callId") == call.optString("callId")) trace("answer report unavailable; media retained") }
        }
    }
    private suspend fun businessAction(action: String, media: String) {
        val call = current ?: return
        when (action) {
            "accept" -> {
                if (call.optString("state") != "ringing" || call.optString("calleeId") != config.optString("userId")) return
                if (media != "audio" && !(media == "video" && call.optString("mediaType") == "video")) return
                if (!microphonePermission()) { emit("error", "code", "CALL_PERMISSION_REQUIRED"); return }
                project("connecting", if (call.optString("mediaType") == "video") media else "audio")
            }
            "ready" -> if (connected && peerReady) project("active")
            "end", "cancel", "reject", "busy" -> {
                val state = call.optString("state")
                val reason = if (action == "busy") "busy" else VoipCallPolicy.endReason(state, call.optString("calleeId") == config.optString("userId"))
                finish(reason, hangup = VoipCallPolicy.hangupData(action, state, call.optString("callId")))
            }
        }
    }
    private fun notifyBusinessEnd(call: JSONObject, reason: String, captured: JSONObject? = null) {
        val settings = captured ?: JSONObject(config.toString())
        if (call.optString("msgId").isEmpty()) return
        val caller = call.optString("callerId") == settings.optString("userId")
        val action = VoipCallPolicy.businessEndAction(caller, call.optString("state"), reason) ?: return
        val body = businessBody(call); val path = "/$action"
        if (caller) body.put("reason", if (reason == "timeout") "timeout" else "cancel")
        else if (reason == "busy") body.put("reason", "busy")
        val request = Request.Builder().url(settings.getString("apiBaseUrl") + PREFIX + path).header("Authorization", "Bearer " + settings.getString("accessToken"))
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        scope.launch(Dispatchers.IO) { runCatching { http.newCall(request).execute().close() } }
    }

    private fun adopt(snapshot: JSONObject) {
        val id = snapshot.optString("callId")
        if (id.isEmpty() || terminal.contains(id)) return
        val uid = config.optString("userId")
        if (snapshot.optString("callerId") != uid && snapshot.optString("calleeId") != uid) return
        if (snapshot.optString("callerId") == uid && snapshot.optString("callerDeviceId") != config.optString("deviceId")) return
        val old = current
        fun rank(state: String) = listOf("ringing", "connecting", "active", "ended").indexOf(state)
        if (rank(snapshot.optString("state")) < 0 || snapshot.optLong("version") < 1) return
        if (old?.optString("callId") == id && rank(snapshot.optString("state")) < rank(old.optString("state"))) return
        if (old != null && old.optString("callId") != id && old.optString("state") != "ended") return
        if (old?.optString("callId") == id && snapshot.optLong("version") <= old.optLong("version")) return
        if (snapshot.optString("state") == "ringing" && snapshot.optLong("expiresAt") <= System.currentTimeMillis()) return
        val first = old == null || old.optString("callId") != id
        if (first) {
            microphoneCallSerial += 1
            microphone = true; microphoneRequested = true; microphonePaused = false; systemMicrophoneMuted = false
            camera = snapshot.optString("mediaType") == "video"; speaker = false; onEarpiece = false; audioRouteChosen = false; defaultAudioRoutePending = false; mediaIssues.clear()
            adoptedWallAt = System.currentTimeMillis(); adoptedUptimeAt = android.os.SystemClock.uptimeMillis()
            overdueDiagStage = ""; overdueDiagAt = 0L; pausedDiagCallId = ""; notificationDiagCallId = ""
        }
        current = snapshot
        if (snapshot.optString("state") != "ringing") stopOutgoingRingback(id)
        emitSnapshot(snapshot)
        updateProximity()
        if (snapshot.optString("state") == "ended") { finish(); return }
        expiryJob?.cancel(); expiryJob = null
        val phase = snapshot.optString("state")
        if (phase == "ringing" || phase == "connecting") {
            val preparing = business() && phase == "ringing" && snapshot.optString("callerId") == uid && snapshot.optString("msgId").isEmpty()
            if (preparing) snapshot.put("prepareExpiresAt", old?.optLong("prepareExpiresAt")?.takeIf { it > 0 } ?: (System.currentTimeMillis() + VoipCallPolicy.PREPARE_TIMEOUT_MS))
            val limit = if (preparing || phase == "connecting") 30000L else if (business()) 60000L else 45000L
            val deadline = snapshot.optLong(if (preparing) "prepareExpiresAt" else if (phase == "ringing") "expiresAt" else "connectExpiresAt", System.currentTimeMillis() + limit)
            diagnostic("expiry", "scheduled", "none", "snapshot", (deadline - System.currentTimeMillis()).coerceIn(0L, 600_000L))
            expiryJob = scope.launch {
                delay((deadline - System.currentTimeMillis()).coerceIn(0L, limit))
                if (current?.optString("callId") == id && current?.optString("state") == phase) {
                    diagnostic("expiry", "timer", "none", "localEnded", (System.currentTimeMillis() - deadline).coerceIn(0L, 86_400_000L))
                    finish(if (!preparing && phase == "ringing") "timeout" else "connectionTimeout")
                }
            }
        }
        if (current?.optString("callId") != id || terminal.contains(id)) return
        val caller = snapshot.optString("callerId") == uid && snapshot.optString("callerDeviceId") == config.optString("deviceId")
        val accepted = snapshot.optString("acceptedDeviceId")
        val callee = snapshot.optString("calleeId") == uid
        if (callee && accepted.isNotEmpty() && accepted != config.optString("deviceId")) { finish("answeredElsewhere"); return }
        if (!caller && !callee) return
        if (first && callee && phase == "ringing") {
            prepareIncomingAvatar(snapshot)
            if (!hidden) requestIncomingCallUi(id, fallbackToAppPage = true)
        }
        if (first && caller && phase == "ringing") prepareOutgoingAvatar(snapshot)
        if (telecomJob == null) addTelecom(snapshot, !caller)
        if (control != null) publishCall()
        if ((snapshot.optString("state") != "ringing" || (business() && caller)) && (caller || accepted == config.optString("deviceId"))) connectMedia(snapshot)
    }

    private fun addTelecom(snapshot: JSONObject, incoming: Boolean) {
        val id = snapshot.optString("callId")
        val run = generation
        val ready = CompletableDeferred<CallControlScope?>()
        val previousCleanup = telecomCleanup
        telecomReady = ready
        fun ownsCall() = generation == run && current?.optString("callId") == id && !terminal.contains(id)
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                previousCleanup?.join()
                if (!ownsCall()) return@launch
                val attrs = CallAttributesCompat(snapshot.optString(if (incoming) "callerDisplayName" else "calleeDisplayName", "Nuwax"), Uri.parse("sip:" + snapshot.getString("callId")),
                    if (incoming) CallAttributesCompat.DIRECTION_INCOMING else CallAttributesCompat.DIRECTION_OUTGOING,
                    if (snapshot.optString("mediaType") == "video") CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL)
                calls!!.addCall(attrs,
                    onAnswer = { type -> if (ownsCall()) act("accept", if (type == CallAttributesCompat.CALL_TYPE_VIDEO_CALL) "video" else "audio") },
                    onDisconnect = { _ -> if (ownsCall()) act(if (current?.optString("state") == "ringing") (if (incoming) "reject" else "cancel") else "end") },
                    onSetActive = {
                        withContext(Dispatchers.Main.immediate) {
                            if (ownsCall()) {
                                val wasPaused = microphonePaused
                                microphonePaused = false
                                updateMicrophone("telecom_active", replacePending = wasPaused)
                            }
                            Unit
                        }
                    },
                    onSetInactive = {
                        withContext(Dispatchers.Main.immediate) {
                            if (ownsCall()) {
                                microphonePaused = true
                                updateMicrophone("telecom_inactive", replacePending = true)?.join()
                            }
                            Unit
                        }
                    }) {
                    val owner = this
                    ready.complete(owner)
                    // An invitation may end while Telecom is still creating its session.
                    // finish() waits for this scope and disconnects it before cancelling addCall.
                    if (!ownsCall()) return@addCall
                    control = owner
                    trace("telecom call registered")
                    // Telecom must own the call before asking for background phone-call execution.
                    if (incoming && ownsCall()) requestBackgroundCallUi(id)
                    publishCall()
                    launch {
                        isMuted.collect { muted ->
                            if (control === owner && ownsCall() && systemMicrophoneMuted != muted) {
                                systemMicrophoneMuted = muted
                                updateMicrophone(if (muted) "system_muted" else "system_unmuted", replacePending = true)
                            }
                        }
                    }
                    // Core-Telecom 1.0 delivers each endpoint event to just one collector.
                    launch { availableEndpoints.collect { if (control === owner) availableCallEndpoints.value = it } }
                    launch {
                        currentCallEndpoint.collect { endpoint ->
                            if (control === owner) {
                                speaker = endpoint.type == CallEndpointCompat.TYPE_SPEAKER
                                onEarpiece = endpoint.type == CallEndpointCompat.TYPE_EARPIECE
                                currentEndpointType.value = endpoint.type
                                if (!defaultAudioRoutePending) emitAudioOutput()
                                updateProximity()
                            }
                        }
                    }
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) {
                trace("telecom call failed")
                if (ownsCall()) { emit("error", "code", "CALL_SYSTEM_UNAVAILABLE"); finish("systemFailed") }
            } finally { if (!ready.isCompleted) ready.complete(null) }
        }
        telecomJob = job
        job.start()
    }

    private suspend fun act(action: String, answerMediaType: String = "audio") {
        val call = current ?: return
        if (call.optString("scene") == "meeting") {
            if (action == "accept") emitMeeting("accept", call)
            else if (action in listOf("reject", "end", "cancel")) emitMeeting("reject", call)
            closeMeeting()
            return
        }
        val run = generation
        val token = config.optString("accessToken")
        val id = call.optString("callId")
        if (business()) { businessAction(action, answerMediaType); return }
        if (action in listOf("end", "cancel", "reject")) {
            finish(VoipCallPolicy.endReason(call.optString("state"), call.optString("calleeId") == config.optString("userId")))
            return
        }
        if (action == "accept" && !microphonePermission()) { emit("error", "code", "CALL_PERMISSION_REQUIRED"); return }
        try {
            val result = api("/$id/actions", JSONObject().put("action", action).put("actionId", UUID.randomUUID().toString()).put("answerMediaType", answerMediaType))
            if (current?.optString("callId") == id) adopt(result)
        } catch (_: Exception) {
            if (run != generation || token != config.optString("accessToken") || current?.optString("callId") != id) return
            if (action != "ready") finish("failed")
            emit("error", "code", "CALL_ACTION_FAILED")
        }
    }
    // Use the user-granted overlay permission to try the native incoming Activity.
    // One-to-one calls reach this after Telecom registers them. Meetings reach it after validation.
    // Keep the notification as a fallback when the Activity cannot open.
    private fun requestBackgroundCallUi(id: String) {
        val ctx = context ?: return
        val call = current ?: return
        if (!business()) { trace("background call activity skipped: not a business call"); return }
        if (call.optString("callId") != id) { trace("background call activity skipped: call changed"); return }
        if (!isRingingIncoming(call)) { trace("background call activity skipped: not an incoming ringing call"); return }
        if (call.optLong("expiresAt") <= System.currentTimeMillis()) { trace("background call activity skipped: invitation expired"); return }
        if (callUiVisible(id)) { trace("background call activity skipped: call UI already visible"); return }
        if (incomingUiWait != null) { trace("background call activity skipped: request pending"); return }
        // The ringing screen can show either media type over keyguard. The activity handles unlock on answer.
        if (!VoipCallPolicy.shouldOpenBackgroundCallUi(call.optString("mediaType"))) {
            trace("background call activity skipped: unsupported media type")
            return
        }
        if (!Settings.canDrawOverlays(ctx)) {
            trace("background call activity skipped: overlay unavailable")
            return
        }
        val manager = ctx.getSystemService(NotificationManager::class.java)
        if (runCatching { ensureNotificationChannels(ctx) }.isFailure) {
            trace("background call activity skipped: notification channel setup failed")
            return
        }
        val channel = VoipNotificationChannels.incoming(manager)
        if (channel == null) {
            trace("background call activity skipped: notification channel missing")
            return
        }
        if (!manager.areNotificationsEnabled()) {
            trace("background call activity skipped: notifications disabled")
            return
        }
        if (channel.importance < NotificationManager.IMPORTANCE_HIGH) {
            trace("background call activity skipped: notification channel importance below high")
            return
        }
        if (manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) {
            trace("background call activity skipped: interruption filter active or unknown")
            return
        }
        val locked = ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        if (!vendorAllowsCallUi(ctx, locked)) {
            trace("background call activity skipped: vendor presentation denied")
            return
        }
        trace(if (locked) "locked call activity requested" else "unlocked incoming call activity requested")
        requestIncomingCallUi(id)
    }

    private fun callUiVisible(id: String) = nativeUiId == id || (!hidden && appCallUiId == id)

    private fun updateProximity() {
        val call = current
        val phase = call?.optString("state")
        val shouldMonitor = call != null && onEarpiece && callUiVisible(call.optString("callId")) &&
            call.optString("mediaType") == "audio" && (phase == "connecting" || phase == "active")
        if (!shouldMonitor) {
            val lock = proximityLock
            proximityLock = null
            if (lock?.isHeld == true) lock.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
            return
        }
        if (proximityLock?.isHeld == true) return
        val power = context?.getSystemService(PowerManager::class.java) ?: return
        if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
        try {
            val lock = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "Nuwax:VoipProximity")
            lock.acquire()
            proximityLock = lock
        } catch (_: SecurityException) {
            trace("proximity wake lock unavailable")
        }
    }

    private fun isRingingIncoming(call: JSONObject) =
        call.optString("state") == "ringing" && call.optString("calleeId") == config.optString("userId")

    private fun updatePresentedIncoming(id: String) {
        val call = current ?: return
        if (call.optString("callId") == id && callUiVisible(id) && isRingingIncoming(call) && hasSystemCall()) publishCall()
    }

    private fun requestIncomingCallUi(id: String, fallbackToAppPage: Boolean = false) {
        val ctx = context ?: return
        if (callUiVisible(id) || incomingUiWait != null) return
        try {
            ctx.startActivity(VoipIncomingActivity.intent(ctx, id))
        } catch (ex: RuntimeException) {
            trace("incoming call activity declined: " + ex.javaClass.simpleName)
            if (!fallbackToAppPage) {
                publishCall(forceBanner = true)
                return
            }
        }
        // startActivity can return without showing anything. Leave enough time for the
        // Activity to resume while keeping enough time to post the fallback notification.
        incomingUiWait = scope.launch {
            delay(750)
            val ringing = current
            if (fallbackToAppPage && !hidden && ringing?.optString("callId") == id &&
                isRingingIncoming(ringing) && !callUiVisible(id)) {
                emit("openPage")
                delay(500)
            }
            incomingUiWait = null
            val call = current
            if (call?.optString("callId") == id && isRingingIncoming(call) && hasSystemCall()) {
                val visible = callUiVisible(id)
                trace(if (visible) "incoming call UI visible after activity request" else "incoming call UI not visible after activity request")
                publishCall(forceBanner = !visible)
            }
        }
    }

    private fun clearIncomingUiWait() {
        incomingUiWait?.cancel()
        incomingUiWait = null
    }

    private fun publishCall(forceBanner: Boolean = false) {
        val ctx = context ?: return
        val call = current ?: return
        val id = call.optString("callId")
        val incoming = isRingingIncoming(call)
        if (!incoming) VoipCallService.stopIncomingRingtone()
        val visible = incoming && callUiVisible(id)
        if (incoming && !visible && notificationDiagCallId != id) {
            notificationDiagCallId = id
            diagnostic("presentation", "notification_only", "none", "snapshot")
        }
        if (incoming && incomingUiWait != null && !visible) return
        clearIncomingUiWait()
        if (!incomingNotifications.publish(id, incoming, visible)) return
        val avatarJob = incomingAvatarJob
        if (incoming && !visible && avatarJob?.isActive == true) {
            // Start the fallback alert within Telecom's five-second window.
            // A second post just for the avatar can interrupt the system ringtone.
            val run = generation
            scope.launch {
                withTimeoutOrNull(1_800L) { avatarJob.join() }
                val active = current ?: return@launch
                if (run == generation && active.optString("callId") == id && isRingingIncoming(active) &&
                    incomingNotifications.hasUnpresentedAlert(id)) postCallNotification(ctx, id, incoming, visible, forceBanner)
            }
            return
        }
        postCallNotification(ctx, id, incoming, visible, forceBanner)
    }

    private fun postCallNotification(ctx: Context, id: String, incoming: Boolean, visible: Boolean, forceBanner: Boolean) {
        if (incoming && !visible && (forceBanner || Build.VERSION.SDK_INT >= 31)) {
            // Telecom requires a CallStyle notification within five seconds. The phoneCall
            // service can post that style even when the banner has no full-screen intent.
            // 会议邀请也走服务：standalone 通知渠道在震动模式下只会震一次，无法持续震动。
            try {
                VoipCallService.show(ctx, id, forceBanner)
                return
            } catch (_: RuntimeException) {
                trace("incoming call foreground service unavailable")
            }
            postStandaloneIncomingNotification(ctx, forceBanner)
            return
        }
        try { VoipCallService.show(ctx, id) }
        catch (_: IllegalStateException) {
            // Core-Telecom on Android 14+ can keep a notified call alive via its own
            // foreground delegation. Do not lose the invitation if an OEM denies our FGS.
            try { NotificationManagerCompat.from(ctx).notify(9090, notification(ctx)); trace("call notification posted without own service") }
            catch (_: Exception) { incomingNotifications.reset(); trace("call notification failed") }
        }
        catch (_: Exception) { incomingNotifications.reset(); trace("call service failed") }
    }

    private fun postStandaloneIncomingNotification(ctx: Context, forceBanner: Boolean) {
        try {
            val manager = NotificationManagerCompat.from(ctx)
            val alert = notification(ctx, forceBanner = forceBanner)
            try { manager.notify(9090, alert) }
            catch (ex: IllegalArgumentException) {
                if (alert.fullScreenIntent == null) throw ex
                manager.notify(9090, notification(ctx, forceBanner = true))
            }
            trace("incoming call notification posted")
        } catch (_: Exception) {
            incomingNotifications.reset()
            trace("incoming call notification failed")
        }
    }

    internal fun onCallForegroundNotificationFailed(ctx: Context, id: String) {
        val call = current ?: return
        if (call.optString("callId") == id && isRingingIncoming(call) && !callUiVisible(id)) {
            postStandaloneIncomingNotification(ctx, forceBanner = true)
        }
    }
    internal fun hasSystemCall() = current != null && (control != null || current?.optString("scene") == "meeting")
    private fun microphonePermission() = context?.let {
        ContextCompat.checkSelfPermission(it, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    } == true
    private fun cameraPermission() = context?.let {
        ContextCompat.checkSelfPermission(it, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
    } == true

    private fun connectMedia(snapshot: JSONObject) {
        val id = snapshot.optString("callId")
        if (mediaId == id) return
        mediaId = id; connected = false; peerReady = false; readySent = false
        val defaultEndpoint = if (snapshot.optString("mediaType") == "video") {
            CallEndpointCompat.TYPE_SPEAKER
        } else {
            CallEndpointCompat.TYPE_EARPIECE
        }
        defaultAudioRoutePending = !audioRouteChosen
        if (defaultAudioRoutePending) emit("audioRoutePending", "enabled", true)
        remoteLeftJob?.cancel(); remoteLeftJob = null; everHadRemote = false
        val run = generation
        mediaJob = scope.launch {
            try {
                if (snapshot.optString("mediaType") != "video") camera = false
                val c = withTimeout(5000) {
                    while (control == null) delay(50)
                    control!!
                }
                val result = if (snapshot.optString("calleeId") == config.optString("userId")) c.answer(if (camera) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL) else c.setActive()
                check(result is CallControlResult.Success)
                if (defaultAudioRoutePending) {
                    launch {
                        try {
                            selectDefaultAudioRoute(c, defaultEndpoint)
                            // Telecom can publish its initial route shortly after activation succeeds.
                            delay(300)
                            selectDefaultAudioRoute(c, defaultEndpoint)
                        }
                        catch (cancelled: CancellationException) { throw cancelled }
                        catch (_: Exception) { trace("default audio route unavailable") }
                        finally {
                            if (run == generation && current?.optString("callId") == id && control === c) {
                                defaultAudioRoutePending = false
                                emitAudioOutput()
                                emit("audioRoutePending", "enabled", false)
                            }
                        }
                    }
                }
                val credentials = if (business()) businessCredentials(snapshot) else api("/$id/credentials", JSONObject())
                val signal = credentials.getString("serverUrl")
                check(signal.startsWith("wss://") || (config.optBoolean("development") && signal.startsWith("ws://")))
                if (run != generation || current?.optString("callId") != id || terminal.contains(id)) return@launch
                val next = LiveKit.create(context!!, overrides = LiveKitOverrides(audioOptions = AudioOptions(
                    audioHandler = NoAudioHandler(), disableAudioPrewarming = true, disableCommunicationModeWorkaround = true)))
                room = next
                launch {
                    next.events.collect { event ->
                        if (room !== next) return@collect
                        when (event) {
                            is RoomEvent.TrackSubscribed -> {
                                if (event.track.kind == Track.Kind.AUDIO && (!business() || isCallPeer(event.participant.identity?.value))) markPeerReady()
                                refreshViews()
                            }
                            is RoomEvent.TrackPublished -> {
                                if (event.participant === next.localParticipant && event.publication.source == Track.Source.MICROPHONE &&
                                    !wantsMicrophone()) updateMicrophone("mute_published_track")
                            }
                            is RoomEvent.TrackUnpublished -> {
                                if (event.participant === next.localParticipant && event.publication.source == Track.Source.MICROPHONE &&
                                    microphoneTrackReady && !hasMicrophoneTrack(next)) {
                                    microphoneTrackReady = false
                                    diagnostic("microphone", "track_lost")
                                    updateMicrophone("republish")
                                }
                                refreshViews()
                            }
                            is RoomEvent.TrackUnsubscribed, is RoomEvent.TrackMuted, is RoomEvent.TrackUnmuted -> refreshViews()
                            is RoomEvent.ParticipantConnected -> { observeRemotePresence(next, id, run); refreshViews(); announceMediaReady() }
                            is RoomEvent.DataReceived -> {
                                if (event.topic == VoipCallPolicy.HANGUP_TOPIC && business() && current?.optString("callId") == id &&
                                    VoipCallPolicy.isPeerHangup(event.topic, event.data, id, isCallPeer(event.participant?.identity?.value))) {
                                    finish("remoteEnded", notifyRemote = false)
                                    return@collect
                                }
                                if (event.participant != null && event.topic == "nuwax.voip.media-ready.v1" && event.data.size <= 256) {
                                    val payload = runCatching { JSONObject(String(event.data, Charsets.UTF_8)) }.getOrNull()
                                    if (payload?.optInt("v") == 1 && payload.optString("type") == "ready" && payload.optString("callId") == id &&
                                        (!business() || isCallPeer(event.participant?.identity?.value))) {
                                        setMediaIssue("peerMicIssue", payload.optString("micIssue"))
                                        setMediaIssue("peerCameraIssue", payload.optString("cameraIssue"))
                                        markPeerReady()
                                    }
                                }
                            }
                            is RoomEvent.Connected -> {
                                // connect() can return before the room is ready to publish.
                                if (connected && wantsMicrophone() && !microphoneTrackReady) {
                                    updateMicrophone("room_connected")
                                }
                            }
                            is RoomEvent.Reconnecting -> {
                                reconnecting = true
                                if (wantsMicrophone()) cancelMicrophoneUpdate()
                                emit("reconnecting"); observeRemotePresence(next, id, run)
                            }
                            is RoomEvent.Reconnected -> {
                                reconnecting = false
                                emit("connected"); refreshViews(); observeRemotePresence(next, id, run); announceMediaReady()
                                updateMicrophone("reconnected", settleMs = 750)
                            }
                            is RoomEvent.ParticipantDisconnected -> { refreshViews(); observeRemotePresence(next, id, run) }
                            is RoomEvent.Disconnected -> if (!terminal.contains(id)) {
                                finish(if (current?.optString("state") == "active") "disconnected" else "mediaFailed")
                            }
                            else -> {}
                        }
                    }
                }
                next.connect(credentials.getString("serverUrl"), credentials.getString("participantToken"))
                if (room !== next || run != generation || terminal.contains(id)) { next.release(); return@launch }
                observeRemotePresence(next, id, run)
                connected = true; emit("connected"); refreshViews(); announceMediaReady()
                updateMicrophone("joined")
                launch {
                    if (run == generation && room === next && !terminal.contains(id) && camera && cameraVisible()) setCamera(true)
                }
                if (business()) mediaJoined()
                if (room !== next || run != generation || current?.optString("callId") != id) return@launch
                maybeReady()
                context?.let { VoipCallService.show(it, id) }
            } catch (error: Exception) {
                if (run == generation && !terminal.contains(id)) {
                    trace("media connection failed error=${error.javaClass.simpleName}")
                    finish("mediaFailed")
                }
            }
        }
    }
    private fun isCallPeer(identity: String?): Boolean {
        val call = current ?: return false
        val localId = config.optString("userId")
        val peerId = call.optString(if (call.optString("callerId") == localId) "calleeId" else "callerId")
        val parts = identity?.split(':') ?: return false
        return peerId.isNotEmpty() && parts.size == 3 && parts[1] == peerId
    }
    private fun markPeerReady() {
        if (peerReady) return
        peerReady = true; emit("peerMediaReady"); maybeReady()
    }
    private fun observeRemotePresence(target: Room, id: String, run: Int) {
        if (!business() || room !== target || run != generation || current?.optString("callId") != id) return
        if (target.remoteParticipants.values.any { isCallPeer(it.identity?.value) }) {
            everHadRemote = true; remoteLeftJob?.cancel(); remoteLeftJob = null
            markPeerReady()
            return
        }
        if (!everHadRemote || remoteLeftJob != null) return
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                while (room === target && run == generation && current?.optString("callId") == id) {
                    delay(VoipCallPolicy.REMOTE_LEFT_GRACE_MS)
                    if (target.remoteParticipants.values.any { isCallPeer(it.identity?.value) }) return@launch
                    val recovering = reconnecting || target.state == Room.State.RECONNECTING
                    if (VoipCallPolicy.shouldFinishRemoteLeft(everHadRemote, 0, recovering, true)) {
                        finish("remoteEnded", false); return@launch
                    }
                }
            } finally { if (remoteLeftJob === coroutineContext[Job]) remoteLeftJob = null }
        }
        remoteLeftJob = job; job.start()
    }
    /**
     * 对端进房同样算媒体就绪（与 PC 侧 remoteCount > 0 对齐）：智能体不发三端私有的
     * media-ready 包，TTS 音频也要等开口才订阅得到，只认 peerReady 会让界面一直停在「连接中」。
     */
    private fun maybeReady() { if (connected && peerReady && !readySent) {
        readySent = true; val id = current?.optString("callId"); val run = generation
        val call = current
        if (call != null && call.optString("mediaType") == "audio" && call.optString("scene") != "meeting") {
            vibrateOnVoiceCallConnected()
        }
        scope.launch { if (run == generation && current?.optString("callId") == id) act("ready") }
    } }

    private fun vibrateOnVoiceCallConnected() {
        val ctx = context ?: return
        runCatching {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                ctx.getSystemService(VibratorManager::class.java)?.defaultVibrator
            } else {
                ctx.getSystemService(Vibrator::class.java)
            }
            val attributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            vibrator?.vibrate(VibrationEffect.createOneShot(60, VibrationEffect.DEFAULT_AMPLITUDE), attributes)
        }
    }
    private fun announceMediaReady() {
        val target = room ?: return; val id = current?.optString("callId") ?: return; val run = generation
        if (!connected) return
        val data = JSONObject().put("v", 1).put("type", "ready").put("callId", id)
            .put("micIssue", mediaIssues["localMicIssue"].orEmpty()).put("cameraIssue", mediaIssues["localCameraIssue"].orEmpty())
            .toString().toByteArray(Charsets.UTF_8)
        scope.launch {
            if (run == generation && room === target && current?.optString("callId") == id) {
                try { target.localParticipant.publishData(data, topic = "nuwax.voip.media-ready.v1") }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { /* Audio subscription remains compatible with older peers. */ }
            }
        }
    }
    private fun setMediaIssue(device: String, value: String) {
        val issue = if (value in listOf("missing", "denied", "unreadable", "failed")) value else ""
        if (mediaIssues[device].orEmpty() == issue) return
        if (issue.isEmpty()) mediaIssues.remove(device) else mediaIssues[device] = issue
        emit(device, "code", issue)
    }
    private suspend fun captureIssue(feature: String, operation: suspend () -> Boolean): String {
        return try {
            if (operation()) ""
            else if (context?.packageManager?.hasSystemFeature(feature) == false) "missing" else "failed"
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            trace("capture failed feature=$feature error=${error.javaClass.simpleName}")
            if (error is SecurityException) "denied" else "failed"
        }
    }
    private fun wantsMicrophone() = microphoneRequested && !microphonePaused && !systemMicrophoneMuted

    private fun hasMicrophoneTrack(target: Room): Boolean {
        val publication = target.localParticipant.getTrackPublication(Track.Source.MICROPHONE) ?: return false
        return publication.track != null && !publication.muted
    }

    private fun cancelMicrophoneUpdate() {
        microphoneJob?.cancel()
        microphoneJob = null
    }

    private fun updateMicrophone(source: String, replacePending: Boolean = false, settleMs: Long = 0): Job? {
        val id = current?.optString("callId") ?: return null
        if (terminal.contains(id)) return null
        val enabled = wantsMicrophone()
        if (!replacePending && microphoneJob?.isActive == true) return microphoneJob
        cancelMicrophoneUpdate()
        diagnostic("microphone", source)
        val target = room
        if (target == null || !connected) {
            microphone = enabled
            emit("microphone", "enabled", enabled)
            return null
        }
        if (enabled && (reconnecting || target.state != Room.State.CONNECTED)) return null
        if (enabled) {
            // Keep the mute action available while opening the microphone.
            microphone = true
            emit("microphone", "enabled", true)
        } else microphoneTrackReady = false
        val run = generation
        val job = scope.launch(start = CoroutineStart.LAZY) {
            microphoneLock.withLock {
                fun ownsRoom() = run == generation && room === target && current?.optString("callId") == id && !terminal.contains(id)
                if (enabled && settleMs > 0) delay(settleMs)
                if (!ownsRoom()) return@withLock
                if (!enabled) {
                    val issue = captureIssue(PackageManager.FEATURE_MICROPHONE) {
                        !hasMicrophoneTrack(target) || target.localParticipant.setMicrophoneEnabled(false)
                    }
                    coroutineContext.ensureActive()
                    if (!ownsRoom()) return@withLock
                    diagnostic("microphone", if (issue.isEmpty()) "disabled" else "disable_failed")
                    if (issue.isNotEmpty()) emit("error", "code", "CALL_MEDIA_FAILED")
                    else microphone = false
                    if (!microphoneRequested) {
                        setMediaIssue("localMicIssue", "")
                        announceMediaReady()
                    }
                    emit("microphone", "enabled", microphone)
                    return@withLock
                }
                var issue = "failed"
                for ((index, backoff) in listOf(0L, 500L, 1_500L).withIndex()) {
                    if (backoff > 0) delay(backoff)
                    if (!ownsRoom() || !wantsMicrophone() || reconnecting || target.state != Room.State.CONNECTED) return@withLock
                    val attempt = index + 1L
                    issue = if (!microphonePermission()) {
                        diagnostic("microphone", "permission_denied", value = attempt)
                        "denied"
                    } else if (hasMicrophoneTrack(target)) {
                        diagnostic("microphone", "track_present", value = attempt)
                        ""
                    } else enableMicrophone(target, id, attempt)
                    coroutineContext.ensureActive()
                    if (!ownsRoom()) return@withLock
                    if (issue != "failed") break
                }
                if (!ownsRoom() || !wantsMicrophone() || reconnecting || target.state != Room.State.CONNECTED) return@withLock
                microphone = issue.isEmpty()
                microphoneTrackReady = microphone
                diagnostic("microphone", if (microphone) "ready" else "unavailable")
                setMediaIssue("localMicIssue", issue)
                announceMediaReady()
                emit("microphone", "enabled", microphone)
            }
        }
        microphoneJob = job
        job.start()
        return job
    }

    private suspend fun enableMicrophone(target: Room, id: String, attempt: Long): String {
        diagnostic("microphone", "enable_attempt", value = attempt)
        // Android 14+ needs the microphone foreground-service type before capture.
        var foregroundTimedOut = false
        val foregroundIssue = captureIssue(PackageManager.FEATURE_MICROPHONE) {
            foregroundTimedOut = withTimeoutOrNull(5_000) {
                while (!VoipCallService.setCapture(id, microphone = true)) delay(50)
                true
            } == null
            !foregroundTimedOut
        }
        currentCoroutineContext().ensureActive()
        if (foregroundIssue.isNotEmpty()) {
            val result = when {
                foregroundTimedOut -> "foreground_timeout"
                foregroundIssue == "denied" -> "foreground_denied"
                else -> "foreground_failed"
            }
            diagnostic("microphone", result, value = attempt)
            return if (foregroundIssue == "denied" && microphonePermission()) "failed" else foregroundIssue
        }
        diagnostic("microphone", "foreground_ready", value = attempt)
        val sdkIssue = captureIssue(PackageManager.FEATURE_MICROPHONE) { target.localParticipant.setMicrophoneEnabled(true) }
        currentCoroutineContext().ensureActive()
        val sdkResult = when (sdkIssue) {
            "" -> "sdk_enabled"
            "denied" -> "sdk_denied"
            "missing" -> "sdk_device_missing"
            else -> "sdk_failed"
        }
        diagnostic("microphone", sdkResult, value = attempt)
        if (sdkIssue.isNotEmpty()) return sdkIssue
        val published = hasMicrophoneTrack(target)
        diagnostic("microphone", if (published) "track_published" else "track_missing", value = attempt)
        return if (published) "" else "failed"
    }
    private suspend fun setCamera(enabled: Boolean) {
        if (current?.optString("mediaType") != "video") return
        val target = room; val id = current?.optString("callId") ?: return; val run = generation
        val capture = enabled && cameraVisible()
        val issue = if (enabled && !cameraPermission()) "denied"
        else if (target != null) captureIssue(PackageManager.FEATURE_CAMERA_ANY) {
            if (capture) withTimeoutOrNull(5000) {
                while (!VoipCallService.setCapture(id, camera = true)) delay(50)
                true
            } == true && target.localParticipant.setCameraEnabled(true)
            else {
                val updated = target.localParticipant.setCameraEnabled(false)
                if (run == generation && room === target) VoipCallService.setCapture(id, camera = false)
                updated
            }
        } else ""
        if (run != generation || current?.optString("callId") != id || room !== target) return
        if (issue.isEmpty() || enabled) camera = enabled && issue.isEmpty()
        else emit("error", "code", "CALL_MEDIA_FAILED")
        if (capture && issue.isNotEmpty()) runCatching { VoipCallService.setCapture(id, camera = false) }
        if (enabled) { setMediaIssue("localCameraIssue", issue); announceMediaReady() }
        refreshViews(); emit("camera", "enabled", camera)
    }

    private suspend fun switchCamera() {
        if (!camera || !cameraVisible() || switchingCameraTrack != null) return
        val target = room ?: return
        val publication = target.localParticipant.getTrackPublication(Track.Source.CAMERA) ?: return
        val track = publication.track as? LocalVideoTrack ?: return
        if (publication.muted) return
        val next = if (track.options.position == CameraPosition.FRONT) CameraPosition.BACK else CameraPosition.FRONT
        switchingCameraTrack = track
        emit("cameraSwitching", "enabled", true)
        try {
            track.switchCamera(position = next)
            // LiveKit updates the track options after the new camera starts sending frames.
            val switched = withTimeoutOrNull(5000) {
                while (room === target && camera && cameraVisible() && !publication.muted && track.options.position != next) {
                    delay(50)
                }
                track.options.position == next
            }
            if (switched != true && room === target && camera && cameraVisible() && !publication.muted) {
                emit("error", "code", "CALL_MEDIA_FAILED")
            }
        } finally {
            if (switchingCameraTrack === track) {
                switchingCameraTrack = null
                if (room === target) refreshViews()
                emit("cameraSwitching", "enabled", false)
            }
        }
    }
    private fun audioOutputKind(): String = when (currentEndpointType.value) {
        CallEndpointCompat.TYPE_EARPIECE -> "earpiece"
        CallEndpointCompat.TYPE_SPEAKER -> "speaker"
        CallEndpointCompat.TYPE_BLUETOOTH -> "bluetooth"
        CallEndpointCompat.TYPE_WIRED_HEADSET -> "headset"
        else -> ""
    }
    private fun emitAudioOutput() {
        emit("speaker", "enabled", speaker)
        emit("audioRoute", "selected", audioOutputKind())
    }
    private suspend fun setSpeaker(enabled: Boolean) {
        setAudioRoute(if (enabled) "speaker" else "earpiece")
    }
    private suspend fun setAudioRoute(route: String) {
        val c = control ?: return
        val type = when (route) { "speaker" -> CallEndpointCompat.TYPE_SPEAKER; "earpiece" -> CallEndpointCompat.TYPE_EARPIECE; "bluetooth" -> CallEndpointCompat.TYPE_BLUETOOTH; "wired" -> CallEndpointCompat.TYPE_WIRED_HEADSET; else -> return }
        audioRouteChosen = true
        val endpoints = withTimeoutOrNull(1000) { availableCallEndpoints.first { it.isNotEmpty() } } ?: return
        if (control !== c) return
        val endpoint = endpoints.firstOrNull { it.type == type }
        if (endpoint == null) emit("error", "code", "CALL_AUDIO_ROUTE_UNAVAILABLE") else c.requestEndpointChange(endpoint)
    }

    private suspend fun selectDefaultAudioRoute(c: CallControlScope, targetType: Int) {
        if (control !== c || audioRouteChosen) return
        withTimeoutOrNull(1000) {
            currentEndpointType.first { it != null }
            availableCallEndpoints.first { it.isNotEmpty() }
        } ?: return
        if (control !== c || audioRouteChosen) return
        val selected = currentEndpointType.value
        // Keep the system's active headset or Bluetooth route.
        if (selected == targetType || (selected != CallEndpointCompat.TYPE_SPEAKER && selected != CallEndpointCompat.TYPE_EARPIECE)) return
        val endpoint = availableCallEndpoints.value.firstOrNull { it.type == targetType } ?: return
        if (c.requestEndpointChange(endpoint) !is CallControlResult.Success) {
            trace("default audio route unavailable")
            return
        }
        // The request can succeed before Telecom reports where audio is playing.
        withTimeoutOrNull(1000) { currentEndpointType.first { it != null && it != selected } }
    }

    @JvmStatic fun createVideoView(ctx: Context, local: Boolean): FrameLayout {
        val view = FrameLayout(ctx); view.setBackgroundColor(android.graphics.Color.BLACK)
        views[view] = if (local) "local" else "remote"; scope.launch { refreshViews() }; return view
    }
    internal fun swapVideoViews(primary: FrameLayout, preview: FrameLayout, localPrimary: Boolean) {
        if (!views.containsKey(primary) || !views.containsKey(preview)) return
        views[primary] = if (localPrimary) "local" else "remote"
        views[preview] = if (localPrimary) "remote" else "local"
        refreshViews()
    }
    @JvmStatic fun releaseVideoView(view: FrameLayout) {
        val renderer = renderers.remove(view) ?: view.getChildAt(0) as? TextureViewRenderer
        if (renderer != null) {
            bindings.remove(view)?.removeRenderer(renderer)
            view.removeView(renderer)
            renderer.release()
        }
        views.remove(view)
        view.removeAllViews()
    }

    internal fun freezeVideoForExit(view: FrameLayout) {
        if (view.visibility != View.VISIBLE) return
        val renderer = renderers.remove(view) ?: return
        views.remove(view)
        bindings.remove(view)?.removeRenderer(renderer)
        // The page owns the last frame until its native view is disposed.
        if (!renderer.isAvailable || renderer.width <= 0 || renderer.height <= 0) return
        val width = minOf(renderer.width, 540)
        val height = (renderer.height.toFloat() * width / renderer.width).roundToInt().coerceAtLeast(1)
        val frame = runCatching { renderer.getBitmap(width, height) }.getOrNull() ?: return
        view.addView(ImageView(view.context).apply {
            scaleType = ImageView.ScaleType.FIT_XY
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            setImageBitmap(frame)
        }, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }
    private fun refreshViews(deferRemoteVideoLoss: Boolean = true) {
        val r = room ?: return
        val localTrack = if (camera && cameraVisible()) {
            r.localParticipant.getTrackPublication(Track.Source.CAMERA)?.takeUnless { it.muted }?.track as? LocalVideoTrack
        } else null
        val remoteTrack = r.remoteParticipants.values.firstNotNullOfOrNull { participant ->
            participant.getTrackPublication(Track.Source.CAMERA)?.takeUnless { it.muted }?.track as? VideoTrack
        }
        val hasRemoteFrame = remoteVideo && views.any { (host, kind) ->
            kind == "remote" && host.isShown && renderers[host]?.isAvailable == true
        }
        // Track removal can arrive before the participant leaves, and renegotiation can drop it
        // for a moment. Keep the last frame during that interval and while the room confirms a
        // departure. ★不能以「renderer 已有可用帧」为前提：重协商刚开始时 renderer 往往还没
        // 出过帧，条件不成立就会立刻把 remoteVideo 置 false → uvue 卸载原生视频视图 →
        // dispose renderer；轨道回来后重建再等首帧，用户看到的就是「通话界面间歇性黑屏」。
        val holdRemoteFrame = remoteTrack == null && remoteVideo &&
            (r.remoteParticipants.isEmpty() || deferRemoteVideoLoss)
        if (holdRemoteFrame && r.remoteParticipants.isNotEmpty()) {
            if (remoteVideoLossJob == null) remoteVideoLossJob = scope.launch {
                delay(REMOTE_VIDEO_LOSS_MS)
                remoteVideoLossJob = null
                if (room === r) refreshViews(deferRemoteVideoLoss = false)
            }
        } else {
            remoteVideoLossJob?.cancel()
            remoteVideoLossJob = null
        }
        val remoteVideoOn = remoteTrack != null || holdRemoteFrame
        if (remoteVideo != remoteVideoOn) {
            trace("remoteVideo $remoteVideo -> $remoteVideoOn track=${if (remoteTrack != null) 1 else 0} hold=${if (holdRemoteFrame) 1 else 0} frame=${if (hasRemoteFrame) 1 else 0}")
            remoteVideo = remoteVideoOn
            emit("remoteVideo", "enabled", remoteVideoOn)
        }
        for ((host, kind) in views) {
            val track = if (kind == "local") localTrack else remoteTrack
            if (track == null) {
                if (kind == "remote") {
                    renderers[host]?.let { bindings.remove(host)?.removeRenderer(it) }
                    continue
                }
                renderers.remove(host)?.let { renderer ->
                    bindings.remove(host)?.removeRenderer(renderer)
                    host.removeView(renderer)
                    renderer.release()
                }
                continue
            }
            val renderer = renderers.getOrPut(host) {
                TextureViewRenderer(host.context).also { r.initVideoRenderer(it); host.addView(it, FrameLayout.LayoutParams(-1, -1)) }
            }
            renderer.setMirror(kind == "local" && localTrack?.options?.position == CameraPosition.FRONT)
            if (bindings[host] !== track) {
                bindings.remove(host)?.removeRenderer(renderer)
                renderer.clearImage()
                track.addRenderer(renderer)
                bindings[host] = track
            }
        }
    }
    private fun releaseMedia(hangup: ByteArray?) {
        cancelMicrophoneUpdate()
        microphoneTrackReady = false
        cancelCameraHandoff()
        remoteLeftJob?.cancel(); remoteLeftJob = null; everHadRemote = false
        remoteVideoLossJob?.cancel(); remoteVideoLossJob = null
        reconnecting = false
        val old = room; room = null
        remoteVideo = false
        switchingCameraTrack = null
        for ((host, renderer) in renderers) {
            bindings[host]?.removeRenderer(renderer)
            host.removeView(renderer)
            renderer.release()
        }
        renderers.clear(); bindings.clear(); connected = false; peerReady = false
        if (old == null) return
        if (hangup == null) { old.release(); return }
        // 只在旧房间发送，独立于即将取消的 mediaJob。发送失败时仍由对端的离房保护兜底。
        scope.launch {
            try {
                withTimeoutOrNull(200) {
                    old.localParticipant.publishData(hangup, DataPublishReliability.RELIABLE, VoipCallPolicy.HANGUP_TOPIC)
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { trace("hangup data unavailable") }
            finally { old.release() }
        }
    }
    private fun finish(reason: String = "", notifyRemote: Boolean = true, hangup: ByteArray? = null) {
        val id = current?.optString("callId") ?: ""
        if (id.isNotEmpty()) {
            if (!terminal.add(id)) return
            if (terminal.size > 128) terminal.remove(terminal.first())
        }
        stopOutgoingRingback(id)
        if (notifyRemote && reason.isNotEmpty() && reason != "answeredElsewhere" && reason != "sessionChanged") closeServerCall(reason)
        if (reason.isNotEmpty()) emit("localEnded", "reason", reason)
        // Close the visible native call screen before the renderer is detached.
        val closeNativeUi = onNativeUiEnded.takeIf { nativeUiId == id }
        val failureLabel = when (reason) {
            "mediaFailed" -> "mediaConnectionFailed"
            "connectionTimeout" -> "connectionTimeout"
            "disconnected" -> "interruptedEnd"
            else -> null
        }
        if (closeNativeUi != null && failureLabel != null) {
            context?.let { Toast.makeText(it, label(failureLabel), Toast.LENGTH_LONG).show() }
        }
        nativeUiId = ""
        onNativeUiEnded = null
        mediaHint = null
        closeNativeUi?.invoke()
        if (id.isNotEmpty() && appCallUiId == id && !hidden) {
            renderers.keys.toList().forEach(::freezeVideoForExit)
        }
        expiryJob?.cancel(); expiryJob = null
        stopMeetingStatusPoll()
        clearIncomingUiWait()
        clearIncomingAvatar()
        clearOutgoingAvatar()
        releaseMedia(hangup); mediaJob?.cancel(); mediaJob = null; mediaId = ""
        val c = control; control = null
        currentEndpointType.value = null; availableCallEndpoints.value = emptyList()
        val job = telecomJob; telecomJob = null
        val ready = telecomReady; telecomReady = null
        val cleanup = scope.launch(start = CoroutineStart.LAZY) {
            try {
                val closing = c ?: withTimeoutOrNull(7000) { ready?.await() }
                withTimeoutOrNull(3000) { closing?.disconnect(DisconnectCause(DisconnectCause.REMOTE)) }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { /* Already-disconnected Telecom scopes still need their owner job released. */ }
            finally { job?.cancel() }
        }
        telecomCleanup = cleanup
        cleanup.start()
        incomingNotifications.reset()
        VoipCallService.removeNotification()
        context?.stopService(Intent(context, VoipCallService::class.java))
        context?.getSystemService(NotificationManager::class.java)?.cancel(9090)
        current = null; appCallUiId = ""; onEarpiece = false; defaultAudioRoutePending = false
        overdueDiagStage = ""; overdueDiagAt = 0L; pausedDiagCallId = ""; notificationDiagCallId = ""
        adoptedWallAt = 0L; adoptedUptimeAt = 0L
        updateProximity()
    }
    private fun expireSession() {
        val event = JSONObject().put("type", "localEnded").put("scope", config.optString("scope")).put("callId", current?.optString("callId")).put("reason", "sessionExpired")
        reset(); queue.add(event)
    }
    private fun closeServerCall(reason: String = "") {
        if (business()) { current?.let { notifyBusinessEnd(JSONObject(it.toString()), reason) }; return }
        val old = current
        val settings = JSONObject(config.toString())
        if (old != null && settings.optString("accessToken").isNotEmpty()) {
            val action = if (old.optString("state") == "ringing" && old.optString("calleeId") == settings.optString("userId")) "reject" else "end"
            val request = Request.Builder().url(settings.getString("apiBaseUrl") + PREFIX + "/" + old.getString("callId") + "/actions")
                .header("Authorization", "Bearer " + settings.getString("accessToken")).header("X-Call-Device-Id", settings.getString("deviceId"))
                .post(JSONObject().put("action", action).put("actionId", UUID.randomUUID().toString()).toString().toRequestBody("application/json".toMediaType())).build()
            scope.launch(Dispatchers.IO) { try { http.newCall(request).execute().close() } catch (_: Exception) {} }
        }
    }
    private fun reset() {
        context?.stopService(Intent(context, VoipDevControlService::class.java))
        closeServerCall()
        generation++; imSocket?.cancel(); imSocket = null; streamCall?.cancel(); streamJob?.cancel(); streamJob = null; finish("sessionChanged")
        if (queue.isNotEmpty()) diagnostic("queue", "reset")
        config = JSONObject(); terminal.clear(); queue.clear()
        diagnosticEnabled = false
        context?.getSharedPreferences("nuwax-voip", 0)?.edit()?.clear()?.apply()
    }

    /** Called by the native UniPush service before the SDK converts force_notification into an IM notice. */
    @JvmStatic @JvmOverloads fun receiveUniPush(
        ctx: Context, payload: String, source: String, onVerification: ((Job) -> Unit)? = null
    ): Boolean {
        context = ctx.applicationContext
        val invitation = runCatching { JSONObject(payload) }.getOrNull() ?: return false
        val native = VoipPushPayload.isNative(invitation)
        // 会议没有 Telecom 会话兜底；进程被杀后点击通知必须重建来电状态，
        // 否则 VoipIncomingActivity 拿不到 current 会立刻关闭。
        if (native && source == "click" && invitation.optString("scene") != "meeting") return true
        // A persisted context exists only after privacy consent and an authenticated bootstrap.
        // Read it afresh: logout must not revive the previous account on a cold push.
        val saved = loadConfig() ?: return native
        if (invitation.has("pushEnvironment") &&
            invitation.optString("pushEnvironment") != saved.optString("pushBusinessEnvironment")) return true
        val debug = ctx.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
        if (saved.optString("protocol") != "im-voip-v1" || saved.optString("accessToken").isEmpty() ||
            !businessSessionAllowed(saved, debug)) return native
        if (!debug && !saved.optBoolean("qaAccepted") && !native) return false
        if (native && !VoipPushPayload.eligible(invitation, saved.optString("userId"), System.currentTimeMillis())) return true
        if (native && source == "transmission" && invitation.optString("scene") == "meeting" && !hidden && activity.get() != null) {
            // Let DCloud forward the foreground event to the existing in-app banner listener.
            return false
        }
        trace(if (native) "native push routed to call source=$source callId=${invitation.optString("callId")}" else "native push routed to call")
        val verification = incoming(ctx, invitation, saved.optString("scope"))
        onVerification?.invoke(verification)
        return true
    }

    /** Restore the authenticated native context and verify the invitation before ringing. */
    private fun incoming(ctx: Context, invitation: JSONObject, sessionScope: String): Job {
        context = ctx.applicationContext
        return scope.launch {
            try {
                if (config.optString("accessToken").isEmpty()) {
                    loadConfig()?.takeIf { it.optString("scope") == sessionScope }?.let { initialize(it) }
                }
                if (!business() || sessionScope.isEmpty() || config.optString("scope") != sessionScope) return@launch
                // Event meeting invites have no message to fetch; the push was already validated
                // by VoipPushPayload against the local account and expiry window.
                if (VoipPushPayload.isSignalMeeting(invitation)) {
                    receiveSignalMeetingInvitation(invitation, sessionScope)
                    return@launch
                }
                val message = api("/api/instant-message/messages/" + Uri.encode(invitation.getString("msgId")) +
                    "?convId=" + Uri.encode(invitation.getString("convId")), absolute = true)
                if (config.optString("scope") != sessionScope) return@launch
                if (message.optString("convId") != invitation.getString("convId") ||
                    message.optString("msgId") != invitation.getString("msgId")) return@launch
                val native = VoipPushPayload.isNative(invitation)
                if (native && !VoipPushPayload.matches(invitation, message, config.optString("userId"), System.currentTimeMillis())) return@launch
                receiveInvitation(message, invitation.takeIf { native }, sessionScope,
                    VoipPushPayload.avatarReference(invitation.opt("senderAvatar")).orEmpty())
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { if (config.optString("scope") == sessionScope) emit("error", "code", "CALL_INVITATION_FAILED") }
        }
    }

    @JvmStatic fun isReleaseOrigin(ctx: Context, origin: String): Boolean {
        val pinned = ctx.packageManager.getApplicationInfo(ctx.packageName, PackageManager.GET_META_DATA)
            .metaData?.getString("nuwax.voip.releaseApiOrigin")
        return VoipCallPolicy.releaseOriginAllowed(pinned, origin)
    }

    private fun businessSessionAllowed(value: JSONObject, debug: Boolean): Boolean =
        value.optBoolean("qaAccepted") || (value.optBoolean("businessEnabled") &&
            (debug || context?.let { isReleaseOrigin(it, value.optString("apiBaseUrl")) } == true))
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("nuwax-voip-context", null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder("nuwax-voip-context", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return generator.generateKey()
    }
    private fun saveConfig() {
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key())
            val encoded = Base64.encodeToString(cipher.iv + cipher.doFinal(config.toString().toByteArray()), Base64.NO_WRAP)
            context?.getSharedPreferences("nuwax-voip", 0)?.edit()?.putString("context", encoded)?.apply()
        } catch (_: Exception) { emit("error", "code", "CALL_SECURE_STORAGE_FAILED") }
    }
    private fun loadConfig(): JSONObject? = try {
        val encoded = context?.getSharedPreferences("nuwax-voip", 0)?.getString("context", null)
        if (encoded == null) null else {
            val bytes = Base64.decode(encoded, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            JSONObject(String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)))).takeIf { qaOriginAllowed(it) }
        }
    } catch (_: Exception) { null }

    private fun qaOriginAllowed(value: JSONObject): Boolean {
        val ctx = context ?: return false
        val fixedOrigin = ctx.packageManager.getApplicationInfo(ctx.packageName, PackageManager.GET_META_DATA)
            .metaData?.getString("nuwax.voip.qaApiOrigin")
        return VoipCallPolicy.originAllowed(fixedOrigin, value.optString("apiBaseUrl"))
    }

    internal fun ensureNotificationChannels(ctx: Context) {
        VoipNotificationChannels.ensure(ctx,
            config.optString("ongoingNotificationLabel").ifEmpty { VoipNotificationChannels.resourceLabel(ctx, "nuwax_voip_ongoing_channel") },
            config.optString("incomingNotificationLabel").ifEmpty { VoipNotificationChannels.resourceLabel(ctx, "nuwax_voip_incoming_channel") })
    }

    internal fun presentedRingtoneChannel(ctx: Context): NotificationChannel? {
        if (Build.VERSION.SDK_INT < 31) return null
        val call = current ?: return null
        val id = call.optString("callId")
        if (!isRingingIncoming(call) || !incomingNotifications.wasPresented(id)) return null
        val manager = ctx.getSystemService(NotificationManager::class.java)
        val channel = manager.getNotificationChannel(VoipNotificationChannels.presentedIncoming(ctx)) ?: return null
        val filter = manager.currentInterruptionFilter
        fun permitsRinging(value: NotificationChannel): Boolean =
            value.importance >= NotificationManager.IMPORTANCE_DEFAULT &&
                value.sound != null && value.sound != Uri.EMPTY &&
                (filter == NotificationManager.INTERRUPTION_FILTER_ALL ||
                    (filter == NotificationManager.INTERRUPTION_FILTER_PRIORITY && value.canBypassDnd()))

        if (!manager.areNotificationsEnabled() || !permitsRinging(channel)) return null
        // Updating the notification when the call page opens can stop its ringtone.
        // Respect the original channel's sound settings before taking over playback.
        if (!incomingNotifications.wasPresentedFirst(id) &&
            VoipNotificationChannels.incoming(manager)?.let(::permitsRinging) != true) return null
        val audio = ctx.getSystemService(AudioManager::class.java)
        return channel.takeIf { audio.ringerMode == AudioManager.RINGER_MODE_NORMAL && audio.getStreamVolume(AudioManager.STREAM_RING) > 0 }
    }

    /**
     * 震动模式（含会议邀请）的持续震动由前台服务驱动：通知渠道只会震一次，
     * EMUI 等系统还可能把渠道震动压缩成一次极短提示。
     * 铃声仍由通知（接听页未呈现）或 [presentedRingtoneChannel]（接听页已呈现）负责，
     * 两者互不抢占，因此这里只返回「服务可以震动」时使用的渠道。
     */
    internal fun vibrationAlertChannel(ctx: Context): NotificationChannel? {
        val call = current ?: return null
        if (!isRingingIncoming(call)) return null
        val audio = ctx.getSystemService(AudioManager::class.java)
        // 正常模式下通知渠道的 insistent 铃声已在工作，重复震动会打扰用户；只接管震动模式。
        if (audio.ringerMode != AudioManager.RINGER_MODE_VIBRATE) return null
        val manager = ctx.getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled()) return null
        val channel = VoipNotificationChannels.incoming(manager) ?: return null
        if (!VoipCallPolicy.serviceVibrates(audio.ringerMode, channel.shouldVibrate())) return null
        if (channel.importance < NotificationManager.IMPORTANCE_DEFAULT) return null
        val filter = manager.currentInterruptionFilter
        if (filter != NotificationManager.INTERRUPTION_FILTER_ALL && !channel.canBypassDnd()) return null
        return channel
    }

    internal fun takeReplacedIncomingAlert(callId: String) = incomingNotifications.takeReplacedAlert(callId)

    internal fun notification(ctx: Context, useServiceRingtone: Boolean = false, forceBanner: Boolean = false,
                              foregroundService: Boolean = false, useServiceVibration: Boolean = false): Notification {
        ensureNotificationChannels(ctx)
        val s = current ?: JSONObject()
        val incoming = isRingingIncoming(s)
        val presented = incoming && incomingNotifications.wasPresented(s.optString("callId"))
        val presentedSoundAllowed = if (presented && Build.VERSION.SDK_INT >= 31) presentedRingtoneChannel(ctx) != null else null
        val ringsInService = useServiceRingtone && presentedSoundAllowed == true
        val ringsInNotification = VoipCallPolicy.notificationRings(incoming, presentedSoundAllowed, ringsInService)
        val alert = incoming && !presented
        val fullScreen = alert && !forceBanner && run {
            val locked = ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked
            val manager = ctx.getSystemService(NotificationManager::class.java)
            VoipCallPolicy.useNotificationFullScreen(locked,
                Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent(), vendorAllowsCallUi(ctx, locked))
        }
        fun intent(action: String): PendingIntent = PendingIntent.getBroadcast(ctx, action.hashCode(), Intent(ctx, VoipActionReceiver::class.java)
            .setData(Uri.parse("nuwax-voip://call/" + Uri.encode(s.optString("callId"))))
            .putExtra("action", action).putExtra("callId", s.optString("callId")), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val open = VoipIncomingActivity.intent(ctx, s.optString("callId"))
        val content = PendingIntent.getActivity(ctx, 9091, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val answer = PendingIntent.getActivity(ctx, 9092, VoipIncomingActivity.intent(ctx, s.optString("callId")).putExtra("answer", true), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val meeting = s.optString("scene") == "meeting"
        val personName = if (meeting) "${label("meetingInvitation")} · ${s.optString("title")}" else
            s.optString(if (s.optString("callerId") == config.optString("userId")) "calleeDisplayName" else "callerDisplayName", "Nuwax")
        // 来电显示对方（caller）头像，主叫显示被叫（callee）头像；缺主叫分支时系统只会画首字圆。
        val avatar = when {
            s.optString("calleeId") == config.optString("userId") -> incomingAvatar ?: callerInitialAvatar(s.optString("callerDisplayName"))
            s.optString("callerId") == config.optString("userId") -> outgoingAvatar ?: callerInitialAvatar(s.optString("calleeDisplayName"))
            else -> null
        }
        val person = Person.Builder().setName(personName).setImportant(true)
            .apply { if (avatar != null) setIcon(IconCompat.createWithBitmap(avatar)) }.build()
        val video = !meeting && s.optString("mediaType") == "video"
        val channel = when {
            alert -> VoipNotificationChannels.INCOMING
            presented && !ringsInService -> VoipNotificationChannels.presentedIncoming(ctx)
            else -> VoipNotificationChannels.ONGOING
        }
        val priority = when {
            alert -> NotificationCompat.PRIORITY_MAX
            presented && !ringsInService -> NotificationCompat.PRIORITY_DEFAULT
            else -> NotificationCompat.PRIORITY_LOW
        }
        val builder = NotificationCompat.Builder(ctx, channel)
            .setSmallIcon(android.R.drawable.sym_call_incoming).setContentIntent(content)
            .setContentTitle(person.name).setContentText(if (meeting) "${label("meetingNumber")} ${s.optString("roomName")}" else if (s.optString("state") == "active") config.optString("callLabel", "Nuwax")
                else label(if (incoming) "incoming" else if (s.optString("state") == "ringing") "dialing" else "connecting"))
            .setCategory(NotificationCompat.CATEGORY_CALL).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_ALL)
            .setPriority(priority).setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setOngoing(true).setOnlyAlertOnce(!incoming)
        if (avatar != null) builder.setLargeIcon(avatar)
        if (incoming && (meeting || (alert && !fullScreen && !foregroundService))) {
            // A banner without a full-screen intent must be postable without a foreground service.
            builder.addPerson(person)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, label(if (meeting) "meetingIgnore" else "reject"), intent("reject"))
                .addAction(android.R.drawable.ic_menu_call, label(if (meeting) "meetingJoin" else if (video) "answerVideo" else "answerAudio"), answer)
        } else if (incoming) {
            builder.setStyle(NotificationCompat.CallStyle.forIncomingCall(person, intent("reject"), answer).setIsVideo(video))
        } else {
            builder.setStyle(NotificationCompat.CallStyle.forOngoingCall(person, intent(if (s.optString("state") == "ringing") "cancel" else "end")))
        }
        if (fullScreen) builder.setFullScreenIntent(content, true)
        // 震动模式下系统本来就不会播放通知声音，震动由服务循环驱动；
        // 此时把通知静音可避免渠道在每次更新时再震一次。
        val vibratesInService = incoming && useServiceVibration &&
            ctx.getSystemService(AudioManager::class.java).ringerMode == AudioManager.RINGER_MODE_VIBRATE
        if (!ringsInNotification || vibratesInService) builder.setSilent(true)
        return builder.build().also {
            if (ringsInNotification) it.flags = it.flags or Notification.FLAG_INSISTENT
            trace("call notification channel=$channel, fullscreenIntent=" + (it.fullScreenIntent != null) + ", groupAlertBehavior=" + it.groupAlertBehavior + ", flags=" + it.flags)
            trace("call notification incoming=" + incoming + ", presentation=" + presentationStatus(ctx))
        }
    }
    internal fun receiveAction(id: String, action: String) { if (id == current?.optString("callId")) scope.launch { act(action) } }
}

class VoipActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { VoipBridge.receiveAction(intent.getStringExtra("callId") ?: "", intent.getStringExtra("action") ?: "") }
}
class VoipCallService : Service() {
    private var ringtone: Ringtone? = null
    private var ringtoneVibrator: Vibrator? = null
    private var foregroundCallId = ""
    private var microphoneCaptureEnabled = false
    private var cameraCaptureEnabled = false

    override fun onCreate() { super.onCreate(); instance = this }
    override fun onDestroy() {
        stopRinging()
        stopForeground(STOP_FOREGROUND_REMOVE)
        if (instance === this) instance = null
        super.onDestroy()
    }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!VoipBridge.hasSystemCall()) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return START_NOT_STICKY }
        val callId = intent?.getStringExtra("callId") ?: ""
        if (VoipBridge.uiSnapshot(callId) == null) return START_NOT_STICKY
        if (foregroundCallId != callId) {
            foregroundCallId = callId
            microphoneCaptureEnabled = false
            cameraCaptureEnabled = false
        }
        // 首次来电时渠道可能尚未创建（FGS 路径不经过 notification()），这里先保证渠道存在，
        // 否则本次判定会拿到 null，震动/铃声要等到第二次来电才由服务接管。
        VoipBridge.ensureNotificationChannels(this)
        val channel = VoipBridge.presentedRingtoneChannel(this)
        // 铃声不由服务接管时（接听页未呈现或系统为震动模式），震动仍需要服务循环驱动。
        val vibrationChannel = if (channel == null) VoipBridge.vibrationAlertChannel(this) else null
        // Updating an insistent notification can leave its SystemUI ringtone running.
        // Remove that alert before posting the silent foreground notification.
        if (channel != null && VoipBridge.takeReplacedIncomingAlert(callId)) {
            getSystemService(NotificationManager::class.java).cancel(9090)
        }
        val forceBanner = intent?.getBooleanExtra("forceBanner", false) == true
        try {
            publishForeground(useServiceRingtone = channel != null, forceBanner = forceBanner,
                useServiceVibration = channel != null || vibrationChannel != null)
        } catch (_: RuntimeException) {
            stopSelf(startId)
            VoipBridge.onCallForegroundNotificationFailed(this, callId)
            return START_NOT_STICKY
        }
        if (channel == null && vibrationChannel == null) stopRinging()
        else if (!startAlerts(channel, vibrationChannel)) publishForeground(useServiceRingtone = false,
            forceBanner = forceBanner, useServiceVibration = false)
        return START_NOT_STICKY
    }

    private fun publishForeground(useServiceRingtone: Boolean, microphone: Boolean = microphoneCaptureEnabled,
                                  camera: Boolean = cameraCaptureEnabled, forceBanner: Boolean = false,
                                  useServiceVibration: Boolean = ringtoneVibrator != null) {
        val notification = VoipBridge.notification(this, useServiceRingtone = useServiceRingtone,
            forceBanner = forceBanner, foregroundService = true, useServiceVibration = useServiceVibration)
        if (Build.VERSION.SDK_INT >= 29) {
            var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
            if (Build.VERSION.SDK_INT >= 30) {
                if (microphone) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                if (camera) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
            }
            startForeground(9090, notification, types)
        } else startForeground(9090, notification)
    }

    /**
     * 铃声与震动相互独立：震动模式下没有铃声渠道也要持续震动，
     * 铃声失败也不应吞掉震动（反之亦然）。任一真正启动即视为服务已接管提示。
     */
    private fun startAlerts(ringChannel: NotificationChannel?, vibrationChannel: NotificationChannel?): Boolean {
        var started = false
        if (ringChannel != null && ringtone == null) {
            val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            try {
                val player = RingtoneManager.getRingtone(this, ringChannel.sound)
                if (player != null) {
                    ringtone = player
                    player.audioAttributes = attributes
                    player.isLooping = true
                    player.play()
                    started = true
                } else {
                    Log.w("NuwaxVoip", "Unable to resolve incoming ringtone")
                }
            } catch (error: Exception) {
                Log.w("NuwaxVoip", "Unable to start incoming ringtone: ${error.javaClass.simpleName}")
                ringtone?.stop(); ringtone = null
            }
        }
        val buzzChannel = ringChannel ?: vibrationChannel
        if (buzzChannel != null && ringtoneVibrator == null &&
            VoipCallPolicy.serviceVibrates(getSystemService(AudioManager::class.java).ringerMode, buzzChannel.shouldVibrate())) {
            val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            try {
                val vibrator = getSystemService(VibratorManager::class.java).defaultVibrator
                val pattern = buzzChannel.vibrationPattern?.takeIf { it.isNotEmpty() } ?: longArrayOf(0, 250, 1000)
                ringtoneVibrator = vibrator
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0), attributes)
                started = true
            } catch (error: Exception) {
                Log.w("NuwaxVoip", "Unable to start incoming vibration: ${error.javaClass.simpleName}")
            }
        }
        return started
    }

    private fun stopRinging() {
        ringtone?.stop(); ringtone = null
        ringtoneVibrator?.cancel(); ringtoneVibrator = null
    }

    companion object {
        private var instance: VoipCallService? = null
        fun stopIncomingRingtone() { instance?.stopRinging() }
        fun removeNotification() { stopIncomingRingtone(); instance?.stopForeground(STOP_FOREGROUND_REMOVE) }
        fun show(context: Context, id: String, forceBanner: Boolean = false) {
            ContextCompat.startForegroundService(context, Intent(context, VoipCallService::class.java)
                .putExtra("callId", id).putExtra("forceBanner", forceBanner))
        }
        fun setCapture(callId: String, microphone: Boolean? = null, camera: Boolean? = null): Boolean {
            val service = instance?.takeIf { it.foregroundCallId == callId } ?: return false
            val micEnabled = microphone ?: service.microphoneCaptureEnabled
            val cameraEnabled = camera ?: service.cameraCaptureEnabled
            if (micEnabled == service.microphoneCaptureEnabled && cameraEnabled == service.cameraCaptureEnabled) return true
            service.publishForeground(useServiceRingtone = false, microphone = micEnabled, camera = cameraEnabled)
            service.microphoneCaptureEnabled = micEnabled
            service.cameraCaptureEnabled = cameraEnabled
            return true
        }
    }
}
