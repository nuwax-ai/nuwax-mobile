package com.nuwax.chatvideo

import android.app.Activity
import android.view.MotionEvent
import android.view.Window
import kotlin.math.abs

interface ChatVideoGestureCallback {
    fun onDismiss()
}

/** 只观察事件，所有事件仍交给播放器；底部控制区域与多指操作不触发退出。 */
private class GestureObserver(
    private val window: Window,
    val original: Window.Callback,
    private val callback: ChatVideoGestureCallback
) : Window.Callback by original {
    private var enabled = true
    private var armed = false
    private var startX = 0f
    private var startY = 0f
    private var startTime = 0L

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (!enabled) return original.dispatchTouchEvent(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                startX = event.rawX
                startY = event.rawY
                startTime = event.eventTime
                armed = event.pointerCount == 1 && startY < window.decorView.height * 0.82f
            }
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> armed = false
        }
        val dismiss = event.actionMasked == MotionEvent.ACTION_UP && armed &&
            event.eventTime - startTime <= 1200 &&
            event.rawY - startY >= 80f * window.context.resources.displayMetrics.density &&
            abs(event.rawX - startX) <= (event.rawY - startY) * 0.6f
        if (event.actionMasked == MotionEvent.ACTION_UP) armed = false
        val handled = original.dispatchTouchEvent(event)
        if (dismiss) callback.onDismiss()
        return handled
    }

    fun deactivate() { enabled = false }
}

object ChatVideoGestureRegistry {
    private var window: Window? = null
    private var observer: GestureObserver? = null

    @JvmStatic fun attach(activity: Activity, callback: ChatVideoGestureCallback): Boolean {
        detach()
        val target = activity.window ?: return false
        val original = target.callback ?: return false
        val next = GestureObserver(target, original, callback)
        window = target
        observer = next
        target.callback = next
        return true
    }

    @JvmStatic fun detach() {
        val currentWindow = window
        val currentObserver = observer
        window = null
        observer = null
        currentObserver?.deactivate()
        if (currentWindow != null && currentObserver != null && currentWindow.callback === currentObserver) {
            currentWindow.callback = currentObserver.original
        }
    }
}
