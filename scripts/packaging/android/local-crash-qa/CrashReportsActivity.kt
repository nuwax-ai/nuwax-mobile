package com.nuwax.qa.localcrash

import android.widget.Button
import android.widget.LinearLayout
import android.widget.Toast

class CrashReportsActivity : CrashLogViewerActivity() {
    override fun addTestControls(content: LinearLayout) {
        val test = Button(this).apply {
            text = "进入业务页，两分钟内断开 USB 触发一次测试崩溃"
            setOnClickListener {
                if (DisconnectedCrashTest.arm(this@CrashReportsActivity)) {
                    startActivity(android.content.Intent(this@CrashReportsActivity, MainActivity::class.java))
                    finish()
                } else {
                    Toast.makeText(context, "请先连接 USB，再启动本次测试", Toast.LENGTH_LONG).show()
                }
            }
        }
        content.addView(test)
    }
}
