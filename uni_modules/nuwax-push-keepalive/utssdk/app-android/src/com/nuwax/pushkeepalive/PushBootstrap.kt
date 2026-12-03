package com.nuwax.pushkeepalive

import android.content.Context
import android.content.Intent
import com.igexin.sdk.PushManager
import io.dcloud.uts.UTSAndroid

/**
 * 服务 / Job 共用的恢复入口：装 DCloud 回调桥、初始化个推、拉起个推服务。
 *
 * 只做「让个推自己重连长连接」，不碰业务状态、不创建 Activity、不发通知。
 * 进程能否恢复、恢复得多快取决于调用方（STICKY 由 AMS 调度，Job 由本模块调度）。
 */
internal object PushBootstrap {
    private const val GETUI_SERVICE = "uts.sdk.modules.DCloudUniPush.UniPushService"

    fun request(context: Context): Boolean {
        val app = context.applicationContext
        PushRuntime.installDCloudBridge(app)
        PushManager.getInstance().initialize(app)
        return app.startService(Intent().setClassName(app.packageName, GETUI_SERVICE)) != null
    }

    /**
     * 无 Activity 的进程恢复（划掉后由 STICKY / Job 拉起）。
     * 运行时尚未初始化时 getUniActivity() 会抛 UninitializedPropertyAccessException，
     * 这种状态本身就是 headless，按 true 处理。
     */
    fun isHeadless(): Boolean =
        runCatching { UTSAndroid.getUniActivity() == null }.getOrDefault(true)
}
