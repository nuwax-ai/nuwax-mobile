import { abilityAccessCtrl, common } from '@kit.AbilityKit'
import { audio } from '@kit.AudioKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { EntryVoipBackgroundTask } from '@uni_modules/nuwax-livekit'
import { display } from '@kit.ArkUI'
import rtc from 'libnuwax_harmony_rtc.so'

type MeetingNativeAudioEvent = (generation: number, event: string, measurements?: string) => void

const POLLS_PER_WINDOW = 9 // 9 × 120 ms
const MISSING_WINDOWS = 3
const QUIET_WINDOWS = 10
const MAX_CAPTURE_RETRIES = 2

class MeetingMicrophone {
  readonly generation: number
  capturer: audio.AudioCapturer | undefined
  ready: Promise<boolean> = Promise.resolve(false)
  interrupted: boolean = false
  focusMuted: boolean = false
  muted: boolean = false
  state: audio.AudioState | undefined
  recovery: Promise<void> | undefined
  onRead: (data: ArrayBuffer) => void = () => {}

  constructor(generation: number) {
    this.generation = generation
  }
}

// 按实际执行的采样窗口计数。系统挂起后恢复的第一次轮询不能直接判定断流。
class UplinkHealth {
  ticks: number = 0
  received: boolean = false
  missing: number = 0
  attempts: number = 0
  tx: number = -1
  signal: number = -1
  quiet: number = 0
  stalled: number = 0
  condition: string = ''
}

class MeetingAudioSession {
  renderer: audio.AudioRenderer | null = null
  pollTimer: number = -1
  connectTimer: number = -1
  connectDeadlineTimer: number = -1
  playbackStartup: Promise<void> | null = null
  taskOwned: boolean = false
  connected: boolean = false
  microphoneRequested: boolean = false
  microphoneRequest: number = 0
  health: UplinkHealth = new UplinkHealth()
  readonly context: common.UIAbilityContext
  readonly generation: number
  readonly handle: number
  readonly event: MeetingNativeAudioEvent

  constructor(context: common.UIAbilityContext, generation: number, handle: number, event: MeetingNativeAudioEvent) {
    this.context = context
    this.generation = generation
    this.handle = handle
    this.event = event
  }
}

/** 鸿蒙会议退后台后的原生采集、播放和 LiveKit 音频宿主。 */
export class HarmonyMeetingAudio {
  private static current: MeetingAudioSession | null = null
  private static cleanup: Promise<void> | null = null
  private static lifecycle: number = 0
  private static remoteAudioMuted: boolean = false
  private static microphone: MeetingMicrophone | undefined
  private static microphoneCleanup: Promise<void> = Promise.resolve()

  static async start(context: common.UIAbilityContext, generation: number, endpoint: string,
    token: string, microphone: boolean, event: MeetingNativeAudioEvent): Promise<void> {
    HarmonyMeetingAudio.lifecycle += 1
    const lifecycle = HarmonyMeetingAudio.lifecycle
    await HarmonyMeetingAudio.stopCurrent()
    if (lifecycle !== HarmonyMeetingAudio.lifecycle) throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
    const owner = 'meeting-native:' + generation
    const taskOwned = await EntryVoipBackgroundTask.acquire(owner, context, () => {
      const current = HarmonyMeetingAudio.current
      return current == null || current.generation === generation
    }).catch((error: BusinessError) => {
      throw new Error('MEETING_NATIVE_AUDIO_VOIP_TASK_FAILED:' + error.code)
    })
    if (!taskOwned) throw new Error('MEETING_NATIVE_AUDIO_BACKGROUND_DENIED')
    if (lifecycle !== HarmonyMeetingAudio.lifecycle) {
      await EntryVoipBackgroundTask.release(owner)
      throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
    }

    const handle = rtc.start(endpoint, token) as number
    if (!handle) {
      await EntryVoipBackgroundTask.release(owner)
      throw new Error('MEETING_NATIVE_AUDIO_START_FAILED')
    }
    const session = new MeetingAudioSession(context, generation, handle, event)
    session.taskOwned = true
    HarmonyMeetingAudio.current = session
    rtc.mute(handle, true)
    try {
      await HarmonyMeetingAudio.startPlayback(session)
      if (HarmonyMeetingAudio.current !== session) throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
      await HarmonyMeetingAudio.setMicrophone(session, microphone)
      if (lifecycle !== HarmonyMeetingAudio.lifecycle) throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
      await HarmonyMeetingAudio.waitUntilConnected(session)
    } catch (_) {
      if (HarmonyMeetingAudio.current === session) await HarmonyMeetingAudio.stop()
      throw new Error('MEETING_NATIVE_AUDIO_FAILED')
    }
  }

