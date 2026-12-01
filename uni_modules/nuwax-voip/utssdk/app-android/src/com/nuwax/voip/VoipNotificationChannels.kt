package com.nuwax.voip

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.provider.Settings

/** Separate the ringing call from silent call progress. Existing user choices remain authoritative. */
internal object VoipNotificationChannels {
    private const val LEGACY = "nuwax-voip"
    private const val PREVIOUS_INCOMING = "nuwax-voip-incoming-v1"
    const val PRESENTED_INCOMING = "nuwax-voip-incoming-presented-v1"
    const val INCOMING = "nuwax-voip-incoming-v2"
    /**
     * v2：重要性由 LOW 提到 DEFAULT。One UI 对低重要性通知使用精简布局，
     * CallStyle 的通话样式（圆形 person 头像/挂断按钮）会被降级成普通通知（方形大图 + 应用徽标）。
     * 渠道创建后重要性只能由用户改，故必须换 id 让新设置生效。
     */
    const val ONGOING = "nuwax-voip-ongoing-v2"

    fun incoming(manager: NotificationManager): NotificationChannel? =
        manager.getNotificationChannel(INCOMING) ?: manager.getNotificationChannel(PREVIOUS_INCOMING) ?: manager.getNotificationChannel(LEGACY)

    fun resourceLabel(context: Context, resource: String): String {
        val id = context.resources.getIdentifier(resource, "string", context.packageName)
        check(id != 0) { "Missing packaged call notification label" }
        return context.getString(id)
    }

    fun presentedIncoming(context: Context): String {
        val manager = context.getSystemService(NotificationManager::class.java)
        val incoming = manager.getNotificationChannel(INCOMING) ?: return INCOMING
        // Keep using the invitation channel if the user has already reduced its importance.
        if (incoming.importance <= NotificationManager.IMPORTANCE_DEFAULT) return INCOMING
        if (manager.getNotificationChannel(PRESENTED_INCOMING) == null) {
            val channel = NotificationChannel(PRESENTED_INCOMING,
                resourceLabel(context, "nuwax_voip_presented_incoming_channel"), NotificationManager.IMPORTANCE_DEFAULT)
            channel.setSound(incoming.sound, incoming.audioAttributes)
            incoming.vibrationPattern?.let { channel.vibrationPattern = it }
            channel.enableVibration(incoming.shouldVibrate())
            channel.lockscreenVisibility = incoming.lockscreenVisibility
            channel.setShowBadge(incoming.canShowBadge())
            incoming.group?.let { channel.group = it }
            channel.setBypassDnd(incoming.canBypassDnd())
            manager.createNotificationChannel(channel)
        }
        return PRESENTED_INCOMING
    }

    fun ensure(context: Context, name: String, incomingName: String) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(INCOMING) == null) {
            val legacy = manager.getNotificationChannel(PREVIOUS_INCOMING) ?: manager.getNotificationChannel(LEGACY)
            val userSound = if (Build.VERSION.SDK_INT >= 30) legacy?.hasUserSetSound() else null
            val bundled = "android.resource://${context.packageName}/raw/nuwax_voip_ring"
            check(context.resources.getIdentifier("nuwax_voip_ring", "raw", context.packageName) != 0) { "Missing packaged call ringtone" }
            val uri = VoipCallPolicy.invitationSound(legacy != null, legacy?.sound?.toString(), userSound,
                setOf(Settings.System.DEFAULT_NOTIFICATION_URI.toString(), Settings.System.DEFAULT_RINGTONE_URI.toString()), bundled)
            val channel = NotificationChannel(INCOMING, incomingName, legacy?.importance ?: NotificationManager.IMPORTANCE_HIGH)
            channel.setSound(uri?.let(Uri::parse), AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            // A silent/blocked legacy channel stays silent/blocked; never delete it or override the user.
            channel.enableVibration(legacy?.shouldVibrate() ?: true)
            legacy?.vibrationPattern?.let { channel.vibrationPattern = it }
            channel.enableLights(legacy?.shouldShowLights() ?: false)
            if (legacy != null) {
                channel.lightColor = legacy.lightColor
                channel.lockscreenVisibility = legacy.lockscreenVisibility
                channel.setShowBadge(legacy.canShowBadge())
                if (legacy.group != null) channel.group = legacy.group
            }
            manager.createNotificationChannel(channel)
        }
        // Channel names can be localized/clarified without replacing any user-controlled settings.
        manager.getNotificationChannel(INCOMING)?.let { channel ->
            if (channel.name.toString() != incomingName) { channel.name = incomingName; manager.createNotificationChannel(channel) }
        }
        if (manager.getNotificationChannel(ONGOING) == null) {
            val channel = NotificationChannel(ONGOING, name, NotificationManager.IMPORTANCE_DEFAULT)
            channel.setSound(null, null)
            channel.enableVibration(false)
            manager.createNotificationChannel(channel)
        }
        manager.getNotificationChannel(ONGOING)?.let { channel ->
            if (channel.name.toString() != name) { channel.name = name; manager.createNotificationChannel(channel) }
        }
    }
}
