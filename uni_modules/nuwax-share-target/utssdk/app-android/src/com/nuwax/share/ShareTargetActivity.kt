package com.nuwax.share

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import java.lang.ref.WeakReference

/**
 * 系统分享面板点「女娲伙伴」时启动的透明收件 Activity。
 *
 * 不走 Service / BroadcastReceiver：Android 10+ 对后台启动 Activity 有限制，
 * 必须由用户点击分享目标产生的 Activity 在存活期间完成导入并拉起主 App。
 */
@Suppress("DEPRECATION")
class ShareTargetActivity : Activity() {
    private var worker: Thread? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val shareIntent: Intent = intent
        val action = shareIntent.action
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
            finish()
            return
        }
        // 大文件复制可能持续数秒，先给用户一个轻量反馈，避免点完分享看起来没反应。
        Toast.makeText(this, "正在导入分享内容…", Toast.LENGTH_SHORT).show()
        val appContext = applicationContext
        val ref = WeakReference(this)
        worker = Thread({
            val ok = runCatching { ShareInbox.writeFromIntent(appContext, shareIntent) }.getOrDefault(false)
            val activity = ref.get()
            if (activity == null || activity.isFinishing || activity.isDestroyed) {
                return@Thread
            }
            activity.runOnUiThread {
                if (ok) {
                    activity.openMainApp()
                } else {
                    Toast.makeText(appContext, "暂不支持该分享内容", Toast.LENGTH_SHORT).show()
                }
                activity.finish()
            }
        }, "nuwax-share-target-import").apply { start() }
    }

    private fun openMainApp() {
        try {
            val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
            launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            startActivity(launch)
        } catch (error: Exception) {
            Log.w("NuwaxShareTarget", "launch main app failed: ${error.javaClass.simpleName}")
            Toast.makeText(applicationContext, "打开女娲伙伴失败", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        worker?.interrupt()
        worker = null
    }
}
