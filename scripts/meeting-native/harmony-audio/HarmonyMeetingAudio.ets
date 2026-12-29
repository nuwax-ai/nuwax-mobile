import { abilityAccessCtrl, common } from '@kit.AbilityKit'
import { audio } from '@kit.AudioKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { EntryVoipBackgroundTask } from '@uni_modules/nuwax-livekit'
import rtc from 'libnuwax_harmony_rtc.so'

type MeetingNativeAudioEvent = (generation: number, event: string) => void

class MeetingMicrophone {
  readonly generation: number
  capturer: audio.AudioCapturer | undefined
  ready: Promise<boolean> = Promise.resolve(false)

  constructor(generation: number) {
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
  loggedConnectedCapture: boolean = false
  readonly generation: number
  readonly handle: number
  readonly event: MeetingNativeAudioEvent

  constructor(generation: number, handle: number, event: MeetingNativeAudioEvent) {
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
    console.info('[HarmonyMeetingAudio] starting id=' + generation + ' micRequested=' + microphone)
    const taskStartedAt = Date.now()
    const taskOwned = await EntryVoipBackgroundTask.acquire(owner, context, () => {
      const current = HarmonyMeetingAudio.current
      return current == null || current.generation === generation
    }).catch((error: BusinessError) => {
      console.warn('[HarmonyMeetingAudio] VOIP task acquisition failed id=' + generation + ' code=' + error.code)
      throw new Error('MEETING_NATIVE_AUDIO_VOIP_TASK_FAILED:' + error.code)
    })
    console.info('[HarmonyMeetingAudio] VOIP task id=' + generation + ' acquired=' + taskOwned +
      ' elapsedMs=' + (Date.now() - taskStartedAt))
    if (!taskOwned) throw new Error('MEETING_NATIVE_AUDIO_BACKGROUND_DENIED')
    if (lifecycle !== HarmonyMeetingAudio.lifecycle) {
      await EntryVoipBackgroundTask.release(owner)
      throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
    }

    const handle = rtc.start(endpoint, token) as number
    if (!handle) {
      console.warn('[HarmonyMeetingAudio] RTC start failed id=' + generation)
      await EntryVoipBackgroundTask.release(owner)
      throw new Error('MEETING_NATIVE_AUDIO_START_FAILED')
    }
    const session = new MeetingAudioSession(generation, handle, event)
    session.taskOwned = true
    HarmonyMeetingAudio.current = session
    rtc.mute(handle, true)
    try {
      await HarmonyMeetingAudio.startPlayback(session)
      if (HarmonyMeetingAudio.current !== session) throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
      await HarmonyMeetingAudio.setMicrophone(session, microphone)
      if (lifecycle !== HarmonyMeetingAudio.lifecycle) throw new Error('MEETING_NATIVE_AUDIO_CANCELLED')
      await HarmonyMeetingAudio.waitUntilConnected(session)
      console.info('[HarmonyMeetingAudio] connected id=' + generation + ' micRequested=' + session.microphoneRequested)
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

  static prepareMicrophone(context: common.UIAbilityContext, generation: number, needed: () => boolean): void {
    if (!needed() || HarmonyMeetingAudio.microphone?.generation === generation) return
    const previous = HarmonyMeetingAudio.microphone
    if (previous) HarmonyMeetingAudio.releaseMicrophone(previous.generation)
    const microphone = new MeetingMicrophone(generation)
    HarmonyMeetingAudio.microphone = microphone
    microphone.ready = HarmonyMeetingAudio.microphoneCleanup.then(() => {
      return HarmonyMeetingAudio.openMicrophone(context, microphone, needed)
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
      if (capturer) await HarmonyMeetingAudio.closeCapturer(capturer)
    })
  }

  private static async openMicrophone(context: common.UIAbilityContext, microphone: MeetingMicrophone,
    needed: () => boolean): Promise<boolean> {
    if (HarmonyMeetingAudio.microphone !== microphone || !needed()) return false
    let phase = 'permission'
    try {
      const manager = abilityAccessCtrl.createAtManager()
      if (manager.checkAccessTokenSync(context.applicationInfo.accessTokenId, 'ohos.permission.MICROPHONE') !== 0) return false
      phase = 'create'
      const capturer = await audio.createAudioCapturer({
        streamInfo: HarmonyMeetingAudio.streamInfo(audio.AudioChannel.CHANNEL_1),
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_COMMUNICATION, capturerFlags: 0 },
      })
      microphone.capturer = capturer
      if (HarmonyMeetingAudio.microphone !== microphone || !needed()) {
        microphone.capturer = undefined
        await HarmonyMeetingAudio.closeCapturer(capturer)
        return false
      }
      capturer.on('readData', (data: ArrayBuffer) => {
        const session = HarmonyMeetingAudio.current
        // 前台由 ArkWeb 发声。仅当原生席位已接管并连上，才把帧送入原生 RTC。
        if (HarmonyMeetingAudio.microphone !== microphone || !session || !session.connected ||
            session.generation !== microphone.generation || !session.microphoneRequested) return
        rtc.writePcm(session.handle, data)
        if (!session.loggedConnectedCapture) {
          session.loggedConnectedCapture = true
          console.info('[HarmonyMeetingAudio] microphone frames received id=' + session.generation)
        }
      })
      phase = 'start'
      await capturer.start()
      console.info('[HarmonyMeetingAudio] foreground microphone started id=' + microphone.generation)
      return true
    } catch (error) {
      const capturer = microphone.capturer
      microphone.capturer = undefined
      if (capturer) await HarmonyMeetingAudio.closeCapturer(capturer)
      console.warn('[HarmonyMeetingAudio] foreground microphone failed id=' + microphone.generation +
        ' phase=' + phase + ' code=' + (error as BusinessError).code)
      return false
    }
  }

  private static async setMicrophone(session: MeetingAudioSession, enabled: boolean): Promise<void> {
    session.microphoneRequested = enabled
    if (!enabled) {
      rtc.mute(session.handle, true)
      return
    }
    const microphone = HarmonyMeetingAudio.microphone
    const ready = microphone?.generation === session.generation && await microphone.ready
    if (HarmonyMeetingAudio.current !== session || !session.microphoneRequested) return
    if (ready && HarmonyMeetingAudio.microphone === microphone) {
      rtc.mute(session.handle, false)
      console.info('[HarmonyMeetingAudio] reusing foreground microphone id=' + session.generation)
      return
    }
    session.microphoneRequested = false
    console.warn('[HarmonyMeetingAudio] foreground microphone unavailable at handoff id=' + session.generation)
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
    console.info('[HarmonyMeetingAudio] playback started id=' + session.generation)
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
          console.warn('[HarmonyMeetingAudio] RTC connect failed id=' + session.generation + ' phase=' + phase)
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
          console.warn('[HarmonyMeetingAudio] RTC connect timeout id=' + session.generation)
          reject(new Error('MEETING_NATIVE_AUDIO_CONNECT_TIMEOUT'))
        }
      }, 10000)
    })
  }

  private static poll(session: MeetingAudioSession): void {
    if (HarmonyMeetingAudio.current !== session || !session.connected) return
    if (rtc.status(session.handle, 0) >= 0) return
    session.event(session.generation, 'disconnected')
    void HarmonyMeetingAudio.stop()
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
    try { await release() } catch (error) {
      const code = (error as BusinessError).code
      console.warn('[HarmonyMeetingAudio] resource release failed code=' + code)
    }
  }
}