  private static streamInfo(channels: audio.AudioChannel): audio.AudioStreamInfo {
    return {
      samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_48000,
      channels,
      sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
      encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
    }
  }

  static prepareMicrophone(context: common.UIAbilityContext, generation: number, needed: () => boolean,
    requestPermission: boolean = false): void {
    if (!needed()) return
    const previous = HarmonyMeetingAudio.microphone
    if (previous?.generation === generation && !previous.recovery &&
        previous.state !== audio.AudioState.STATE_STOPPED && previous.state !== audio.AudioState.STATE_RELEASED) return
    if (previous) HarmonyMeetingAudio.releaseMicrophone(previous.generation)
    const microphone = new MeetingMicrophone(generation)
    HarmonyMeetingAudio.microphone = microphone
    microphone.ready = HarmonyMeetingAudio.microphoneCleanup.then(() => {
      return HarmonyMeetingAudio.openMicrophone(context, microphone, needed, requestPermission)
    }).then((ready) => {
      if (!ready && HarmonyMeetingAudio.microphone === microphone) HarmonyMeetingAudio.microphone = undefined
      return ready
    })
  }

  static releaseMicrophone(generation: number): void {
    const microphone = HarmonyMeetingAudio.microphone
    if (!microphone || microphone.generation !== generation) return
    HarmonyMeetingAudio.microphone = undefined
    HarmonyMeetingAudio.microphoneCleanup = microphone.ready.then(async () => {
      const capturer = microphone.capturer
      await microphone.recovery
      if (capturer) await HarmonyMeetingAudio.closeCapturer(capturer)
    })
  }

