package com.nuwax.livekit

import android.content.Context
import android.graphics.Color
import android.view.View
import android.widget.FrameLayout
import io.livekit.android.renderer.TextureViewRenderer
import kotlin.math.roundToInt

/**
 * native-view 固定宫格外框；内部 TextureView 按真实视频帧比例布局。
 *
 * TextureViewRenderer.setScalingType(FIT) 只影响测量，遇到 EXACTLY 的宫格尺寸仍会
 * 被强制拉满并裁切。把黑底外框与渲染视图分开，才能完整显示横屏画面；保留 TextureView
 * 避免 SurfaceView 在 native-view 下接收共享画面时的黑屏问题。
 */
internal class MeetingVideoView(context: Context) : FrameLayout(context) {
  private var fit = false
  private var frameWidth = 0
  private var frameHeight = 0

  val renderer: TextureViewRenderer = object : TextureViewRenderer(context) {
    override fun onFrameResolutionChanged(videoWidth: Int, videoHeight: Int, rotation: Int) {
      super.onFrameResolutionChanged(videoWidth, videoHeight, rotation)
      // 回调来自渲染线程，布局状态只在主线程修改；宽高必须计入 WebRTC 的旋转信息。
      val width = if (rotation % 180 == 0) videoWidth else videoHeight
      val height = if (rotation % 180 == 0) videoHeight else videoWidth
      this@MeetingVideoView.post {
        if (frameWidth != width || frameHeight != height) {
          frameWidth = width
          frameHeight = height
          this@MeetingVideoView.requestLayout()
        }
      }
    }
  }

  init {
    setBackgroundColor(Color.BLACK)
    addView(renderer, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun setFit(enabled: Boolean) {
    if (fit == enabled) return
    fit = enabled
    requestLayout()
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    var videoWidth = measuredWidth
    var videoHeight = measuredHeight
    if (fit && frameWidth > 0 && frameHeight > 0 && videoWidth > 0 && videoHeight > 0) {
      val scale = minOf(videoWidth.toDouble() / frameWidth, videoHeight.toDouble() / frameHeight)
      videoWidth = (frameWidth * scale).roundToInt().coerceIn(1, measuredWidth)
      videoHeight = (frameHeight * scale).roundToInt().coerceIn(1, measuredHeight)
    }
    // 内层的布局比例与视频一致时，EGL 不再把横屏帧裁成竖屏；fill 时仍吃满整个格子。
    renderer.measure(
      View.MeasureSpec.makeMeasureSpec(videoWidth, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(videoHeight, View.MeasureSpec.EXACTLY),
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val x = (right - left - renderer.measuredWidth) / 2
    val y = (bottom - top - renderer.measuredHeight) / 2
    renderer.layout(x, y, x + renderer.measuredWidth, y + renderer.measuredHeight)
  }
}
