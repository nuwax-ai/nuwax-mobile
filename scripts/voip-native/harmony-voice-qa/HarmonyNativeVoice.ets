import { common } from '@kit.AbilityKit'
import { audio } from '@kit.AudioKit'
import { VoipBridge } from '@uni_modules/nuwax-voip'
import { EntryVoipBackgroundTask, HarmonyCallSession, HarmonyMicrophone } from '@uni_modules/nuwax-livekit'
import rtc from 'libnuwax_harmony_rtc.so'

class VoiceSession {
  capturer: audio.AudioCapturer | null = null
  renderer: audio.AudioRenderer | null = null
  pollTimer = -1
  peerAbsentSince = 0
  audioStartup: Promise<void> | null = null
  captureStartup: Promise<void> | null = null
  playbackStartup: Promise<void> | null = null
  taskStartup: Promise<void> | null = null
  connected = false
  peerReady = false
  backgroundTask = false
  muted = false
  micFailed = false
  foreground = false
  taskRevoked = false
  readonly microphone: HarmonyMicrophone | undefined
  readonly callSession: HarmonyCallSession | undefined
  readonly attempt: number
  readonly generation: number = VoipBridge.generation
  readonly context: common.UIAbilityContext
  readonly callId: string
  readonly owner: string
  readonly handle: number
  constructor(context: common.UIAbilityContext, callId: string, handle: number, attempt: number, owner: string) {
    this.context = context
    this.callId = callId
    this.owner = owner
    this.handle = handle
    this.attempt = attempt
    // 视频来电在窗口就绪前也会临时使用原生音频，仍由原来的交接流程管理。
    if (VoipBridge.current?.mediaType === 'audio') {
      this.microphone = new HarmonyMicrophone(context)
      this.callSession = new HarmonyCallSession(context, 'nuwax-voice')
    }
  }
}

export class HarmonyNativeVoice {
  static current: VoiceSession | null = null
  static cleanup: Promise<void> | null = null
  private static attempts = 0

  private static live(session: VoiceSession): boolean {
    return HarmonyNativeVoice.current === session && VoipBridge.generation === session.generation &&
      VoipBridge.current?.callId === session.callId && VoipBridge.nativeVoiceCallId === session.callId
  }

  private static foreground(): boolean {
    return VoipBridge.mediaForeground || !VoipBridge.background
  }

  static async start(context: common.UIAbilityContext, callId: string, endpoint: string,
    token: string): Promise<void> {
    const generation = VoipBridge.generation
    const needed = (): boolean => VoipBridge.generation === generation && VoipBridge.current?.callId === callId &&
      VoipBridge.nativeVoiceCallId === callId
    if (HarmonyNativeVoice.cleanup) await HarmonyNativeVoice.cleanup
    if (!needed()) return
    const owner = 'voice:' + generation + ':' + callId
    const taskOwned = await EntryVoipBackgroundTask.acquire(owner, context, needed)
    if (!needed()) {
      if (taskOwned) await EntryVoipBackgroundTask.release(owner)
      return
    }
    if (!taskOwned) throw new Error('CALL_NATIVE_AUDIO_BACKGROUND_DENIED')
    const active = HarmonyNativeVoice.current
    if (active) {
      if (active.callId === callId && active.generation === generation) return
      await EntryVoipBackgroundTask.release(owner)
      throw new Error('CALL_NATIVE_AUDIO_BUSY')
    }
    let handle = 0
    try { handle = rtc.start(endpoint, token) } catch (error) {
      await EntryVoipBackgroundTask.release(owner)
      throw error as Error
    }
    if (!handle) {
      await EntryVoipBackgroundTask.release(owner)
      throw new Error('CALL_NATIVE_AUDIO_START_FAILED')
    }
    const session = new VoiceSession(context, callId, handle, ++HarmonyNativeVoice.attempts, owner)
    session.backgroundTask = true
    session.foreground = HarmonyNativeVoice.foreground()
    HarmonyNativeVoice.current = session
    if (session.microphone) {
      EntryVoipBackgroundTask.voiceObserver = (event: string, reason: number) => {
        if (!HarmonyNativeVoice.live(session)) return
        VoipBridge.microphoneDiagnostic(event, session.attempt)
        if (event === 'task_cancel') {
          session.taskRevoked = reason !== 1 && reason !== 3
          // 后续会议可能独立申请另一项任务，不能让它的事件重启用户已取消的通话任务。
          if (!session.taskRevoked) EntryVoipBackgroundTask.voiceObserver = undefined
        }
        if (event === 'task_active') HarmonyNativeVoice.updateCallSession(session, true)
      }
      VoipBridge.microphoneDiagnostic('task_ready', session.attempt)
    }
    try {
      if (!VoipBridge.microphone) HarmonyNativeVoice.mute(true)
      const audioStartup = HarmonyNativeVoice.startAudio(session)
      session.audioStartup = audioStartup
      await audioStartup
    } catch (error) {
      if (HarmonyNativeVoice.current !== session) return
      await HarmonyNativeVoice.stop()
      throw new Error('CALL_NATIVE_AUDIO_FAILED')
    }
  }

