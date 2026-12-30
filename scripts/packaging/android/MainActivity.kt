package com.nuwax.app

import android.app.ActivityManager
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import io.dcloud.uniapp.sdk.UniAppXSDK
import io.dcloud.uts.UTSAndroid

/** 离线包的桌面入口。UniAppXSDK.start 会新建业务宿主，不能用来唤醒已有聊天页。 */
class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ConversationPageRestore.install(application)
        if (!resumeExistingPage()) UniAppXSDK.start(null, this)
        finish()
    }

    @Suppress("DEPRECATION")
    private fun resumeExistingPage(): Boolean {
        // 冷启动或仅推送服务存活时 currentApp 尚未初始化。只认业务页，不能把
        // 分享、来电等临时 Activity 当作已经启动的主界面。
        val page = runCatching { UTSAndroid.getTopPageActivity() }.getOrNull() ?: return false
        if (page.isFinishing || page.isDestroyed) return false
        val existingTask = page.taskId
        if (existingTask < 0) return false
        // 同一任务中结束跳板即可露出原页面，不能 CLEAR_TOP 清掉聊天。
        if (existingTask == taskId) return true
        return runCatching {
            val manager = getSystemService(ActivityManager::class.java)
            val task = manager.appTasks.firstOrNull { it.taskInfo.id == existingTask }
                ?: return@runCatching false
            task.moveToFront()
            true
        }.getOrDefault(false)
    }
}
