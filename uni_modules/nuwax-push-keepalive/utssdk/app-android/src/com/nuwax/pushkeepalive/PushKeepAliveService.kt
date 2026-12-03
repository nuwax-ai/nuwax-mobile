package com.nuwax.pushkeepalive

import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log

/**
 * 非厂商通道的恢复入口。STICKY 只请求系统重建服务，不保证重启时间或联网。
 * 在主进程调用官方初始化入口；无 Activity 收包/展示由 DCloud 回调桥处理。
 * 不使用 PushCoreLoader 等私有入口，不把普通 UniPushService 当作前台服务启动。
 */
class PushKeepAliveService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var lastRequestedAt = 0L
    private var retryCount = 0
    private val retry = Runnable { requestPushConnection("retry") }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!PushDeliverySession.isEnabled(this)) {
            PushReviveScheduler.cancel(this)
            stopSelf()
            return START_NOT_STICKY
        }
        // headless 恢复时补一个 60s 的 Job 兜底：AMS 的重启延迟会随连续被划掉的次数
        // 递增（三星实测可达 68 分钟），Job 用来把这段静默压到分钟级。
        PushReviveScheduler.onServiceStart(this, PushBootstrap.isHeadless())
        requestPushConnection(if (intent == null) "sticky-restart" else "start")
        return START_STICKY
    }

    // 这是任务移除回调，不是 stopService/force-stop 的通用兜底。
    // 三星实测该回调可能来不及送达（进程直接被 kill），所以这里只当额外保险，
    // 真正的兜底由 onStartCommand 的 headless 判断和 Job 心跳承担。
    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        PushReviveScheduler.arm(this, 60_000L)
        requestPushConnection("task-removed")
    }

    override fun onDestroy() {
        handler.removeCallbacks(retry)
        super.onDestroy()
    }

    private fun requestPushConnection(reason: String) {
        if (!PushDeliverySession.isEnabled(this)) {
            handler.removeCallbacks(retry)
            stopSelf()
            return
        }
        val now = SystemClock.elapsedRealtime()
        if (lastRequestedAt > 0 && now - lastRequestedAt < 10_000L) return
        if (reason != "retry") retryCount = 0
        handler.removeCallbacks(retry)
        try {
            check(PushBootstrap.request(applicationContext)) { "Getui service was not resolved" }
            lastRequestedAt = now
            retryCount = 0
        } catch (error: Exception) {
            Log.w(TAG, "connection request failed reason=$reason type=${error.javaClass.simpleName}")
            // 仅重试明确失败；不无限拉活、不轮询 SDK 私有状态。下次前台调用仍可再试。
            if (retryCount < 3) {
                retryCount++
                handler.postDelayed(retry, retryCount * 5_000L)
            }
        }
    }

    companion object {
        private const val TAG = "NuwaxPushKeepAlive"
    }
}
