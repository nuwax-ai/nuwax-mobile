package com.nuwax.livekit

import android.content.Context
import android.graphics.Color
import android.os.Build
import android.view.MotionEvent
import android.view.ScaleGestureDetector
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
  private var zoomEnabled = false
  private var zoom = 1f
  private var lastX = 0f
  private var lastY = 0f

  private val pinchDetector by lazy {
    ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
      override fun onScale(detector: ScaleGestureDetector): Boolean {
        val nextZoom = (zoom * detector.scaleFactor).coerceIn(1f, 4f)
        val ratio = nextZoom / zoom
        val focusX = detector.focusX - width / 2f
        val focusY = detector.focusY - height / 2f
        zoom = nextZoom
        applyZoom(
          focusX + (renderer.translationX - focusX) * ratio,
          focusY + (renderer.translationY - focusY) * ratio,
        )
        return true
      }
    }).apply {
      setQuickScaleEnabled(false)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) setStylusScaleEnabled(false)
    }
  }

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

  fun setZoomEnabled(enabled: Boolean) {
    if (!zoomEnabled && !enabled) return
    zoomEnabled = enabled
    clipToOutline = enabled
    // 远端宫格与全屏共用渲染器，每次重新绑定都从完整画面开始。
    zoom = 1f
    applyZoom(0f, 0f)
  }

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean =
    zoomEnabled || super.onInterceptTouchEvent(event)

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!zoomEnabled) return super.onTouchEvent(event)
    pinchDetector.onTouchEvent(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        lastX = event.x
        lastY = event.y
      }
      MotionEvent.ACTION_POINTER_UP -> if (event.pointerCount == 2) {
        val remaining = 1 - event.actionIndex
        lastX = event.getX(remaining)
        lastY = event.getY(remaining)
      }
      MotionEvent.ACTION_MOVE -> if (event.pointerCount == 1 && zoom > 1f) {
        applyZoom(renderer.translationX + event.x - lastX, renderer.translationY + event.y - lastY)
        lastX = event.x
        lastY = event.y
      }
    }
    return true
  }

  private fun applyZoom(x: Float, y: Float) {
    val maxX = ((renderer.width * zoom - width) / 2f).coerceAtLeast(0f)
    val maxY = ((renderer.height * zoom - height) / 2f).coerceAtLeast(0f)
    renderer.scaleX = zoom
    renderer.scaleY = zoom
    renderer.translationX = x.coerceIn(-maxX, maxX)
    renderer.translationY = y.coerceIn(-maxY, maxY)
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
    if (zoomEnabled) applyZoom(renderer.translationX, renderer.translationY)
  }
}
