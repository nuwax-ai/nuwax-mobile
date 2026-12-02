package com.nuwax.livekit

import io.livekit.android.room.track.video.NoDropVideoProcessor
import livekit.org.webrtc.VideoFrame
import livekit.org.webrtc.VideoSink
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Re-emits the latest screen frame while MediaProjection is idle.
 *
 * Android screen capture is damage-driven on some devices: a completely static display may
 * produce no new frames. A receiver that subscribes during that period therefore has no frame on
 * which WebRTC can satisfy its key-frame request and renders black until the sharer touches the
 * screen. One repeated frame per second is enough to service PLIs without turning a static screen
 * into a 30 fps stream.
 */
class MeetingScreenShareKeepAliveProcessor : NoDropVideoProcessor(), AutoCloseable {
  private val frameLock = Any()
  private var videoSink: VideoSink? = null
  private var lastBuffer: VideoFrame.I420Buffer? = null
  private var lastRotation = 0
  private var lastSourceFrameAtNs = 0L
  private var captureRunning = false
  private var closed = false
  private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { task ->
    Thread(task, "MeetingScreenShareKeepAlive").apply { isDaemon = true }
  }

  init {
    scheduler.scheduleAtFixedRate(::emitIdleFrame, 1, 1, TimeUnit.SECONDS)
  }

  override fun setSink(sink: VideoSink?) {
    synchronized(frameLock) {
      if (!closed) videoSink = sink
    }
  }

  override fun onCapturerStarted(started: Boolean) {
    synchronized(frameLock) {
      if (!closed) captureRunning = started
    }
  }

  override fun onCapturerStopped() {
    synchronized(frameLock) {
      captureRunning = false
      clearFrameLocked()
    }
  }

  override fun onFrameCaptured(frame: VideoFrame) {
    // SurfaceTextureHelper cannot deliver the next frame while its texture is retained.
    // Cache the CPU buffer and deliver the original frame to the normal encoder path.
    val buffer = frame.buffer.toI420()
    val sink = synchronized(frameLock) {
      if (closed || !captureRunning) {
        buffer?.release()
        return
      }
      lastBuffer?.release()
      lastBuffer = buffer
      lastRotation = frame.rotation
      lastSourceFrameAtNs = System.nanoTime()
      videoSink
    }
    sink?.onFrame(frame)
  }

  private fun emitIdleFrame() {
    val snapshot = synchronized(frameLock) {
      val buffer = lastBuffer
      if (closed || !captureRunning || buffer == null ||
        System.nanoTime() - lastSourceFrameAtNs < IDLE_FRAME_AFTER_NS
      ) {
        null
      } else {
        buffer.retain()
        Triple(videoSink, buffer, lastRotation)
      }
    } ?: return

    val repeated = VideoFrame(snapshot.second, snapshot.third, System.nanoTime())
    try {
      snapshot.first?.onFrame(repeated)
    } finally {
      repeated.release()
    }
  }

  override fun close() {
    synchronized(frameLock) {
      if (closed) return
      closed = true
      captureRunning = false
      videoSink = null
      clearFrameLocked()
    }
    scheduler.shutdownNow()
  }

  private fun clearFrameLocked() {
    lastBuffer?.release()
    lastBuffer = null
    lastSourceFrameAtNs = 0L
  }

  private companion object {
    const val IDLE_FRAME_AFTER_NS = 750_000_000L
  }
}
