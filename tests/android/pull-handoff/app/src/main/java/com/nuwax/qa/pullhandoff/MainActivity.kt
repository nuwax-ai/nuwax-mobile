package com.nuwax.qa.pullhandoff

import android.app.Activity
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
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

    private fun checkImmediateHit() {
        val parent = FrameLayout(this).apply { setPadding(8, 12, 16, 20) }
        // SmartRefreshLayout 在 onAttachedToWindow 中识别滚动内容。
        addContentView(parent, ViewGroup.LayoutParams(-1, -1))
        check(parent.isAttachedToWindow)
        var downs = 0
        val list = ScrollView(this).apply {
            addView(View(this@MainActivity).apply {
                minimumHeight = 1400
                setOnTouchListener { _, ev ->
                    if (ev.actionMasked == MotionEvent.ACTION_DOWN) downs++
                    true
                }
            })
        }
        parent.addView(list, FrameLayout.LayoutParams(-1, -1))
        fun layout(height: Int) {
            parent.measure(
                View.MeasureSpec.makeMeasureSpec(504, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY)
            )
            parent.layout(0, 0, 504, height)
        }
        layout(752)
        check(list.getChildAt(0).height >= 720)
        val key = "visible-viewport"
        check(PullActionRegistry.attach(key, list, 100, 200, "#ffffff", true, callback, fillParent = true))
        val wrapper = list.parent as View
        // 不推进下一轮父布局。必须从真实父容器命中子行，不能直接给列表派事件。
        val now = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val ev = MotionEvent.obtain(now, now, action, 120f, 96f, 0)
            try { parent.dispatchTouchEvent(ev) } finally { ev.recycle() }
        }
        check(downs == 1) { "row missed before next layout: ${wrapper.width}x${wrapper.height}" }
        check(wrapper.left == 8 && wrapper.top == 12 && wrapper.width == 480 && wrapper.height == 720)
        layout(992)
        check(wrapper.height == 960 && list.height == 960)
        PullActionRegistry.detach(key)
        (parent.parent as ViewGroup).removeView(parent)
    }

    private fun checkViewportResize() {
        val parent = FrameLayout(this)
        val list = ScrollView(this).apply { addView(TextView(this@MainActivity).apply { text = "会话" }) }
        parent.addView(list, FrameLayout.LayoutParams(0, 0))
        val key = "conversation-viewport"
        check(PullActionRegistry.attach(key, list, 100, 200, "#ffffff", true, callback, fillParent = true))
        val wrapper = list.parent as View
        check(wrapper !== parent)
        // 模拟 uni 在下拉壳挂载后才更新列表尺寸，随后可用视口再次变化。
        for (viewportHeight in listOf(720, 960)) {
            val widthSpec = View.MeasureSpec.makeMeasureSpec(480, View.MeasureSpec.EXACTLY)
            val heightSpec = View.MeasureSpec.makeMeasureSpec(viewportHeight, View.MeasureSpec.EXACTLY)
            list.measure(widthSpec, heightSpec)
            list.layout(0, 0, 480, viewportHeight)
            list.layoutParams = list.layoutParams.apply { width = 480; height = viewportHeight }
            parent.measure(widthSpec, heightSpec)
            parent.layout(0, 0, 480, viewportHeight)
            check(wrapper.height == viewportHeight && wrapper.width == 480 && list.height == viewportHeight) {
                "expected 480x$viewportHeight, wrapper ${wrapper.width}x${wrapper.height}, list ${list.width}x${list.height}"
            }
        }
        PullActionRegistry.detach(key)
        check(list.parent === parent && list.layoutParams.height != 0) { "restored zero height" }
    }

    private class FailOnceParent(activity: Activity) : FrameLayout(activity) {
        var failNext = false
        override fun addView(child: View?, index: Int, params: ViewGroup.LayoutParams?) {
            if (failNext) { failNext = false; throw IllegalStateException("injected wrapper failure") }
            super.addView(child, index, params)
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.decorView.post { runChecks() }
    }

    private fun runChecks() {
        try {
            checkImmediateHit()
            checkViewportResize()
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
            Log.i("PullHandoffQA", "PASS immediate hit; viewport resize; old detach preserves new wrapper; failed attach restores original parent")
            header.text = "验证通过：旧实例卸载后新列表仍可见"
        } catch (error: Throwable) {
            Log.e("PullHandoffQA", "FAIL", error)
            setContentView(TextView(this).apply { text = "验证失败: $error" })
        }
    }
}