  private static async openMicrophone(context: common.UIAbilityContext, microphone: MeetingMicrophone,
    needed: () => boolean, requestPermission: boolean): Promise<boolean> {
    if (HarmonyMeetingAudio.microphone !== microphone || !needed()) return false
    try {
      const manager = abilityAccessCtrl.createAtManager()
      if (manager.checkAccessTokenSync(context.applicationInfo.accessTokenId, 'ohos.permission.MICROPHONE') !== 0) {
        if (!requestPermission) return false
        const result = await manager.requestPermissionsFromUser(context, ['ohos.permission.MICROPHONE'])
        if (result.authResults[0] !== 0 || HarmonyMeetingAudio.microphone !== microphone || !needed()) return false
      }
      const capturer = await audio.createAudioCapturer({
        streamInfo: HarmonyMeetingAudio.streamInfo(audio.AudioChannel.CHANNEL_1),
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_COMMUNICATION, capturerFlags: 0 },
      })
      microphone.capturer = capturer
      // API 20 起允许焦点被抢占期间由系统输出静音，焦点归还后复用原流。
      // 老系统或不支持此策略的音频设备仍走中断监听。
      try { await capturer.setWillMuteWhenInterrupted(true) } catch (_) {}
      if (HarmonyMeetingAudio.microphone !== microphone || !needed()) {
        microphone.capturer = undefined
        await HarmonyMeetingAudio.closeCapturer(capturer)
        return false
      }
      capturer.on('stateChange', (state: audio.AudioState) => { microphone.state = state })
      capturer.on('audioCapturerChange', (info: audio.AudioCapturerChangeInfo) => {
        if (info.muted !== undefined) microphone.muted = info.muted
      })
      capturer.on('audioInterrupt', (event: audio.InterruptEvent) => {
        const hint = event.hintType
        if (hint === audio.InterruptHint.INTERRUPT_HINT_PAUSE || hint === audio.InterruptHint.INTERRUPT_HINT_STOP) {
          microphone.interrupted = true
        } else if (hint === audio.InterruptHint.INTERRUPT_HINT_RESUME) {
          microphone.interrupted = false
        } else if (hint === audio.InterruptHint.INTERRUPT_HINT_MUTE) {
          microphone.focusMuted = true
        } else if (hint === audio.InterruptHint.INTERRUPT_HINT_UNMUTE) {
          microphone.focusMuted = false
        }
      })
      microphone.onRead = (data: ArrayBuffer) => {
        const session = HarmonyMeetingAudio.current
        // 前台由 ArkWeb 发声。仅当原生席位已接管并连上，才把帧送入原生 RTC。
        if (HarmonyMeetingAudio.microphone !== microphone || !session || !session.connected ||
            session.generation !== microphone.generation || !session.microphoneRequested || data.byteLength === 0) return
        session.health.received = true
        if (microphone.interrupted || microphone.focusMuted || microphone.muted) return
        rtc.writePcm(session.handle, data)
      }
      capturer.on('readData', microphone.onRead)
      await capturer.start()
      return true
    } catch (_) {
      const capturer = microphone.capturer
      microphone.capturer = undefined
      if (capturer) await HarmonyMeetingAudio.closeCapturer(capturer)
      return false
    }
  }

  private static async setMicrophone(session: MeetingAudioSession, enabled: boolean): Promise<void> {
    session.microphoneRequested = enabled
    session.health = new UplinkHealth()
    const request = ++session.microphoneRequest
    if (!enabled) {
      rtc.mute(session.handle, true)
      return
    }
    const microphone = HarmonyMeetingAudio.microphone
    const ready = microphone?.generation === session.generation && await microphone.ready
    if (HarmonyMeetingAudio.current !== session || request !== session.microphoneRequest) return
    if (ready && HarmonyMeetingAudio.microphone === microphone) {
      rtc.mute(session.handle, false)
      return
    }
    session.microphoneRequested = false
    session.event(session.generation, 'mic_failed')
  }

  private static async startPlayback(session: MeetingAudioSession): Promise<void> {
    const renderer = await audio.createAudioRenderer({
      streamInfo: HarmonyMeetingAudio.streamInfo(audio.AudioChannel.CHANNEL_1),
      rendererInfo: { usage: audio.StreamUsage.STREAM_USAGE_VOICE_COMMUNICATION, rendererFlags: 0 },
    })
    if (HarmonyMeetingAudio.current !== session) {
      await renderer.release()
      throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
    }
    session.renderer = renderer
    renderer.on('writeData', (data: ArrayBuffer) => {
      if (HarmonyMeetingAudio.current !== session) return audio.AudioDataCallbackResult.INVALID
      rtc.readPcm(session.handle, data)
      if (HarmonyMeetingAudio.remoteAudioMuted) new Int16Array(data).fill(0)
      return audio.AudioDataCallbackResult.VALID
    })
    session.playbackStartup = renderer.start()
    await session.playbackStartup
    session.pollTimer = setInterval(() => HarmonyMeetingAudio.poll(session), 120)
  }

  private static waitUntilConnected(session: MeetingAudioSession): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const check = (): void => {
        if (HarmonyMeetingAudio.current !== session) {
          reject(new Error('MEETING_NATIVE_AUDIO_CANCELLED'))
          return
        }
        const phase = rtc.status(session.handle, 0) as number
        if (phase === 1) {
          session.connected = true
          if (session.connectDeadlineTimer >= 0) clearTimeout(session.connectDeadlineTimer)
          session.connectDeadlineTimer = -1
          resolve()
        } else if (phase < 0) {
          if (session.connectDeadlineTimer >= 0) clearTimeout(session.connectDeadlineTimer)
          session.connectDeadlineTimer = -1
          reject(new Error('MEETING_NATIVE_AUDIO_CONNECT_FAILED'))
        } else {
          session.connectTimer = setTimeout(check, 120)
        }
      }
      session.connectTimer = setTimeout(check, 0)
      session.connectDeadlineTimer = setTimeout(() => {
        if (!session.connected && HarmonyMeetingAudio.current === session) {
          reject(new Error('MEETING_NATIVE_AUDIO_CONNECT_TIMEOUT'))
        }
      }, 10000)
    })
  }

  private static poll(session: MeetingAudioSession): void {
    if (HarmonyMeetingAudio.current !== session || !session.connected) return
    if (rtc.status(session.handle, 0) < 0) {
      session.event(session.generation, 'disconnected')
      void HarmonyMeetingAudio.stop()
      return
    }
    // 沿用连接轮询，每约一秒采样一次，音频回调里不查询系统状态、不做日志或电平计算。
    if (!session.microphoneRequested || ++session.health.ticks % POLLS_PER_WINDOW !== 0) return
    const mic = HarmonyMeetingAudio.microphone
    if (!mic || mic.generation !== session.generation || !mic.capturer) return
    HarmonyMeetingAudio.checkUplink(session, mic, mic.capturer)
  }

  private static checkUplink(session: MeetingAudioSession, mic: MeetingMicrophone, capturer: audio.AudioCapturer): void {
    const health = session.health
    const tx = rtc.status(session.handle, 2)
    const signal = rtc.status(session.handle, 4)
    const received = health.received
    health.received = false
    health.stalled = received && tx === health.tx ? health.stalled + 1 : 0
    health.quiet = received && signal === health.signal ? health.quiet + 1 : 0
    health.tx = tx
    health.signal = signal
    if (mic.recovery) return
    if (mic.muted || health.quiet === QUIET_WINDOWS || !received) {
      try {
        const muted = capturer.getCurrentAudioCapturerChangeInfo().muted
        if (muted !== undefined) mic.muted = muted
      } catch (_) {}
    }
    const blocked = mic.interrupted || mic.focusMuted || !EntryVoipBackgroundTask.active('meeting-native:' + session.generation) ||
      (!received && !HarmonyMeetingAudio.canAccessMicrophone(session))
    health.missing = received || blocked || mic.muted ? 0 : health.missing + 1
    if (received) health.attempts = 0
    // 安静的房间和软件降噪也会连续输出零帧。仅凭电平或网络发送计数绝不能重开麦克风。
    let condition = 'flow'
    if (blocked) condition = 'interrupted'
    else if (mic.muted) condition = 'stream_muted'
    else if (health.missing >= MISSING_WINDOWS) condition = 'capture_stalled'
    else if (!received) return
    else if (health.stalled >= 4) condition = 'tx_stalled'
    else if (health.quiet >= QUIET_WINDOWS) condition = 'quiet'
    if (health.condition !== condition || health.ticks % (60 * POLLS_PER_WINDOW) === 0) {
      health.condition = condition
      const rx = rtc.status(session.handle, 3)
      session.event(session.generation, condition,
        'tx=' + tx + ' signal=' + signal + ' rx=' + rx + ' missing=' + health.missing)
    }
    if (condition !== 'capture_stalled' || health.missing % MISSING_WINDOWS !== 0) return
    if (health.attempts >= MAX_CAPTURE_RETRIES) {
      session.microphoneRequested = false
      rtc.mute(session.handle, true)
      HarmonyMeetingAudio.releaseMicrophone(session.generation)
      session.event(session.generation, 'mic_failed')
      return
    }
    health.attempts++
    mic.recovery = HarmonyMeetingAudio.resumeCapture(session, mic, capturer, health).finally(() => {
      mic.recovery = undefined
    })
  }

  private static canAccessMicrophone(session: MeetingAudioSession): boolean {
    try {
      if (abilityAccessCtrl.createAtManager().checkAccessTokenSync(session.context.applicationInfo.accessTokenId,
        'ohos.permission.MICROPHONE') !== 0) return false
      const volume = audio.getAudioManager().getVolumeManager().getVolumeGroupManagerSync(audio.DEFAULT_VOLUME_GROUP_ID)
      return !volume.isMicrophoneMuteSync()
    } catch (_) {
      return false
    }
  }

  private static canResume(session: MeetingAudioSession, mic: MeetingMicrophone, health: UplinkHealth): boolean {
    return HarmonyMeetingAudio.current === session && HarmonyMeetingAudio.microphone === mic &&
      session.health === health && session.microphoneRequested && !mic.interrupted && !mic.focusMuted && !mic.muted &&
      EntryVoipBackgroundTask.active('meeting-native:' + session.generation) &&
      HarmonyMeetingAudio.canAccessMicrophone(session)
  }

  private static async resumeCapture(session: MeetingAudioSession, mic: MeetingMicrophone,
    capturer: audio.AudioCapturer, health: UplinkHealth): Promise<void> {
    try {
      if (!HarmonyMeetingAudio.canResume(session, mic, health)) return
      const state = capturer.state ?? mic.state
      if (state === audio.AudioState.STATE_RUNNING) {
        if (health.attempts === 1) {
          // 优先修复回调丢失，保留前台已启动的流。只有持续无回调才尝试原流重启。
          capturer.off('readData', mic.onRead)
          capturer.on('readData', mic.onRead)
          session.event(session.generation, 'capture_rebind')
          return
        }
        await capturer.stop()
        if (!HarmonyMeetingAudio.canResume(session, mic, health)) return
      } else if (state !== audio.AudioState.STATE_PAUSED && state !== audio.AudioState.STATE_STOPPED) {
        return
      }
      // 不创建新采集器、不请求权限、不重入房间或解除 RTC 静音。真正恢复以新回调为准。
      session.event(session.generation, 'capture_resume')
      await capturer.start()
    } catch (_) {
      if (HarmonyMeetingAudio.current === session && session.health === health) {
        session.event(session.generation, 'capture_retry_failed')
      }
    }
  }

  static startScreen(): boolean {
    const session = HarmonyMeetingAudio.current
    if (!session || !session.connected) return false
    try {
      const screen = display.getDefaultDisplaySync()
      // Keep the 30 fps target while reducing the screen capture and encoder pixel load.
      const scale = Math.min(1, 1080 / Math.max(screen.width, screen.height),
        608 / Math.min(screen.width, screen.height))
      const width = Math.floor(screen.width * scale / 2) * 2
      const height = Math.floor(screen.height * scale / 2) * 2
      return rtc.startScreen(session.handle, width, height) === 0
    } catch (_) {
      return false
    }
  }

  static screenStatus(): number {
    const session = HarmonyMeetingAudio.current
    return session ? rtc.screenStatus(session.handle) : -1
  }

  static stopScreen(): void {
    const session = HarmonyMeetingAudio.current
    if (session) rtc.stopScreen(session.handle)
  }

  static mute(muted: boolean): void {
    const session = HarmonyMeetingAudio.current
    if (session) void HarmonyMeetingAudio.setMicrophone(session, !muted)
  }

  static setRemoteAudioMuted(muted: boolean): void {
    HarmonyMeetingAudio.remoteAudioMuted = muted
  }

  static async stop(): Promise<void> {
    HarmonyMeetingAudio.lifecycle += 1
    await HarmonyMeetingAudio.stopCurrent()
  }

  private static async stopCurrent(): Promise<void> {
    if (HarmonyMeetingAudio.cleanup) await HarmonyMeetingAudio.cleanup
    const session = HarmonyMeetingAudio.current
    if (!session) return
    HarmonyMeetingAudio.current = null
    if (session.pollTimer >= 0) clearInterval(session.pollTimer)
    if (session.connectTimer >= 0) clearTimeout(session.connectTimer)
    if (session.connectDeadlineTimer >= 0) clearTimeout(session.connectDeadlineTimer)
    rtc.stop(session.handle)
    const cleanup = HarmonyMeetingAudio.release(session)
    HarmonyMeetingAudio.cleanup = cleanup
    try { await cleanup } finally {
      if (HarmonyMeetingAudio.cleanup === cleanup) HarmonyMeetingAudio.cleanup = null
    }
  }

  private static async release(session: MeetingAudioSession): Promise<void> {
    const releases: Promise<void>[] = []
    const renderer = session.renderer
    if (renderer) releases.push(HarmonyMeetingAudio.releaseResource(async () => {
      await session.playbackStartup?.catch(() => {})
      await renderer.stop().catch(() => {})
      await renderer.release()
    }))
    if (session.taskOwned) releases.push(HarmonyMeetingAudio.releaseResource(() => {
      return EntryVoipBackgroundTask.release('meeting-native:' + session.generation)
    }))
    await Promise.all(releases)
    // NwStop closes the room asynchronously. Do not reconnect ArkWeb with the same identity until
    // the transport reports that its room goroutine has actually exited.
    // ConnectToRoomWithToken can still be finishing its dial when stop arrives. Wait beyond the
    // 10-second join deadline so ArkWeb never reconnects while that same-identity dial is alive.
    const deadline = Date.now() + 12000
    while (rtc.status(session.handle, 0) >= 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    }
  }

  private static async closeCapturer(capturer: audio.AudioCapturer): Promise<void> {
    await HarmonyMeetingAudio.releaseResource(async () => {
      await capturer.stop().catch(() => {})
      await capturer.release()
    })
  }

  private static async releaseResource(release: () => Promise<void>): Promise<void> {
    try { await release() } catch (_) {}
  }
}
