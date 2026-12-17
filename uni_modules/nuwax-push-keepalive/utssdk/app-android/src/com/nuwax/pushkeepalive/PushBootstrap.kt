package com.nuwax.pushkeepalive

import android.content.Context
import android.content.Intent
import android.util.Log
import io.dcloud.uts.UTSAndroid

/**
 * 服务 / Job 共用的恢复入口：装 DCloud 回调桥、初始化个推、拉起个推服务。
 *
 * 只做「让个推自己重连长连接」，不碰业务状态、不创建 Activity、不发通知。
 * 进程能否恢复、恢复得多快取决于调用方（STICKY 由 AMS 调度，Job 由本模块调度）。
 *
 * 个推 SDK 由基座 uni-push 模块提供，这里一律反射调用：HBuilderX 编译 uts 插件时
 * 只认 dependencies 里的 implementation 坐标，带闭包的 compileOnly 写法会被
 * 拼成非法 Gradle 行（addPrefix），依赖进不了编译类路径，直接 import 会报
 * 「找不到名称 igexin / PushManager」。反射可让编译期不依赖 gtsdk，
 * 运行时从基座取类，与 [ImHeadlessPush] 的做法一致。
 */
internal object PushBootstrap {
    private const val TAG = "NuwaxPush"
    private const val GETUI_SERVICE = "uts.sdk.modules.DCloudUniPush.UniPushService"
    private const val GETUI_PUSH_MANAGER = "com.igexin.sdk.PushManager"

    fun request(context: Context): Boolean {
        val app = context.applicationContext
        PushRuntime.installDCloudBridge(app)
        initializeGetui(app)
        return app.startService(Intent().setClassName(app.packageName, GETUI_SERVICE)) != null
    }

    /**
     * 反射调用 PushManager.getInstance().initialize(app)。
     * 基座缺该类时只记日志，仍尝试拉起服务，避免保活链路整体中断。
     */
    private fun initializeGetui(app: Context) {
        runCatching {
            val type = Class.forName(GETUI_PUSH_MANAGER)
            val instance = type.getMethod("getInstance").invoke(null)
            type.getMethod("initialize", Context::class.java).invoke(instance, app)
        }.onFailure {
            Log.w(TAG, "getui init failed: ${it.javaClass.simpleName}")
        }
    }

    /**
     * 无 Activity 的进程恢复（划掉后由 STICKY / Job 拉起）。
     * 运行时尚未初始化时 getUniActivity() 会抛 UninitializedPropertyAccessException，
     * 这种状态本身就是 headless，按 true 处理。
     */
    fun isHeadless(): Boolean =
        runCatching { UTSAndroid.getUniActivity() == null }.getOrDefault(true)
}
