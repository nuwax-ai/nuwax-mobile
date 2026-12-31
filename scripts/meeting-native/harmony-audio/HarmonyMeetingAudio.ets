import { abilityAccessCtrl, common } from '@kit.AbilityKit'
import { audio } from '@kit.AudioKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { EntryVoipBackgroundTask, HarmonyMicrophone } from '@uni_modules/nuwax-livekit'
import { display } from '@kit.ArkUI'
import rtc from 'libnuwax_harmony_rtc.so'

type MeetingNativeAudioEvent = (generation: number, event: string, measurements?: string) => void

class MeetingMicrophone extends HarmonyMicrophone {
  readonly generation: number
  capturer: audio.AudioCapturer | undefined
  ready: Promise<boolean> = Promise.resolve(false)

  constructor(context: common.UIAbilityContext, generation: number) {
    super(context)
    this.generation = generation
  }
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
    const microphone = new MeetingMicrophone(context, generation)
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
      await microphone.bind(capturer, (data: ArrayBuffer) => {
        const session = HarmonyMeetingAudio.current
        // 前台由 ArkWeb 发声。只有原生席位已接管并连上，才把帧送入原生 RTC。
        if (HarmonyMeetingAudio.microphone !== microphone || !session || !session.connected ||
            session.generation !== microphone.generation || !session.microphoneRequested) return
        rtc.writePcm(session.handle, data)
      })
      if (HarmonyMeetingAudio.microphone !== microphone || !needed()) {
        microphone.capturer = undefined
        await HarmonyMeetingAudio.closeCapturer(capturer)
        return false
      }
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
    const microphone = HarmonyMeetingAudio.microphone
    if (microphone?.generation === session.generation) microphone.reset()
    const request = ++session.microphoneRequest
    if (!enabled) {
      rtc.mute(session.handle, true)
      return
    }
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
    if (!session.microphoneRequested) return
    const mic = HarmonyMeetingAudio.microphone
    if (!mic || mic.generation !== session.generation || !mic.capturer) return
    mic.poll(mic.capturer,
      () => HarmonyMeetingAudio.current === session && HarmonyMeetingAudio.microphone === mic && session.microphoneRequested,
      () => EntryVoipBackgroundTask.active('meeting-native:' + session.generation),
      (field: number) => rtc.status(session.handle, field),
      (event, sample) => {
        if (event === 'mic_failed') {
          session.microphoneRequested = false
          rtc.mute(session.handle, true)
          HarmonyMeetingAudio.releaseMicrophone(session.generation)
        }
        if (sample) {
          session.event(session.generation, event,
            'tx=' + sample.tx + ' signal=' + sample.signal + ' rx=' + sample.rx + ' missing=' + sample.missing)
        } else session.event(session.generation, event)
      })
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
