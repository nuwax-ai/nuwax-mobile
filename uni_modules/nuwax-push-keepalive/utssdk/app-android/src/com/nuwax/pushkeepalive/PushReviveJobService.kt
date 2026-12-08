package com.nuwax.pushkeepalive

import android.app.job.JobParameters
import android.app.job.JobService
import android.util.Log

/**
 * 划掉 App 后的拉活 Job（见 [PushReviveScheduler]）。
 *
 * Job 执行期间系统会给本 uid 临时放行，可以再次拉起个推服务。
 * 不创建 Activity、不发通知，界面无感知。
 */
class PushReviveJobService : JobService() {
    override fun onStartJob(params: JobParameters?): Boolean {
        val app = applicationContext
        try {
            if (!PushDeliverySession.isEnabled(app)) {
                PushReviveScheduler.cancel(app)
                return false
            }
            // 有 Activity 说明 App 还活着，不需要再做恢复；只续下一次兜底。
            if (PushBootstrap.isHeadless()) {
                PushBootstrap.request(app)
                Log.i(TAG, "revive job requested push connection")
            }
            PushReviveScheduler.afterJob(app)
        } catch (error: Throwable) {
            Log.w(TAG, "revive job failed type=${error.javaClass.simpleName}")
        }
        // 全部同步完成；失败也只等下一次 Job，不在 onStopJob 里重排。
        return false
    }

    override fun onStopJob(params: JobParameters?): Boolean = false

    private companion object {
        private const val TAG = "NuwaxPushKeepAlive"
    }
}
