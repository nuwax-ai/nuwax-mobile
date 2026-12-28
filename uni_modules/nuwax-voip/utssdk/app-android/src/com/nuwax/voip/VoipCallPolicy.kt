package com.nuwax.voip

/** Business policy, independent from Telecom/media, and executable on the JVM. */
internal object VoipCallPolicy {
    // 与 android.media.AudioManager.RINGER_MODE_* 数值一致；纯 JVM 测试不依赖 android.jar。
    const val RINGER_SILENT = 0
    const val RINGER_VIBRATE = 1
    const val RINGER_NORMAL = 2

    fun notificationRings(incoming: Boolean, presentedSoundAllowed: Boolean?, serviceRings: Boolean): Boolean =
        incoming && presentedSoundAllowed != false && !serviceRings

    /**
     * 震动模式下来电需要持续震动，而通知渠道只震一次（部分 OEM 还会直接抑制渠道震动），
     * 因此由前台服务循环驱动；静音模式不动，用户关闭渠道震动时也不越过其选择。
     */
    fun serviceVibrates(ringerMode: Int, channelVibrates: Boolean): Boolean =
        ringerMode != RINGER_SILENT && channelVibrates

    const val PREPARE_TIMEOUT_MS = 30000L
    const val REMOTE_LEFT_GRACE_MS = 3000L
    // 仅显式挂断使用此主题。载荷是当前通话 ID 的 UTF-8 字节，不从载荷信任发送者身份。
    const val HANGUP_TOPIC = "nuwax.voip.hangup.v1"
    fun hangupData(action: String, state: String, callId: String): ByteArray? =
        if (action == "end" && state == "active" && callId.isNotEmpty()) callId.toByteArray(Charsets.UTF_8) else null

    fun isPeerHangup(topic: String?, data: ByteArray, callId: String, fromPeer: Boolean): Boolean =
        fromPeer && topic == HANGUP_TOPIC && callId.isNotEmpty() && data.contentEquals(callId.toByteArray(Charsets.UTF_8))

    fun ringDeadline(sendTime: Long, acknowledgedAt: Long): Long =
        (if (sendTime > 0) minOf(sendTime, acknowledgedAt) else acknowledgedAt) + 60000L
    fun isAuthenticationFailure(status: Int) = status == 401 || status == 403
    fun businessEndAction(caller: Boolean, state: String, reason: String): String? = when {
        reason in listOf("remoteEnded", "remoteCancelled", "answeredElsewhere", "sessionChanged") -> null
        caller && state in listOf("ringing", "connecting") -> "ended"
        !caller && canDecline(reason, state) -> "declined"
        else -> null
    }
    fun shouldFinishRemoteLeft(everHadRemote: Boolean, remoteCount: Int, reconnecting: Boolean, graceElapsed: Boolean) =
        everHadRemote && remoteCount == 0 && !reconnecting && graceElapsed
    /** Null userSetSound means pre-30: preserve the existing choice when it cannot be inspected. */
    fun invitationSound(previousExists: Boolean, previousSound: String?, userSetSound: Boolean?,
                        oldDefaults: Set<String>, bundledSound: String): String? =
        if (!previousExists || (userSetSound == false && previousSound in oldDefaults)) bundledSound
        else previousSound

    fun originAllowed(fixedOrigin: String?, origin: String): Boolean = fixedOrigin.isNullOrEmpty() || fixedOrigin == origin
    fun releaseOriginAllowed(fixedOrigin: String?, origin: String): Boolean {
        val uri = runCatching { java.net.URI(origin) }.getOrNull() ?: return false
        return uri.scheme == "https" && !uri.host.isNullOrEmpty() && uri.userInfo == null &&
            uri.rawQuery == null && uri.rawFragment == null && uri.rawPath.isNullOrEmpty() &&
            (fixedOrigin.isNullOrEmpty() || fixedOrigin == origin)
    }

    fun shouldOpenBackgroundCallUi(mediaType: String): Boolean =
        mediaType == "audio" || mediaType == "video"

    fun useNotificationFullScreen(locked: Boolean, allowedBySystem: Boolean, allowedByVendor: Boolean): Boolean =
        locked && allowedBySystem && allowedByVendor

    fun answerMediaType(invited: String, requested: String?): String =
        if (invited == "video" && (requested == null || requested == "video")) "video" else "audio"

    fun matches(signalId: String, messageId: String, callId: String, callMessageId: String): Boolean =
        if (signalId.isNotEmpty()) signalId == callId else messageId.isNotEmpty() && callMessageId.isNotEmpty() && messageId == callMessageId

    fun canDecline(reason: String, state: String) =
        (reason == "rejected" && state == "ringing") || (reason == "busy" && state in listOf("ringing", "connecting"))
    fun endReason(state: String, callee: Boolean) = if (state != "ringing") "ended" else if (callee) "rejected" else "cancelled"
    fun signalEndReason(type: String, state: String): String? = when {
        type == "voip:cancel" -> if (state == "ringing") "remoteCancelled" else "remoteEnded"
        type == "voip:timeout" && state == "ringing" -> "timeout"
        type == "voip:decline" && state == "ringing" -> "rejected"
        else -> null
    }
}

/** Allow an alert to move to the notification shade once the call UI has appeared. */
internal class VoipIncomingNotificationGate {
    private var incomingId: String? = null
    private var presented = false
    private var presentedFirst = false
    private var replacedAlert = false

    fun publish(id: String, incoming: Boolean, uiVisible: Boolean = false): Boolean {
        if (!incoming) { reset(); return true }
        if (id == incomingId && (presented || !uiVisible)) return false
        replacedAlert = id == incomingId
        if (id != incomingId) presentedFirst = uiVisible
        incomingId = id
        presented = uiVisible
        return true
    }

    fun takeReplacedAlert(id: String): Boolean {
        if (incomingId != id || !replacedAlert) return false
        replacedAlert = false
        return true
    }

    fun wasPresented(id: String) = incomingId == id && presented
    fun wasPresentedFirst(id: String) = incomingId == id && presentedFirst
    fun hasUnpresentedAlert(id: String) = incomingId == id && !presented

    fun reset() {
        incomingId = null
        presented = false
        presentedFirst = false
        replacedAlert = false
    }
}
