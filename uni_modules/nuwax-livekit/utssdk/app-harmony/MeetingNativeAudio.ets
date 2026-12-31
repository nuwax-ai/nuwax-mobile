import { common } from '@kit.AbilityKit'

type MeetingNativeAudioEvent = (generation: number, event: string, measurements?: string) => void
type MeetingNativeAudioStart = (context: common.UIAbilityContext, generation: number,
  endpoint: string, token: string, microphone: boolean, event: MeetingNativeAudioEvent) => Promise<void>
type MeetingNativeAudioStop = () => Promise<void>
type MeetingNativeAudioMute = (muted: boolean) => void
type MeetingMicrophonePrepare = (context: common.UIAbilityContext, generation: number,
  needed: () => boolean, requestPermission?: boolean) => void
type MeetingMicrophoneRelease = (generation: number) => void

/**
 * 会议插件与构建期注入的原生 RTC 宿主之间的窄桥。
 *
 * 原生 .so 只会被正式鸿蒙构建脚本装入 Entry；普通插件源码不能静态 import 它，
 * 否则没有原生库的 HBuilderX 导出连前台 ArkWeb 会议也无法编译。入会凭证仅作为
 * start 的瞬时参数传递，不在这里持久化或打印。
 */
export class MeetingNativeAudio {
  private static context: common.UIAbilityContext | undefined
  static nativeStart: MeetingNativeAudioStart | undefined
  static nativeStop: MeetingNativeAudioStop | undefined
  static nativeMute: MeetingNativeAudioMute | undefined
  static nativeRemoteAudioMute: MeetingNativeAudioMute | undefined
  static nativePrepareMicrophone: MeetingMicrophonePrepare | undefined
  static nativeReleaseMicrophone: MeetingMicrophoneRelease | undefined

  static nativeStartScreen: (() => boolean) | undefined
  static nativeScreenStatus: (() => number) | undefined
  static nativeStopScreen: (() => void) | undefined

  static screenAvailable(): boolean {
    return MeetingNativeAudio.available() && MeetingNativeAudio.nativeStartScreen != null &&
      MeetingNativeAudio.nativeScreenStatus != null && MeetingNativeAudio.nativeStopScreen != null
  }

  static bind(context: common.UIAbilityContext): void {
    MeetingNativeAudio.context = context
  }

  static available(): boolean {
    return MeetingNativeAudio.context != null && MeetingNativeAudio.nativeStart != null &&
      MeetingNativeAudio.nativeStop != null && MeetingNativeAudio.nativeMute != null
  }

  static start(generation: number, endpoint: string, token: string, microphone: boolean,
    event: MeetingNativeAudioEvent): Promise<void> {
    const context = MeetingNativeAudio.context
    const start = MeetingNativeAudio.nativeStart
    if (!context || !start) return Promise.reject(new Error('MEETING_NATIVE_AUDIO_UNAVAILABLE'))
    return start(context, generation, endpoint, token, microphone, event)
  }

  static prepareMicrophone(generation: number, needed: () => boolean, requestPermission: boolean = false): void {
    const context = MeetingNativeAudio.context
    if (context) MeetingNativeAudio.nativePrepareMicrophone?.(context, generation, needed, requestPermission)
  }

  static releaseMicrophone(generation: number): void {
    MeetingNativeAudio.nativeReleaseMicrophone?.(generation)
  }

  static stop(): Promise<void> {
    return MeetingNativeAudio.nativeStop?.() ?? Promise.resolve()
  }

  static mute(muted: boolean): void {
    MeetingNativeAudio.nativeMute?.(muted)
  }

  static setRemoteAudioMuted(muted: boolean): void {
    MeetingNativeAudio.nativeRemoteAudioMute?.(muted)
  }
}
