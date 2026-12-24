package com.nuwax.qa.pullhandoff

import android.app.Activity
import android.os.Bundle
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.nuwax.pullaction.PullActionCallback
import com.nuwax.pullaction.PullActionRegistry

class MainActivity : Activity() {
    private val callback = object : PullActionCallback {
        override fun onProgress(distance: Double, dragging: Boolean) {}
        override fun onTriggered() {}
        override fun onSettled(triggered: Boolean) {}
    }
    private fun attach(key: String, view: View): Boolean = PullActionRegistry.attach(key, view, 100, 200, "#ffffff", true, callback)
    private class FailOnceParent(activity: Activity) : FrameLayout(activity) {
        var failNext = false
        override fun addView(child: View?, index: Int, params: ViewGroup.LayoutParams?) {
            if (failNext) { failNext = false; throw IllegalStateException("injected wrapper failure") }
            super.addView(child, index, params)
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            val header = TextView(this).apply { textSize = 24f; text = "消息：Android 列表交接验证" }
            root.addView(header)
            val oldParent = FrameLayout(this)
            val newParent = FrameLayout(this)
            val oldList = ScrollView(this)
            val newList = ScrollView(this)
            val rows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            repeat(30) { rows.addView(TextView(this).apply { textSize = 19f; text = "会话 ${it + 1}：列表内容可见"; setPadding(18, 22, 18, 22) }) }
            newList.addView(rows)
            oldParent.addView(oldList)
            newParent.addView(newList)
            root.addView(newParent, LinearLayout.LayoutParams(-1, 0, 1f))
            setContentView(root)
            check(attach("partner-conv-stage-pull-A", oldList)) { "A attach" }
            check(attach("partner-conv-stage-pull-B", newList)) { "B attach" }
            val wrapper = newList.parent
            check(wrapper !== newParent && (wrapper as View).parent === newParent) { "B wrapper missing" }
            PullActionRegistry.detach("partner-conv-stage-pull-A")
            check(oldList.parent === oldParent) { "A not restored" }
            check(newList.parent === wrapper && (wrapper as View).parent === newParent) { "A detach removed B" }
            PullActionRegistry.setEnabled("partner-conv-stage-pull-B", false)
            PullActionRegistry.setEnabled("partner-conv-stage-pull-B", true)
            val failingParent = FailOnceParent(this)
            val failedList = ScrollView(this)
            failingParent.addView(failedList)
            failingParent.failNext = true
            check(!attach("partner-conv-stage-pull-C", failedList)) { "injected failure not reported" }
            check(failedList.parent === failingParent && failingParent.indexOfChild(failedList) == 0) { "failed attach lost list" }
            Log.i("PullHandoffQA", "PASS old detach preserves new wrapper; failed attach restores original parent")
            header.text = "验证通过：旧实例卸载后新列表仍可见"
        } catch (error: Throwable) {
            Log.e("PullHandoffQA", "FAIL", error)
            setContentView(TextView(this).apply { text = "验证失败: $error" })
        }
    }
}