  static async startAudio(session: VoiceSession): Promise<void> {
    const handle = session.handle
    const stream: audio.AudioStreamInfo = {
      samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_48000,
      channels: audio.AudioChannel.CHANNEL_1,
      sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
      encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW
    }
    const capturer = await audio.createAudioCapturer({
      streamInfo: stream,
      capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_COMMUNICATION, capturerFlags: 0 }
    })
    if (HarmonyNativeVoice.current !== session) {
      await HarmonyNativeVoice.releaseResource(session, 'capturer', () => capturer.release())
      return
    }
    session.capturer = capturer
    const captureStartup = HarmonyNativeVoice.startCapture(session, capturer)
    session.captureStartup = captureStartup
    await captureStartup
    if (HarmonyNativeVoice.current !== session) return
    const renderer = await audio.createAudioRenderer({
      streamInfo: stream,
      rendererInfo: { usage: audio.StreamUsage.STREAM_USAGE_VOICE_COMMUNICATION, rendererFlags: 0 }
    })
    if (HarmonyNativeVoice.current !== session) {
      await HarmonyNativeVoice.releaseResource(session, 'renderer', () => renderer.release())
      return
    }
    session.renderer = renderer
    renderer.on('writeData', (data: ArrayBuffer) => {
      if (HarmonyNativeVoice.current !== session) return audio.AudioDataCallbackResult.INVALID
      rtc.readPcm(handle, data)
      return audio.AudioDataCallbackResult.VALID
    })
    const playbackStartup = renderer.start()
    session.playbackStartup = playbackStartup
    await playbackStartup
    if (HarmonyNativeVoice.current !== session) return
    session.pollTimer = setInterval(() => HarmonyNativeVoice.poll(session), 120)
  }

  private static async startCapture(session: VoiceSession, capturer: audio.AudioCapturer): Promise<void> {
    if (session.microphone) {
      await session.microphone.bind(capturer, (data: ArrayBuffer) => {
        if (HarmonyNativeVoice.live(session) && !session.muted && VoipBridge.microphone) rtc.writePcm(session.handle, data)
      })
      if (!HarmonyNativeVoice.live(session)) return
    } else {
      capturer.on('readData', (data: ArrayBuffer) => {
        if (HarmonyNativeVoice.current === session) rtc.writePcm(session.handle, data)
      })
    }
    await capturer.start()
  }

  static event(session: VoiceSession, type: string): void {
    VoipBridge.mediaEvent(JSON.stringify({ type, callId: session.callId }))
  }

  static poll(session: VoiceSession): void {
    if (!HarmonyNativeVoice.live(session)) return
    const phase = rtc.status(session.handle, 0) as number
    if (phase < 0) {
      HarmonyNativeVoice.event(session, 'disconnected')
      return
    }
    if (phase === 1 && !session.connected) {
      session.connected = true
      HarmonyNativeVoice.event(session, 'connected')
    }
    if (session.connected && !session.peerReady) {
      // Field 2 is the number of locally sent frames, not remote presence.
      // The tagged field 7 also detects stale RTC libraries at runtime.
      const remotePresence = rtc.status(session.handle, 7) as number
      if (remotePresence !== 2 && remotePresence !== 3) {
        HarmonyNativeVoice.event(session, 'error')
        return
      }
      // The peer may join with a muted or unpublished microphone.
      if (remotePresence === 3) {
        session.peerReady = true
        HarmonyNativeVoice.event(session, 'peerMediaReady')
        HarmonyNativeVoice.updateCallSession(session)
      }
    }
    if (session.connected && rtc.status(session.handle, 6) === 1) {
      if (!session.peerAbsentSince) session.peerAbsentSince = Date.now()
      if (Date.now() - session.peerAbsentSince >= 3000) {
        HarmonyNativeVoice.event(session, 'remoteEnded')
        return
      }
    } else {
      session.peerAbsentSince = 0
    }
    if (phase === 1 && session.peerReady && !session.peerAbsentSince && session.microphone &&
        HarmonyNativeVoice.live(session)) HarmonyNativeVoice.checkVoice(session, session.microphone)
  }

  private static updateCallSession(session: VoiceSession, verify: boolean = false): void {
    if (!session.peerReady || !HarmonyNativeVoice.live(session)) return
    session.callSession?.update(session.muted, verify,
      () => HarmonyNativeVoice.live(session),
      () => EntryVoipBackgroundTask.active(session.owner) &&
        (HarmonyNativeVoice.foreground() || !!VoipBridge.nativeId),
      (event: string) => VoipBridge.microphoneDiagnostic(event, session.attempt))
  }

  private static checkVoice(session: VoiceSession, microphone: HarmonyMicrophone): void {
    const foreground = HarmonyNativeVoice.foreground()
    if (foreground && !session.foreground) {
      if (session.micFailed) microphone.reset()
      HarmonyNativeVoice.updateCallSession(session, true)
    }
    session.foreground = foreground
    // 仅在系统撤销后回前台尝试一次。用户主动移除的任务本通不自动重新申请。
    if (foreground && session.taskRevoked && !session.taskStartup) {
      session.taskRevoked = false
      session.taskStartup = EntryVoipBackgroundTask.acquire(session.owner, session.context, () =>
        HarmonyNativeVoice.live(session) && HarmonyNativeVoice.foreground()).then((granted) => {
        if (!HarmonyNativeVoice.live(session)) return
        VoipBridge.microphoneDiagnostic(granted ? 'task_ready' : 'task_failed', session.attempt)
        if (granted) HarmonyNativeVoice.updateCallSession(session, true)
      }).catch(() => {
        if (HarmonyNativeVoice.live(session)) VoipBridge.microphoneDiagnostic('task_failed', session.attempt)
      }).finally(() => { session.taskStartup = null })
    }
    if (session.muted || !session.capturer || !VoipBridge.microphone) return
    microphone.poll(session.capturer,
      () => HarmonyNativeVoice.live(session) && !session.muted && VoipBridge.microphone && !session.peerAbsentSince,
      () => EntryVoipBackgroundTask.active(session.owner),
      (field: number) => rtc.status(session.handle, field),
      (event, sample) => {
        VoipBridge.microphoneDiagnostic(event, session.attempt, sample?.tx, sample?.signal, sample?.rx)
        if (event === 'mic_failed') HarmonyNativeVoice.micIssue(session, true)
        else if (sample && event !== 'interrupted') {
          if (event === 'flow' || event === 'quiet') HarmonyNativeVoice.micIssue(session, false)
          HarmonyNativeVoice.updateCallSession(session, true)
        }
      })
  }

  private static micIssue(session: VoiceSession, failed: boolean): void {
    if (session.micFailed === failed || !HarmonyNativeVoice.live(session)) return
    session.micFailed = failed
    // 沿用通话页的非致命媒体提示，保留对端播放以及用户当前的开麦意愿。
    VoipBridge.mediaEvent(JSON.stringify({ type: 'localMicIssue', callId: session.callId, code: failed ? 'failed' : '' }))
  }

  static mute(muted: boolean): void {
    const session = HarmonyNativeVoice.current
    if (!session) return
    if (session.muted !== muted) {
      session.muted = muted
      session.microphone?.reset()
      if (muted) HarmonyNativeVoice.micIssue(session, false)
      HarmonyNativeVoice.updateCallSession(session)
    }
    rtc.mute(session.handle, muted)
    VoipBridge.mediaEvent(JSON.stringify({ type: 'microphone', callId: session.callId, enabled: !muted }))
  }

  static stop(): Promise<void> {
    const session = HarmonyNativeVoice.current
    if (!session) return HarmonyNativeVoice.cleanup ?? Promise.resolve()
    HarmonyNativeVoice.current = null
    if (session.microphone) EntryVoipBackgroundTask.voiceObserver = undefined
    if (session.pollTimer >= 0) clearInterval(session.pollTimer)
    let stopFailure: Error | null = null
    try { rtc.stop(session.handle) } catch (error) {
      stopFailure = error as Error
    }
    const cleanup = HarmonyNativeVoice.release(session).then(() => {
      if (stopFailure) throw stopFailure
    })
    HarmonyNativeVoice.cleanup = cleanup
    cleanup.then(() => {
      if (HarmonyNativeVoice.cleanup === cleanup) HarmonyNativeVoice.cleanup = null
    }, () => {
      if (HarmonyNativeVoice.cleanup === cleanup) HarmonyNativeVoice.cleanup = null
    })
    return cleanup
  }

  static async release(session: VoiceSession): Promise<void> {
    const capturer = session.capturer, renderer = session.renderer
    const releases: Promise<void>[] = []
    if (session.callSession) releases.push(session.callSession.close())
    // Close resources already acquired while any pending creation disposes of its own late result.
    if (capturer) {
      releases.push(HarmonyNativeVoice.releaseResource(session, 'capturer', async () => {
        await session.captureStartup?.catch(() => {})
        await session.microphone?.recovery
        await capturer.stop().catch(() => {})
        await capturer.release()
      }))
    }
    if (renderer) {
      releases.push(HarmonyNativeVoice.releaseResource(session, 'renderer', async () => {
        await session.playbackStartup?.catch(() => {})
        await renderer.stop().catch(() => {})
        await renderer.release()
      }))
    }
    if (session.audioStartup) releases.push(session.audioStartup.catch(() => {}))
    releases.push(HarmonyNativeVoice.releaseTask(session))
    await Promise.all(releases)
  }

  static async releaseTask(session: VoiceSession): Promise<void> {
    await session.taskStartup
    if (!session.backgroundTask) return
    await HarmonyNativeVoice.releaseResource(session, 'backgroundTask', () => {
      return EntryVoipBackgroundTask.release(session.owner)
    })
  }

  static async releaseResource(session: VoiceSession, resource: string,
    dispose: () => Promise<void>): Promise<void> {
    try {
      await dispose()
    } catch (_) {}
  }
}
