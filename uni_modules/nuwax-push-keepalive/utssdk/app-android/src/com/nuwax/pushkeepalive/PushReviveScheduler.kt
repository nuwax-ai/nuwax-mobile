package com.nuwax.pushkeepalive

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.util.Log

/**
 * 划掉 App 后的 JobScheduler 拉活兜底（仅 vendor == none 的设备启用）。
 *
 * 主路径仍是 START_STICKY：单次划掉约 1s 由 AMS 重建服务。但 AMS 的重启延迟会随
 * 连续被杀的次数递增（三星实测 4 倍递增，可达 4096000ms ≈ 68 分钟），这段时间里
 * 进程不在、离线推送全部收不到。这里补一个 one-shot Job 作为兜底：
 *
 * - 服务以 headless 方式回来（划掉后被拉活）→ 排 60s 后的 Job；
 * - Job 每次执行完，只要 App 还不在前台 → 10 分钟后再排一次；
 * - App 回到前台（App.uvue onShow）或退出登录 → 取消，不再唤醒。
 *
 * Job 执行期间系统会临时放行本 uid，因此可以再次拉起个推服务；全程无 Activity、
 * 无常驻通知，界面上无感知。Job 时间不精确（Doze 下可能延后），目标是「不再出现
 * 小时级静默」，不是替代 AMS 的秒级重建。
 */
object PushReviveScheduler {
    private const val TAG = "NuwaxPushKeepAlive"
    private const val JOB_ID = 4127568
    private const val PREFS = "nuwax-push-revive"
    private const val KEY_FOREGROUND = "foreground"
    private const val FIRST_DELAY_MS = 60_000L
    private const val HEARTBEAT_DELAY_MS = 10 * 60_000L

    /**
     * App 前后台切换（App.uvue onShow / onHide 调用）。
     * 前台取消兜底（此时不可能被划掉）；后台排一次 60s 兜底，之后由 Job 自己续。
     */
    @JvmStatic
    fun setForeground(context: Context, foreground: Boolean) {
        val app = context.applicationContext
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(KEY_FOREGROUND, foreground).apply()
        if (!PushDeliverySession.isEnabled(app)) {
            cancel(app)
            return
        }
        if (foreground) cancel(app) else arm(app, FIRST_DELAY_MS)
    }

    /** 服务每次启动：headless 立即补一个 60s 兜底；正常前台启动则清掉旧任务。 */
    @JvmStatic
    fun onServiceStart(context: Context, headless: Boolean) {
        val app = context.applicationContext
        if (!PushDeliverySession.isEnabled(app)) {
            cancel(app)
            return
        }
        if (headless) arm(app, FIRST_DELAY_MS) else cancel(app)
    }

    /** Job 执行完：不在前台就保持 10 分钟心跳，前台则结束。 */
    @JvmStatic
    fun afterJob(context: Context) {
        val app = context.applicationContext
        if (!PushDeliverySession.isEnabled(app) || isForeground(app)) {
            cancel(app)
            return
        }
        arm(app, HEARTBEAT_DELAY_MS)
    }

    @JvmStatic
    fun arm(context: Context, delayMs: Long) {
        val app = context.applicationContext
        if (!PushDeliverySession.isEnabled(app)) return
        try {
            val scheduler = app.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
            val info = JobInfo.Builder(JOB_ID, ComponentName(app, PushReviveJobService::class.java))
                .setMinimumLatency(delayMs.coerceAtLeast(0L))
                .setPersisted(false)
                .build()
            if (scheduler.schedule(info) != JobScheduler.RESULT_SUCCESS) {
                Log.w(TAG, "revive job schedule failed")
            }
        } catch (error: Exception) {
            Log.w(TAG, "revive job failed delay=$delayMs type=${error.javaClass.simpleName}")
        }
    }

    @JvmStatic
    fun cancel(context: Context) {
        try {
            val scheduler = context.applicationContext
                .getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
            scheduler.cancel(JOB_ID)
        } catch (_: Exception) {
        }
    }

    private fun isForeground(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_FOREGROUND, true)
}
