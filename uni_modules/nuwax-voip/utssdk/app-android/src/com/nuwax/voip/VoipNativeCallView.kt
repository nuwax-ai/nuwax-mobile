package com.nuwax.voip

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.roundToInt

/** Matches the in-app call screen using only resources available to the native Activity. */
internal class VoipNativeCallView(
    context: Context,
    answer: (String) -> Unit,
    end: () -> Unit,
    toggle: (String) -> Unit,
    minimize: () -> Unit,
    invite: (String) -> Unit,
    flip: () -> Unit,
) : FrameLayout(context) {
    companion object {
        val BACKDROP_TOP = Color.rgb(70, 83, 79)
        val BACKDROP_BOTTOM = Color.rgb(32, 40, 39)
        private val AVATAR_FILL = Color.rgb(74, 111, 165)
        /** 与 PC / App 端一致的默认头像 8 色板（utils/im/defaultAvatar.uts）。 */
        private val AVATAR_TONES = intArrayOf(
            Color.rgb(74, 111, 165), Color.rgb(79, 122, 92), Color.rgb(160, 106, 60), Color.rgb(113, 87, 156),
            Color.rgb(61, 127, 128), Color.rgb(156, 84, 104), Color.rgb(95, 95, 156), Color.rgb(111, 114, 55),
        )
        private val LABEL = Color.argb(179, 255, 255, 255)
        private val NEUTRAL = Color.argb(36, 255, 255, 255)
        private val DANGER = Color.rgb(238, 77, 90)
        private val SUCCESS = Color.rgb(22, 184, 102)
        private val STATUS = Color.rgb(196, 210, 202)
        private val ACTIVE = Color.rgb(50, 214, 138)
        private val HINT_FILL = Color.argb(230, 247, 248, 248)
        private val HINT_TEXT = Color.rgb(35, 38, 37)
        private val HINT_DETAIL = Color.rgb(103, 108, 106)
        private val HINT_BUSY = Color.rgb(240, 160, 32)
        private val HINT_BTN = Color.rgb(233, 234, 236)
        private val HINT_BTN_TEXT = Color.rgb(100, 106, 115)
        /** 通话中「入会」置灰（与应用内邀请条忙线态同色），点击仍给出明确提示。 */
        private val HINT_JOIN_BUSY = Color.rgb(241, 241, 243)
        private val HINT_JOIN_BUSY_TEXT = Color.rgb(143, 143, 153)
    }

    private val compact = resources.configuration.screenHeightDp < 450
    private val remote = VoipBridge.createVideoView(context, false)
    private val local = VoipBridge.createVideoView(context, true)
    private var localPrimary = false
    private var displayedCallId = ""
    private var videoTextShadow = false
    private val previewTouch = View(context).apply {
        isFocusable = true
        setOnClickListener {
            localPrimary = !localPrimary
            VoipBridge.swapVideoViews(remote, local, localPrimary)
        }
    }
    private val shade = View(context).apply {
        background = gradient(Color.TRANSPARENT, Color.argb(217, 0, 0, 0))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private val kind = label(13f, LABEL)
    private val minimizeText = label(12f, LABEL)
    private val initials = label(44f, Color.WHITE).apply {
        background = oval(AVATAR_FILL)
    }
    private var avatarUrl = ""
    private var avatarJob: Job? = null
    private val avatarImage = ImageView(context).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        background = oval(AVATAR_FILL)
        clipToOutline = true
        visibility = GONE
    }
    private val avatar = FrameLayout(context).apply {
        background = oval(Color.TRANSPARENT).apply { setStroke(dp(1), Color.argb(26, 255, 255, 255)) }
        setPadding(dp(6), dp(6), dp(6), dp(6))
        addView(initials, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(avatarImage, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }
    private val name = label(28f).apply {
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        maxLines = 2
    }
    private val status = label(15f, LABEL).apply { maxLines = 2 }
    private val mediaWarnings = label(13f, LABEL).apply { visibility = GONE }
    private val meetingNumber = label(15f, LABEL).apply { visibility = GONE }
    private val hintTitle = label(14f, HINT_TEXT).apply {
        gravity = Gravity.START
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        maxLines = 2
    }
    private val hintDetail = label(12f, HINT_DETAIL).apply {
        gravity = Gravity.START
        maxLines = 1
    }
    private val hintBusy = label(11f, HINT_BUSY).apply {
        gravity = Gravity.START
        maxLines = 1
        visibility = GONE
    }
    private val hintIgnore = hintButton(HINT_BTN, HINT_BTN_TEXT).apply {
        text = VoipBridge.label("meetingIgnore")
        setOnClickListener { invite("reject") }
    }
    private val hintJoin = hintButton(HINT_JOIN_BUSY, HINT_JOIN_BUSY_TEXT).apply {
        text = VoipBridge.label("meetingJoin")
        setOnClickListener { invite("accept") }
    }
    private val hintActions = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.END
        visibility = GONE
        addView(hintIgnore, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(hintJoin, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8) })
    }
    private val meetingHint = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        visibility = GONE
        background = rounded(HINT_FILL, 12)
        setPadding(dp(14), dp(12), dp(14), dp(12))
        addView(hintTitle, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(hintDetail, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(3) })
        addView(hintBusy, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
        addView(hintActions, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) })
    }
    private val statusDot = View(context).apply { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }
    private val identity = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        val size = dp(if (compact) 64 else 116)
        addView(avatar, LinearLayout.LayoutParams(size, size))
        addView(name, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER
            minimumHeight = dp(24)
            addView(statusDot, LinearLayout.LayoutParams(dp(5), dp(5)).apply { marginEnd = dp(9) })
            addView(status)
        }, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) })
        addView(mediaWarnings, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        addView(meetingNumber, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) })
    }

    private val reject = control("hangup", large = true, action = end)
    private val audio = control("phone", large = true) { answer("audio") }
    private val video = control("video", large = true) { answer("video") }
    private val ringActions = row(reject, audio, video)
    private val microphone = control("microphone") { toggle("microphone") }
    private val hangup = control("hangup", large = true, action = end)
    private val speaker = control("speaker") { toggle("speaker") }
    private val audioActions = row(microphone, hangup, speaker)
    private val videoMicrophone = control("microphone", dense = true) { toggle("microphone") }
    private val camera = control("video", dense = true) { toggle("camera") }
    private val switchCamera = control("switch_camera", dense = true, action = flip)
    private val videoSpeaker = control("speaker", dense = true) { toggle("speaker") }
    private val videoHangup = control("hangup", large = true, action = end)
    private val videoActions = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        addView(row(videoMicrophone, camera, switchCamera, videoSpeaker))
        addView(row(videoHangup))
    }

    init {
        background = gradient(BACKDROP_TOP, BACKDROP_BOTTOM)
        addView(remote, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(shade, LayoutParams(LayoutParams.MATCH_PARENT, dp(320), Gravity.BOTTOM))
        val content = FrameLayout(context)
        addView(content, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
            val safeArea = insets.getInsetsIgnoringVisibility(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            content.setPadding(safeArea.left, safeArea.top, safeArea.right, safeArea.bottom)
            insets
        }
        local.background = rounded(Color.rgb(61, 73, 67), 14)
        local.clipToOutline = true
        content.addView(local, LayoutParams(dp(94), dp(138), Gravity.TOP or Gravity.END).apply {
            topMargin = dp(64)
            marginEnd = dp(16)
        })
        content.addView(LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(header(minimize), LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, dp(48)))
            // ★会议邀请轻提示固定挂在页头下方、整行宽度：不再用 marginEnd 给小窗让位，
            //   视频通话时改为把右上角本地画面整体下移（见 updateLocalVideoTop）。
            addView(meetingHint, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
                marginStart = dp(16); marginEnd = dp(16); topMargin = dp(6); bottomMargin = dp(4)
            })
            addView(identity, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
            addView(View(context), LinearLayout.LayoutParams(1, 0, 1f))
            val dockWidth = resources.configuration.screenWidthDp.coerceIn(1, 420)
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(16), 0, dp(16), dp(if (compact) 12 else 28))
                addView(ringActions)
                addView(audioActions)
                addView(videoActions)
            }, LinearLayout.LayoutParams(dp(dockWidth), LayoutParams.WRAP_CONTENT))
        }, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        content.addView(previewTouch, LayoutParams(dp(94), dp(138), Gravity.TOP or Gravity.END).apply {
            topMargin = dp(64); marginEnd = dp(16)
        })
    }

    private fun header(minimize: () -> Unit) = FrameLayout(context).apply {
        setPadding(dp(16), 0, dp(16), 0)
        val minimizeControl = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(icon("minimize"), LinearLayout.LayoutParams(dp(20), dp(20)))
            val text = minimizeText
            text.text = VoipBridge.label("minimize")
            text.maxLines = 2
            text.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            addView(text, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(7) })
            contentDescription = text.text
            isFocusable = true
            setOnClickListener { minimize() }
        }
        addView(kind, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT).apply {
            marginStart = dp(104)
            marginEnd = dp(104)
        })
        addView(minimizeControl, LayoutParams(dp(104), dp(44), Gravity.START or Gravity.CENTER_VERTICAL))
    }

    fun render(value: JSONObject, ringing: Boolean, hasVideo: Boolean, answering: Boolean) {
        val callId = value.optString("callId")
        if (displayedCallId != callId) {
            displayedCallId = callId
            if (localPrimary) { localPrimary = false; VoipBridge.swapVideoViews(remote, local, false) }
        }
        val incoming = value.optBoolean("incoming")
        val meeting = value.optString("scene") == "meeting"
        updateVideoTextShadow(hasVideo && !meeting)
        minimizeText.text = VoipBridge.label(if (meeting) "meetingMinimize" else "minimize")
        (minimizeText.parent as? View)?.contentDescription = minimizeText.text
        val active = value.optString("state") == "active" && value.optBoolean("mediaReady")
        val reconnecting = value.optBoolean("reconnecting")
        val displayName = value.optString(if (incoming) "callerDisplayName" else "calleeDisplayName").trim()
            .ifEmpty { VoipBridge.label("title") }
        val kindKey = if (meeting) "meetingInvitation" else if (hasVideo) "video" else "audio"
        val mediaLabel = VoipBridge.label(kindKey)
        kind.text = if (mediaLabel == kindKey) VoipBridge.label("title") else mediaLabel
        name.text = if (meeting) value.optString("title").ifBlank { VoipBridge.label("meetingInvitation") } else displayName
        meetingNumber.visibility = if (meeting) VISIBLE else GONE
        val room = value.optString("roomName")
        val formattedRoom = if (room.matches(Regex("[0-9]{9}"))) room.chunked(3).joinToString(" ") else room
        meetingNumber.text = if (meeting) "${VoipBridge.label("meetingNumber")} $formattedRoom" else ""
        initials.text = displayName.substring(0, Character.charCount(displayName.codePointAt(0)))
        initials.background = oval(avatarToneOf(displayName))
        updateAvatar((value.opt(if (incoming) "callerAvatar" else "calleeAvatar") as? String)?.trim().orEmpty())
        val connectedAt = value.optLong("connectedAt", System.currentTimeMillis())
        val seconds = ((System.currentTimeMillis() - connectedAt) / 1000).coerceAtLeast(0)
        status.text = when {
            meeting && answering -> VoipBridge.label("meetingJoining")
            meeting -> VoipBridge.label("meetingInvitedBy").replace("{name}", displayName)
            reconnecting -> VoipBridge.label("reconnecting")
            active -> "%02d:%02d".format(seconds / 60, seconds % 60)
            ringing -> VoipBridge.label(if (incoming) "incoming" else "dialing")
            else -> VoipBridge.label("connecting")
        }
        val warnings = value.optString("mediaWarnings")
        mediaWarnings.text = warnings
        mediaWarnings.visibility = if (warnings.isNotEmpty()) VISIBLE else GONE
        val mediaHintTitle = value.optString("mediaHintTitle")
        val mediaHintDetail = value.optString("mediaHintDetail")
        val hintShown = mediaHintTitle.isNotEmpty() || mediaHintDetail.isNotEmpty()
        // 会议邀请才带操作按钮；普通消息提示保持纯展示（不抢当前通话交互）。
        val hintInvite = value.optString("mediaHintInviteId").isNotEmpty()
        val hintBusyText = if (hintInvite && value.optBoolean("mediaHintBusy")) VoipBridge.label("busyInCall") else ""
        meetingHint.visibility = if (hintShown) VISIBLE else GONE
        hintTitle.text = mediaHintTitle
        hintTitle.visibility = if (mediaHintTitle.isNotEmpty()) VISIBLE else GONE
        hintDetail.text = mediaHintDetail
        hintDetail.visibility = if (mediaHintDetail.isNotEmpty()) VISIBLE else GONE
        hintBusy.text = hintBusyText
        hintBusy.visibility = if (hintBusyText.isNotEmpty()) VISIBLE else GONE
        hintActions.visibility = if (hintInvite) VISIBLE else GONE
        if (hintInvite) {
            hintIgnore.text = VoipBridge.label("meetingIgnore")
            hintJoin.text = VoipBridge.label("meetingJoin")
            hintIgnore.contentDescription = hintIgnore.text
            hintJoin.contentDescription = hintJoin.text
        }
        meetingHint.contentDescription = listOf(mediaHintTitle, mediaHintDetail, hintBusyText)
            .filter { it.isNotEmpty() }.joinToString("，")
        val showVideo = !meeting && !ringing && hasVideo
        val showRemoteVideo = showVideo && value.optBoolean("remoteVideo")
        val cameraOn = value.optBoolean("camera")
        if ((!showRemoteVideo || !cameraOn) && localPrimary) {
            localPrimary = false
            VoipBridge.swapVideoViews(remote, local, false)
        }
        updateIdentity(showRemoteVideo, active && !reconnecting)
        remote.visibility = if (showRemoteVideo) VISIBLE else INVISIBLE
        local.visibility = if (showVideo && cameraOn) VISIBLE else INVISIBLE
        // 横幅在页头下方：视频通话时把右上角本地画面下移，避免被横幅压住。
        // 极矮屏幕（compact）没有足够空间，改为暂时收起小窗，横幅消失后自动恢复。
        if (showVideo && hintShown && compact) local.visibility = INVISIBLE
        previewTouch.visibility = if (showRemoteVideo && cameraOn && local.visibility == VISIBLE) VISIBLE else GONE
        previewTouch.contentDescription = VoipBridge.label("swapVideo")
        updateLocalVideoTop(showVideo && hintShown && !compact)
        shade.visibility = if (showRemoteVideo) VISIBLE else GONE
        ringActions.visibility = if (ringing) VISIBLE else GONE
        audioActions.visibility = if (!ringing && !hasVideo) VISIBLE else GONE
        videoActions.visibility = if (showVideo) VISIBLE else GONE
        if (ringing) {
            reject.update(if (meeting) "meetingIgnore" else if (incoming) "reject" else "hangup", color = DANGER)
            audio.visibility = if (incoming) VISIBLE else GONE
            video.visibility = if (incoming && hasVideo && !meeting) VISIBLE else GONE
            audio.update(if (meeting) "meetingJoin" else "answerAudio", iconName = if (meeting) "meeting" else "phone", color = if (hasVideo && !meeting) NEUTRAL else SUCCESS)
            video.update("answerVideo", color = SUCCESS)
            audio.isEnabled = !answering
            video.isEnabled = !answering
        } else {
            val muted = !value.optBoolean("microphone")
            val loudspeaker = value.optBoolean("speaker")
            val routePending = value.optBoolean("defaultAudioRoutePending")
            val mic = if (hasVideo) videoMicrophone else microphone
            val route = if (hasVideo) videoSpeaker else speaker
            val end = if (hasVideo) videoHangup else hangup
            mic.update(if (muted) "unmute" else "mute", if (muted) "microphone_off" else "microphone", selected = muted)
            val outputLabel = value.optString("audioOutput").ifEmpty { if (loudspeaker) "speaker" else "earpiece" }
            val outputIcon = if (outputLabel == "earpiece") "speaker_off" else "speaker"
            val outputCaption = when (outputLabel) { "earpiece" -> "speakerOff"; "speaker" -> "speakerOn"; else -> outputLabel }
            route.update(if (routePending) "connecting" else outputCaption, iconName = outputIcon, selected = !routePending && loudspeaker)
            route.isEnabled = !routePending
            end.update("hangup", color = DANGER)
            if (hasVideo) {
                camera.update(if (cameraOn) "cameraOff" else "cameraOn", if (cameraOn) "video" else "video_off", selected = !cameraOn)
                switchCamera.update("switchCamera")
                switchCamera.isEnabled = cameraOn && !value.optBoolean("cameraSwitching")
            }
        }
    }

    private fun updateVideoTextShadow(enabled: Boolean) {
        if (videoTextShadow == enabled) return
        videoTextShadow = enabled
        for (text in arrayOf(kind, minimizeText, name, status, mediaWarnings)) text.setVideoTextShadow(enabled)
        for (control in arrayOf(reject, audio, video, videoMicrophone, camera, switchCamera, videoSpeaker, videoHangup)) {
            control.setCaptionShadow(enabled)
        }
    }

    private fun TextView.setVideoTextShadow(enabled: Boolean) {
        val radius = if (enabled) 4f * resources.displayMetrics.density else 0f
        setShadowLayer(radius, 0f, 0f, Color.argb(217, 0, 0, 0))
    }

    /**
     * 会议邀请横幅挂在页头下方时，视频通话的右上角本地小窗要整体下移到横幅以下，
     * 否则横幅会盖住小窗（过去用 marginEnd 给小窗让位，横幅因此偏左）。
     * 横幅高度随标题行数/按钮变化，按实际内容宽度量一次，不用固定偏移。
     */
    private fun updateLocalVideoTop(shift: Boolean) {
        val params = local.layoutParams as? FrameLayout.LayoutParams ?: return
        val top = if (shift) {
            // 略窄于实际可用宽度，宁可把横幅估高一点，也别让小窗压回横幅上。
            val hintWidth = (resources.configuration.screenWidthDp.coerceIn(1, 420) - 40).coerceAtLeast(1)
            meetingHint.measure(
                View.MeasureSpec.makeMeasureSpec(dp(hintWidth), View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
            )
            // 页头 48dp + 横幅 topMargin 6dp，再留 8dp 间距。
            dp(54) + meetingHint.measuredHeight + dp(8)
        } else dp(64)
        if (params.topMargin != top) {
            params.topMargin = top
            local.layoutParams = params
        }
        val touchParams = previewTouch.layoutParams as? FrameLayout.LayoutParams
        if (touchParams != null && touchParams.topMargin != top) {
            touchParams.topMargin = top
            previewTouch.layoutParams = touchParams
        }
    }

    private fun updateIdentity(showVideo: Boolean, active: Boolean) {
        val newVisibility = if (showVideo) GONE else VISIBLE
        if (identity.paddingTop == 0 || avatar.visibility != newVisibility) {
            avatar.visibility = newVisibility
            identity.gravity = if (showVideo) Gravity.START else Gravity.CENTER_HORIZONTAL
            identity.setPadding(dp(if (showVideo) 16 else 28), dp(if (showVideo || compact) 14 else 48),
                dp(if (showVideo) 128 else 28), 0)
            name.gravity = if (showVideo) Gravity.START else Gravity.CENTER
            name.textSize = if (showVideo) 20f else 28f
            val params = name.layoutParams as LinearLayout.LayoutParams
            params.topMargin = dp(if (showVideo) 0 else 25)
            name.layoutParams = params
        }
        val dotColor = if (active) ACTIVE else STATUS
        if (statusDot.backgroundTintList?.defaultColor != dotColor) {
            statusDot.background = rounded(Color.WHITE, 3)
            statusDot.backgroundTintList = ColorStateList.valueOf(dotColor)
            status.setTextColor(if (active) Color.WHITE else LABEL)
            status.textSize = if (active) 20f else 15f
        }
    }

    private fun updateAvatar(url: String) {
        if (url == avatarUrl) return
        avatarUrl = url
        avatarJob?.cancel()
        avatarImage.setImageDrawable(null)
        avatarImage.visibility = GONE
        initials.visibility = VISIBLE
        if (url.isEmpty()) { VoipBridge.avatarDiag("view url-empty"); return }
        VoipBridge.avatarDiag("view url=" + VoipBridge.avatarRefKind(url))
        avatarJob = CoroutineScope(Dispatchers.Main.immediate).launch {
            // 划掉进程后被推送拉起的冷启动首请求常撞上 4s 调用超时；重试几次再退回首字圆，
            // 否则一次瞬时失败会把真实头像永久钉成字母。
            for (attempt in 0 until 3) {
                if (attempt > 0) delay(700L * attempt)
                if (avatarUrl != url) return@launch
                val bitmap = VoipBridge.loadPeerAvatar(url, dp(104)) {
                    VoipBridge.avatarDiag("view " + VoipBridge.avatarRefKind(url) + " " + it)
                }
                if (bitmap != null) {
                    if (avatarUrl != url) return@launch
                    avatarImage.setImageBitmap(bitmap)
                    initials.visibility = GONE
                    avatarImage.visibility = VISIBLE
                    return@launch
                }
            }
        }
    }

    fun freezeVideoForExit(): Boolean {
        val hadVideo = remote.visibility == VISIBLE || local.visibility == VISIBLE
        if (hadVideo) {
            VoipBridge.freezeVideoForExit(remote)
            VoipBridge.freezeVideoForExit(local)
        }
        return hadVideo
    }

    fun release() {
        avatarJob?.cancel()
        VoipBridge.releaseVideoView(remote)
        VoipBridge.releaseVideoView(local)
    }

    private fun row(vararg controls: Control) = LinearLayout(context).apply {
        gravity = Gravity.CENTER
        for (button in controls) addView(button, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    }

    private fun control(icon: String, large: Boolean = false, dense: Boolean = false, action: () -> Unit) =
        Control(icon, if (compact) 48 else if (large) 72 else if (dense) 56 else 62, action)

    private inner class Control(
        private val defaultIcon: String,
        size: Int,
        action: () -> Unit,
    ) : LinearLayout(this@VoipNativeCallView.context) {
        private val picture = icon(defaultIcon)
        private val disc = FrameLayout(context).apply {
            isDuplicateParentStateEnabled = true
            val iconSize = dp(if (compact) 24 else 30)
            addView(picture, LayoutParams(iconSize, iconSize, Gravity.CENTER))
        }
        private val caption = label(13f).apply {
            maxLines = 2
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        private var shownIcon = defaultIcon
        private var shownColor = Color.TRANSPARENT
        private var shownSelected = false

        init {
            orientation = VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            minimumHeight = dp(if (compact) 76 else size + 44)
            isFocusable = true
            addView(disc, LayoutParams(dp(size), dp(size)))
            addView(caption, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
            setOnClickListener { action() }
        }

        override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(info)
            info.className = Button::class.java.name
        }

        override fun setEnabled(enabled: Boolean) {
            super.setEnabled(enabled)
            alpha = if (enabled) 1f else 0.55f
        }

        fun setCaptionShadow(enabled: Boolean) {
            caption.setVideoTextShadow(enabled)
        }

        fun update(labelKey: String, iconName: String = defaultIcon, color: Int = NEUTRAL, selected: Boolean = false) {
            val text = VoipBridge.label(labelKey)
            if (caption.text != text) {
                caption.text = text
                contentDescription = text
            }
            if (shownIcon != iconName) {
                picture.setImageResource(iconId(iconName))
                shownIcon = iconName
            }
            val fill = if (selected) Color.WHITE else color
            if (shownColor != fill || shownSelected != selected) {
                val mask = rounded(Color.WHITE, 40)
                disc.background = rounded(fill, 40)
                disc.foreground = RippleDrawable(ColorStateList.valueOf(0x33000000), null, mask)
                picture.imageTintList = ColorStateList.valueOf(if (selected) BACKDROP_BOTTOM else Color.WHITE)
                shownColor = fill
                shownSelected = selected
            }
        }
    }

    private fun icon(id: String) = ImageView(context).apply {
        setImageResource(iconId(id))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private fun iconId(name: String) = resources.getIdentifier("nuwax_voip_$name", "drawable", context.packageName)

    private fun label(size: Float, color: Int = Color.WHITE) = TextView(context).apply {
        textSize = size
        setTextColor(color)
        gravity = Gravity.CENTER
        ellipsize = TextUtils.TruncateAt.END
    }

    private fun hintButton(fill: Int, textColor: Int) = TextView(context).apply {
        gravity = Gravity.CENTER
        textSize = 13f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        setPadding(dp(16), dp(7), dp(16), dp(7))
        setTextColor(textColor)
        background = rounded(fill, 16)
        isFocusable = true
        isClickable = true
    }

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }

    private fun oval(color: Int) = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(color)
    }

    /** 默认头像底色：与 PC/App 同一哈希（首码点 * 31 % 8），空名回落第 0 色。 */
    private fun avatarToneOf(name: String): Int {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return AVATAR_TONES[0]
        val cp = Character.codePointAt(trimmed, 0)
        return AVATAR_TONES[Math.abs(cp * 31) % AVATAR_TONES.size]
    }

    private fun gradient(top: Int, bottom: Int) =
        GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(top, bottom))

    private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
}
