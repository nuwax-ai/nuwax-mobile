import { abilityAccessCtrl, common, Permissions, Want } from '@kit.AbilityKit'
import { webview } from '@kit.ArkWeb'
import { audio } from '@kit.AudioKit'
import { avSession } from '@kit.AVSessionKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { util } from '@kit.ArkTS'
import { http } from '@kit.NetworkKit'
import { BuilderNode, FrameNode, NodeController, PiPWindow, UIContext } from '@kit.ArkUI'
import { EntryVoipBackgroundTask } from './EntryVoipBackgroundTask.ets'
import { MeetingNativeAudio } from './MeetingNativeAudio.ets'
import { HarmonyVideoPiP, HarmonyVideoPiPSurface } from './HarmonyVideoPiP.ets'

export const meetingAsset = 'nuwax-meeting/media.html'
export const meetingScriptAsset = 'nuwax-meeting/room.js'
// The reserved HTTPS origin provides a secure context for WebRTC capture.
const mediaOrigin = 'https://nuwax-meeting.invalid'
const mediaURL = mediaOrigin + '/media.html'

class Command {
  id: number = 0
  type: string = ''
  url?: string
  token?: string
  on?: boolean
  remoteAudioMuted?: boolean
  text?: string
  name?: string
  danmaku?: boolean
  shareId?: number
}

interface MeetingMessage {
  text: string
  name: string
  identity: string
  self: boolean
  topic: string
  at: number
}

interface ShareLease {
  id: number
  url: string
  token: string
}

interface ShareReleaseResponse {
  code?: string
}

interface MeetingCredential {
  url: string
  token: string
}

interface BrowserEvent {
  type: string
  id: number
  connection?: string
  left?: boolean
  people?: number
  mic?: boolean
  camera?: boolean
  micAllowed?: boolean
  cameraAllowed?: boolean
  level?: number
  raised?: boolean
  remoteSpeaker?: string
  metadata?: string
  videos?: string
  shared?: boolean
  sharing?: boolean
  awaitingCapture?: boolean
  captureAllowed?: boolean
  shareId?: number
  error?: string
  message?: MeetingMessage
  identity?: string
  thumbnail?: boolean
  screenShare?: boolean
}

export class MeetingStageSession {
  static host: MeetingStageHost | undefined
  private static mount: MeetingStageMount | undefined
  private static pageMount: MeetingStageMount | undefined
  private static nextMountId: number = 0
  static pending: Command | undefined
  static id: number = 0
  static connection: string = ''
  static error: string = ''
  static controlError: string = ''
  static mic: boolean = false
  static micAllowed: boolean = false
  /** 首次连上房间后是否自动开麦；执行一次即清除，重连不会覆盖用户的手动静音。 */
  private static initialMicOn: boolean = false
  /** Join 凭证只保留在进程内存，用于同一 identity 在 ArkWeb 与原生音频间接力。 */
  private static credential: MeetingCredential | undefined
  private static audioOwner: string = 'web'
  private static nativeShareRequested: boolean = false
  private static nativeSharePoll: number = -1
  private static handoffWork: Promise<void> = Promise.resolve()
  private static disconnectWork: Promise<boolean> | undefined
  private static restoreRetryTimer: number = -1
  private static restoreRetryCount: number = 0
  private static restoreMicOn: boolean = false
  private static restoreCameraOn: boolean = false
  static cameraAllowed: boolean = false
  private static backgroundOwner: string = ''
  private static backgroundRetryAt: number = 0
  private static taskCancelledByUser: boolean = false
  static audioDiagnostic: ((fields: string) => void) | undefined
  private static foreground: boolean = true
  private static restoreRequested: boolean = false
  static camera: boolean = false
  static speaker: boolean = true
  static remoteAudioMuted: boolean = false
  static shared: boolean = false
  static sharing: boolean = false
  static awaitingCapture: boolean = false
  static shareError: string = ''
  static captureArmed: boolean = false
  static captureAllowed: boolean = false
  private static shareLease: ShareLease | undefined
  private static nextShareId: number = 0
  private static shareStartTimer: number = -1
  private static shareRelease: Promise<void> | undefined
  static people: number = 0
  static level: number = 0
  static raised: boolean = false
  static remoteSpeaker: string = ''
  static metadata: string = ''
  static videos: string = ''
  static messages: MeetingMessage[] = []
  private static stageTap: string = ''
  /**
   * 会议自己激活的音频会话（应用级）。退会时只归还自己激活的那一次，
   * 避免把别的模块（如单聊 VoIP）已经激活的会话一起关掉。
   */
  private static audioSessionOwned: boolean = false
  /** 音频会话/输出设备操作的串行队列：激活与归还不能交叉（见 setSpeakerRoute）。 */
  private static audioRouteWork: Promise<void> = Promise.resolve()

  static setStagePresentation(mountId: number, presentation: string): void {
    if (MeetingStageSession.mount?.id === mountId) MeetingStageSession.host?.setStagePresentation(presentation)
  }

  static consumeStageTap(mountId: number): string {
    if (MeetingStageSession.mount?.id !== mountId) return ''
    const tap = MeetingStageSession.stageTap
    MeetingStageSession.stageTap = ''
    return tap
  }

  static attach(context: common.UIAbilityContext, keeper: boolean = false): MeetingStageMount {
    MeetingStageSession.mount?.detach()
    MeetingStageSession.stageTap = ''
    const host = MeetingStageSession.host ?? new MeetingStageHost(context)
    MeetingStageSession.host = host
    MeetingStageSession.nextMountId += 1
    const mount = new MeetingStageMount(MeetingStageSession.nextMountId, host)
    MeetingStageSession.mount = mount
    if (!keeper) MeetingStageSession.pageMount = mount
    return mount
  }

  static restoreView(id: number): boolean {
    const page = MeetingStageSession.pageMount
    if (!page || page.id !== id || MeetingStageSession.mount === page) return false
    MeetingStageSession.mount?.detach()
    MeetingStageSession.stageTap = ''
    MeetingStageSession.mount = page
    page.reattach()
    return true
  }

  static releaseView(id: number): boolean {
    if (MeetingStageSession.pageMount?.id === id) MeetingStageSession.pageMount = undefined
    const mount = MeetingStageSession.mount
    if (!mount) {
      MeetingStageSession.releaseIdleHost()
      return true
    }
    if (mount.id !== id) return false
    MeetingStageSession.mount = undefined
    mount.detach()
    MeetingStageSession.releaseIdleHost()
    return true
  }

  static releaseIdleHost(): void {
    if (MeetingStageSession.mount || MeetingStageSession.pageMount || MeetingStageSession.isConnected() ||
        MeetingStageSession.connection === 'connecting' || MeetingStageSession.host?.leaving) return
    const host = MeetingStageSession.host
    MeetingStageSession.host = undefined
    host?.dispose()
  }

  static connect(url: string, token: string, micOn: boolean = false): void {
    MeetingStageSession.disconnect()
    EntryVoipBackgroundTask.meetingObserver = MeetingStageSession.taskChanged
    MeetingStageSession.disconnectWork = undefined
    MeetingStageSession.credential = { url, token }
    MeetingStageSession.audioOwner = 'web'
    MeetingStageSession.initialMicOn = micOn
    MeetingStageSession.connection = 'connecting'
    MeetingStageSession.remoteAudioMuted = false
    const command = new Command()
    command.type = 'connect'
    command.id = MeetingStageSession.id
    command.url = url
    command.token = token
    MeetingStageSession.pending = command
    // 会议默认外放（与 Android 入会 setSpeakerEnabled(true) 同口径），并且赶在 ArkWeb
    // 开始播放之前把应用级会话激活成 VoIP 场景 —— 播放流按激活时的场景确定流类型，
    // 等用户点扬声器才激活的话，后设的输出设备可能作用不到已开始的播放流上。
    MeetingStageSession.setSpeakerRoute(true, MeetingStageSession.id).catch((): void => {})
    MeetingStageSession.flush()
  }

  static flush(): void {
    const command = MeetingStageSession.pending
    const host = MeetingStageSession.host
    if (!command || !host?.ready || host.leaving) return
    MeetingStageSession.pending = undefined
    host.send(command)
  }

  /**
   * 切会议音频出口：true=外放，false=听筒。**所有会话/路由操作串行**，避免退会归还与
   * 重新激活交叉（重进会议时会把刚设好的输出设备顶掉）。
   *
   * ★为什么不再用 AudioRoutingManager.setCommunicationDevice：
   *   会议远端声音由 ArkWeb 里的 WebRTC 播放（按 VoIP 通话流类型出声）。该接口在系统侧
   *   已标记废弃、对这类播放改不了路由，而 isCommunicationDeviceActiveSync 会一直回读
   *   「扬声器仍激活」——用户看到的就是「点了关不掉 + 操作失败」。
   *   应用级 AudioSession（VOICE_COMMUNICATION 场景）的 setDefaultOutputDevice 才会作用到
   *   VoIP 类播放流上，且 getDefaultOutputDevice 能回读设置结果（官方音频路由切换指南）。
   *
   * @param id 会场代次：切的过程中退会/换会（id 变了）就放弃，不写回状态。
   * @returns 输出设备是否确认切到位（false = 失败或已作废）。
   */
  static setSpeakerRoute(on: boolean, id: number): Promise<boolean> {
    const run = MeetingStageSession.audioRouteWork.then(async (): Promise<boolean> => {
      if (MeetingStageSession.id !== id) return false
      try {
        const session = audio.getAudioManager().getSessionManager()
        if (!session.isAudioSessionActivated()) {
          session.setAudioSessionScene(audio.AudioSessionScene.AUDIO_SESSION_SCENE_VOICE_COMMUNICATION)
          await session.activateAudioSession({ concurrencyMode: audio.AudioConcurrencyMode.CONCURRENCY_MIX_WITH_OTHERS })
          MeetingStageSession.audioSessionOwned = true
        }
        if (MeetingStageSession.id !== id) return false
        const target = on ? audio.DeviceType.SPEAKER : audio.DeviceType.EARPIECE
        await session.setDefaultOutputDevice(target)
        if (MeetingStageSession.id !== id) return false
        // 回读应用级设置（系统随后才真正切换路由）；比旧实现读 isCommunicationDeviceActiveSync 稳。
        if (session.getDefaultOutputDevice() !== target) return false
        MeetingStageSession.speaker = on
        return true
      } catch (_) {
        return false
      }
    })
    MeetingStageSession.audioRouteWork = run.then((): void => {}).catch((): void => {})
    return run
  }

  /** 退会：会话是我们激活的那一次才把输出设备交还系统并归还；别人激活的不动。 */
  static releaseAudioSession(): void {
    if (!MeetingStageSession.audioSessionOwned) return
    MeetingStageSession.audioSessionOwned = false
    MeetingStageSession.audioRouteWork = MeetingStageSession.audioRouteWork.then(async () => {
      try {
        const session = audio.getAudioManager().getSessionManager()
        await session.setDefaultOutputDevice(audio.DeviceType.DEFAULT)
        await session.deactivateAudioSession()
      } catch (_) {}
    })
  }

  static disconnect(): Promise<boolean> {
    if (MeetingStageSession.connection.length === 0 && !MeetingStageSession.credential &&
        MeetingStageSession.disconnectWork) return MeetingStageSession.disconnectWork
    const host = MeetingStageSession.host
    host?.pip.setEnabled(false)
    host?.closeCallSession()
    const connection = MeetingStageSession.connection
    let leaving = host?.leaving
    if (!leaving && host && MeetingStageSession.audioOwner === 'web' && connection.length > 0 &&
        connection !== 'disconnected' && !MeetingStageSession.pending) {
      leaving = host.leave(MeetingStageSession.id)
    }
    MeetingNativeAudio.releaseMicrophone(MeetingStageSession.id)
    MeetingStageSession.nativeShareRequested = false
    const nativeLeaving = MeetingNativeAudio.stop()
    if (MeetingStageSession.restoreRetryTimer >= 0) clearTimeout(MeetingStageSession.restoreRetryTimer)
    MeetingStageSession.restoreRetryTimer = -1
    MeetingStageSession.restoreRetryCount = 0
    MeetingStageSession.releaseShare()
    MeetingStageSession.releaseBackgroundTask(leaving)
    EntryVoipBackgroundTask.meetingObserver = undefined
    MeetingStageSession.taskCancelledByUser = false
    MeetingStageSession.id += 1
    MeetingStageSession.pending = undefined
    MeetingStageSession.connection = ''
    MeetingStageSession.error = ''
    MeetingStageSession.controlError = ''
    MeetingStageSession.mic = false
    MeetingStageSession.initialMicOn = false
    MeetingStageSession.credential = undefined
    MeetingStageSession.audioOwner = 'web'
    MeetingStageSession.remoteAudioMuted = false
    MeetingStageSession.restoreMicOn = false
    MeetingStageSession.restoreCameraOn = false
    MeetingStageSession.micAllowed = false
    MeetingStageSession.cameraAllowed = false
    MeetingStageSession.backgroundRetryAt = 0
    MeetingStageSession.restoreRequested = false
    MeetingStageSession.camera = false
    MeetingStageSession.speaker = true
    MeetingStageSession.shared = false
    MeetingStageSession.sharing = false
    MeetingStageSession.awaitingCapture = false
    MeetingStageSession.shareError = ''
    MeetingStageSession.captureArmed = false
    MeetingStageSession.people = 0
    MeetingStageSession.level = 0
    MeetingStageSession.raised = false
    MeetingStageSession.remoteSpeaker = ''
    MeetingStageSession.metadata = ''
    MeetingStageSession.videos = ''
    MeetingStageSession.messages = []
    MeetingStageSession.stageTap = ''
    MeetingStageSession.releaseAudioSession()
    const work = Promise.all([leaving ?? Promise.resolve(true), nativeLeaving]).then((result) => result[0])
    MeetingStageSession.disconnectWork = work
    work.finally(() => {
      if (MeetingStageSession.disconnectWork === work) MeetingStageSession.disconnectWork = undefined
    }).catch((): void => {})
    return work
  }

  static isConnected(): boolean {
    const state = MeetingStageSession.connection
    return state === 'connected' || state === 'reconnecting' || state === 'signalReconnecting'
  }

  /** A foreground ArkWeb reconnect temporarily reports `connecting` while retaining the same seat. */
  static hasActiveSession(): boolean {
    return MeetingStageSession.credential != null && MeetingStageSession.error !== 'connect' &&
      MeetingStageSession.connection !== 'disconnected'
  }

  static handleBackgroundWant(want: Want): void {
    if (MeetingStageSession.isConnected() && EntryVoipBackgroundTask.acceptsNotification(want)) {
      MeetingStageSession.restoreRequested = true
    }
  }

  static consumeRestoreRequest(): boolean {
    const restore = MeetingStageSession.restoreRequested && MeetingStageSession.isConnected()
    MeetingStageSession.restoreRequested = false
    return restore
  }

  static setAppForeground(foreground: boolean): void {
    const lifecycleChanged = MeetingStageSession.foreground !== foreground
    MeetingStageSession.foreground = foreground
    MeetingStageSession.host?.pip.setForeground(foreground)
    if (MeetingStageSession.nativeShareRequested) return
    const nativeAvailable = MeetingNativeAudio.available()
    if (nativeAvailable && MeetingStageSession.credential && MeetingStageSession.isConnected()) {
      if (!lifecycleChanged) return
      // 回前台要立即打断尚未完成的原生启动，避免串行队列等满连接超时后才恢复页面。
      if (foreground) {
        MeetingStageSession.restoreRetryCount = 0
        void MeetingNativeAudio.stop()
        if (MeetingStageSession.host?.ready === false) MeetingStageSession.host.refreshRenderer()
      }
      else MeetingStageSession.host?.pip.setEnabled(false)
      MeetingStageSession.scheduleAudioHandoff()
      return
    }
    // 没有装入原生 RTC 的普通基座仍维持前台/应用内切页能力；系统后台采集不作虚假承诺。
    MeetingStageSession.host?.keepActive()
    if (foreground) {
      if (MeetingStageSession.isConnected()) MeetingStageSession.host?.readSpeaker()
      MeetingStageSession.updateBackgroundTask()
    }
  }

  private static scheduleAudioHandoff(): void {
    const generation = MeetingStageSession.id
    let restoring = false
    const work = MeetingStageSession.handoffWork.then(async (): Promise<void> => {
      if (generation !== MeetingStageSession.id || !MeetingStageSession.credential ||
          MeetingStageSession.nativeShareRequested) return
      restoring = MeetingStageSession.foreground
      if (restoring) await MeetingStageSession.restoreWebAudio(generation)
      else await MeetingStageSession.startNativeAudio(generation)
    }).catch(async () => {
      if (generation !== MeetingStageSession.id || !MeetingStageSession.credential) return
      MeetingStageSession.controlError = 'native_audio'
      await MeetingNativeAudio.stop()
      if (!restoring && MeetingStageSession.foreground) return
      if (!MeetingStageSession.foreground) {
        MeetingStageSession.audioOwner = 'nativeFailed'
        return
      }
      await MeetingStageSession.resumeWeb(generation)
    })
    MeetingStageSession.handoffWork = work.catch((): void => {})
  }

  private static async startNativeAudio(generation: number): Promise<void> {
    if (MeetingStageSession.taskCancelledByUser) return
    if (MeetingStageSession.audioOwner === 'nativeFailed') {
      const retryCredential = MeetingStageSession.credential
      if (!retryCredential || MeetingStageSession.foreground) return
      await MeetingNativeAudio.stop()
      MeetingNativeAudio.setRemoteAudioMuted(MeetingStageSession.remoteAudioMuted)
      await MeetingNativeAudio.start(generation, retryCredential.url, retryCredential.token,
        MeetingStageSession.restoreMicOn, MeetingStageSession.nativeAudioEvent)
      if (generation === MeetingStageSession.id && !MeetingStageSession.foreground) {
        MeetingStageSession.audioOwner = 'native'
      }
      return
    }
    if (MeetingStageSession.audioOwner !== 'web' || MeetingStageSession.foreground) return
    const host = MeetingStageSession.host
    const credential = MeetingStageSession.credential
    if (!host || !credential) return
    MeetingStageSession.audioOwner = 'toNative'
    MeetingStageSession.restoreMicOn = MeetingStageSession.mic && MeetingStageSession.micAllowed
    MeetingStageSession.restoreCameraOn = MeetingStageSession.camera
    MeetingStageSession.releaseShare()
    await (MeetingStageSession.shareRelease ?? Promise.resolve())
    const left = await host.handoff(generation)
    if (!left) throw new Error('MEETING_WEB_HANDOFF_FAILED')
    if (generation !== MeetingStageSession.id || !MeetingStageSession.credential) return
    if (MeetingStageSession.taskCancelledByUser) throw new Error('MEETING_TASK_CANCELLED')
    if (MeetingStageSession.foreground) {
      await MeetingStageSession.resumeWeb(generation)
      return
    }
    MeetingNativeAudio.setRemoteAudioMuted(MeetingStageSession.remoteAudioMuted)
    await MeetingNativeAudio.start(generation, credential.url, credential.token,
      MeetingStageSession.restoreMicOn, MeetingStageSession.nativeAudioEvent)
    if (generation !== MeetingStageSession.id || MeetingStageSession.foreground) {
      await MeetingNativeAudio.stop()
      await MeetingStageSession.resumeWeb(generation)
      return
    }
    MeetingStageSession.audioOwner = 'native'
    MeetingStageSession.releaseBackgroundTask()
  }

  private static async restoreWebAudio(generation: number): Promise<void> {
    if (MeetingStageSession.audioOwner === 'web') {
      MeetingStageSession.host?.readSpeaker()
      MeetingStageSession.updateBackgroundTask()
      return
    }
    await MeetingNativeAudio.stop()
    await MeetingStageSession.resumeWeb(generation)
  }

  private static async resumeWeb(generation: number): Promise<void> {
    const credential = MeetingStageSession.credential
    const host = MeetingStageSession.host
    if (generation !== MeetingStageSession.id || !credential || !host) return
    MeetingStageSession.audioOwner = 'toWeb'
    const command = new Command()
    command.type = 'connect'
    command.id = generation
    command.url = credential.url
    command.token = credential.token
    command.remoteAudioMuted = MeetingStageSession.remoteAudioMuted
    if (host.ready) await host.send(command)
    else MeetingStageSession.pending = command
  }

  static preserveOnRendererExit(): boolean {
    return MeetingStageSession.credential != null && MeetingStageSession.isConnected()
  }

  /** 页面侧 connect 指令执行失败：走与 ArkWeb 主动上报 error 相同的处理（含回前台重试）。 */
  static notifyConnectFailed(id: number): void {
    const event: BrowserEvent = { type: 'error', id: id, error: 'connect' }
    MeetingStageSession.receive(event)
  }

  /**
   * 渲染器退出但会话要保留时，把播放权交回即将重建的 ArkWeb 页面：
   * 缓存 connect 指令，等新页面 ready 后消费。调用方不直接读写凭证与 owner。
   */
  static retainHandoffForWeb(): void {
    if (MeetingStageSession.nativeShareRequested) return
    const credential = MeetingStageSession.credential
    if (!credential) return
    MeetingStageSession.audioOwner = 'toWeb'
    const command = new Command()
    command.type = 'connect'
    command.id = MeetingStageSession.id
    command.url = credential.url
    command.token = credential.token
    command.remoteAudioMuted = MeetingStageSession.remoteAudioMuted
    MeetingStageSession.pending = command
  }

  static reportAudio(event: string, measurements: string = ''): void {
    try {
      MeetingStageSession.audioDiagnostic?.('event=' + event + ' background=' +
        (MeetingStageSession.foreground ? '0' : '1') + (measurements.length > 0 ? ' ' + measurements : ''))
    } catch (_) {}
  }

  private static taskChanged(event: string, reason: number): void {
    // ArkWeb 重连期间也可能被系统撤销，不能让旧 owner 挡住下次前台申请。
    if (!MeetingStageSession.hasActiveSession()) return
    MeetingStageSession.reportAudio(event, 'reason=' + reason)
    if (event === 'task_cancel') {
      MeetingStageSession.backgroundOwner = ''
      // 用户主动取消时本场不自动拉起。系统取消只在前台重新申请。
      MeetingStageSession.taskCancelledByUser = reason === 1 || reason === 3
      if (MeetingStageSession.foreground) MeetingStageSession.updateBackgroundTask()
    } else if (event === 'task_active') {
      MeetingStageSession.host?.updateCallSession(MeetingStageSession.id, !MeetingStageSession.mic, true)
    }
  }

  private static nativeAudioEvent(generation: number, event: string, measurements: string = ''): void {
    if (generation !== MeetingStageSession.id) return
    MeetingStageSession.reportAudio(event, measurements)
    if (event === 'capture_stalled' || event === 'stream_muted' || event === 'quiet' ||
        event === 'tx_stalled' || event === 'flow') {
      if (MeetingStageSession.mic && MeetingStageSession.micAllowed && !MeetingStageSession.taskCancelledByUser) {
        MeetingStageSession.host?.updateCallSession(generation, false, true)
      }
      return
    }
    if (event === 'mic_failed') {
      MeetingStageSession.mic = false
      MeetingStageSession.host?.updateCallSession(generation, true)
      // 原生采集失败只改变实际状态。回前台仍按退后台前的开麦状态尝试恢复。
      MeetingStageSession.controlError = 'mic'
      return
    }
    if (event !== 'disconnected' || MeetingStageSession.audioOwner !== 'native') return
    if (MeetingStageSession.nativeShareRequested) {
      MeetingStageSession.nativeShareRequested = false
      MeetingStageSession.shareError = 'stopped'
      MeetingStageSession.releaseShare()
    }
    MeetingStageSession.controlError = 'native_audio'
    MeetingStageSession.audioOwner = 'nativeFailed'
    MeetingStageSession.scheduleAudioHandoff()
  }

  private static updateBackgroundTask(): void {
    if (MeetingStageSession.connection === 'disconnected') {
      MeetingStageSession.releaseBackgroundTask()
      return
    }
    const host = MeetingStageSession.host
    // 在前台连上后预先建立 VOIP 任务；退后台接力时原生 owner 会先加入，再释放此 owner，
    // 避免 ArkWeb 离席到 AudioCapturer 启动之间任务被系统撤销。
    if (!host || !MeetingStageSession.foreground || MeetingStageSession.taskCancelledByUser ||
        MeetingStageSession.connection !== 'connected' ||
        MeetingStageSession.backgroundOwner.length > 0 || Date.now() < MeetingStageSession.backgroundRetryAt) return
    const owner = 'meeting:' + MeetingStageSession.id
    MeetingStageSession.backgroundOwner = owner
    host.acquireBackgroundTask(owner, () => {
      return MeetingStageSession.backgroundOwner === owner && MeetingStageSession.foreground &&
        MeetingStageSession.isConnected()
    }).then((granted) => {
      if (MeetingStageSession.backgroundOwner !== owner) return
      if (granted) {
        MeetingStageSession.reportAudio('task_ready')
        // startBackgroundRunning 与窗口 onInactive 存在竞态。任务真正建立后再激活一次，
        // 否则会出现房间仍连接、但 ArkWeb 双向音频同时停掉的假在线状态。
        MeetingStageSession.host?.keepActive()
      } else {
        MeetingStageSession.backgroundOwner = ''
      }
    }).catch(() => {
      if (MeetingStageSession.backgroundOwner !== owner) return
      MeetingStageSession.backgroundOwner = ''
      MeetingStageSession.backgroundRetryAt = Date.now() + 5000
      MeetingStageSession.reportAudio('task_failed')
    })
  }

  private static releaseBackgroundTask(leaving?: Promise<boolean>): void {
    const owner = MeetingStageSession.backgroundOwner
    if (owner.length === 0) return
    MeetingStageSession.backgroundOwner = ''
    // A detached meeting still needs time to send its leave and return screen-share ownership.
    const afterLeave = leaving ?? Promise.resolve(true)
    const shareRelease = MeetingStageSession.shareRelease ?? Promise.resolve()
    afterLeave.then(() => shareRelease).finally(() => EntryVoipBackgroundTask.release(owner)).catch(() => {})
  }

  static isAppForeground(): boolean {
    return MeetingStageSession.foreground
  }

  static control(type: string, on: boolean = false): void {
    if (!MeetingStageSession.isConnected()) return
    if (type === 'remoteAudio') {
      MeetingStageSession.remoteAudioMuted = on
      if (MeetingStageSession.audioOwner !== 'web') {
        MeetingNativeAudio.setRemoteAudioMuted(on)
        return
      }
    }
    if (MeetingStageSession.audioOwner !== 'web' && (type === 'mic' || type === 'camera')) {
      if (on && type === 'mic' && !MeetingStageSession.micAllowed) {
        MeetingStageSession.controlError = 'mic_denied'
        return
      }
      if (type === 'mic') {
        MeetingStageSession.mic = on
        MeetingStageSession.restoreMicOn = on
        MeetingStageSession.host?.updateCallSession(MeetingStageSession.id, !on)
        if (on && MeetingStageSession.nativeShareRequested && MeetingStageSession.foreground &&
            MeetingStageSession.audioOwner === 'native') {
          const generation = MeetingStageSession.id
          MeetingNativeAudio.prepareMicrophone(generation, () => MeetingStageSession.id === generation &&
            MeetingStageSession.foreground && MeetingStageSession.audioOwner === 'native' &&
            MeetingStageSession.mic && MeetingStageSession.micAllowed, true)
        }
        MeetingNativeAudio.mute(!on)
        if (!on) MeetingNativeAudio.releaseMicrophone(MeetingStageSession.id)
      } else {
        MeetingStageSession.camera = on
        MeetingStageSession.restoreCameraOn = on
      }
      return
    }
    if (type === 'mic' && !on) MeetingNativeAudio.releaseMicrophone(MeetingStageSession.id)
    const command = new Command()
    command.type = type
    command.on = on
    command.id = MeetingStageSession.id
    MeetingStageSession.host?.control(command)
  }

  static sendMessage(text: string, name: string, danmaku: boolean): void {
    const command = new Command()
    command.type = 'message'
    command.id = MeetingStageSession.id
    command.text = text
    command.name = name
    command.danmaku = danmaku
    MeetingStageSession.host?.send(command)
  }

  static async prepareNativeShareAudio(): Promise<boolean> {
    if (!MeetingNativeAudio.screenAvailable()) return true
    if (!MeetingStageSession.foreground || !MeetingStageSession.isConnected() ||
        MeetingStageSession.nativeShareRequested || MeetingStageSession.shareLease) return false
    const generation = MeetingStageSession.id
    MeetingStageSession.nativeShareRequested = true
    const work = MeetingStageSession.handoffWork.then(async (): Promise<boolean> => {
      const host = MeetingStageSession.host
      const credential = MeetingStageSession.credential
      if (generation !== MeetingStageSession.id || !host || !credential ||
          !MeetingStageSession.foreground || !MeetingStageSession.nativeShareRequested) return false
      if (MeetingStageSession.audioOwner === 'native') return true
      if (MeetingStageSession.audioOwner !== 'web') return false
      MeetingStageSession.audioOwner = 'toNative'
      MeetingStageSession.restoreMicOn = MeetingStageSession.mic && MeetingStageSession.micAllowed
      MeetingStageSession.restoreCameraOn = MeetingStageSession.camera
      if (!await host.handoff(generation)) throw new Error('MEETING_WEB_HANDOFF_FAILED')
      if (generation !== MeetingStageSession.id) return false
      MeetingNativeAudio.setRemoteAudioMuted(MeetingStageSession.remoteAudioMuted)
      await MeetingNativeAudio.start(generation, credential.url, credential.token,
        MeetingStageSession.restoreMicOn, MeetingStageSession.nativeAudioEvent)
      if (generation !== MeetingStageSession.id) return false
      MeetingStageSession.audioOwner = 'native'
      MeetingStageSession.camera = false
      MeetingStageSession.shared = false
      MeetingStageSession.videos = ''
      host.pip.setEnabled(false)
      MeetingStageSession.releaseBackgroundTask()
      return MeetingStageSession.foreground && MeetingStageSession.nativeShareRequested
    }).catch((): boolean => {
      if (generation === MeetingStageSession.id) MeetingStageSession.audioOwner = 'nativeFailed'
      return false
    })
    MeetingStageSession.handoffWork = work.then((): void => {})
    const ready = await work
    if (!ready && generation === MeetingStageSession.id) MeetingStageSession.finishNativeShare()
    return ready
  }

  static cancelNativeShareAudio(): void {
    if (MeetingStageSession.nativeShareRequested && !MeetingStageSession.shareLease &&
        !MeetingStageSession.shareRelease) {
      MeetingStageSession.finishNativeShare()
    }
  }

  private static finishNativeShare(): void {
    MeetingStageSession.nativeShareRequested = false
    MeetingStageSession.scheduleAudioHandoff()
  }

  static prepareShare(label: string, cancel: string, releaseURL: string, seatToken: string): boolean {
    const native = MeetingNativeAudio.screenAvailable()
    if (!MeetingStageSession.isConnected() || MeetingStageSession.shareRelease || MeetingStageSession.shareLease) return false
    if (native ? !MeetingStageSession.nativeShareRequested || MeetingStageSession.audioOwner !== 'native' ||
        !MeetingStageSession.foreground : !MeetingStageSession.host?.screenSupported) return false
    const roomPath = '/api/instant-message/meetings/public/rooms/'
    const trustedEndpoint = releaseURL.startsWith('https://agent.nuwax.com' + roomPath) ||
      releaseURL.startsWith('https://testagent.xspaceagi.com' + roomPath)
    if (!trustedEndpoint || !releaseURL.endsWith('/share-holder/release') || seatToken.length === 0) return false
    MeetingStageSession.nextShareId += 1
    const shareId = MeetingStageSession.nextShareId
    MeetingStageSession.shareLease = { id: shareId, url: releaseURL, token: seatToken }
    MeetingStageSession.shareError = ''
    if (native) {
      if (MeetingNativeAudio.nativeStartScreen?.() !== true) {
        MeetingStageSession.shareLease = undefined
        MeetingStageSession.shareError = 'screen_capture_failed'
        return false
      }
      MeetingStageSession.nativeSharePoll = setInterval((): void => {
        const status = MeetingNativeAudio.nativeScreenStatus?.() ?? -1
        if (status === 1) {
          MeetingStageSession.sharing = true
          MeetingStageSession.clearShareStartTimer()
        } else if (status < 0) {
          const error = status === -2 ? 'cancelled' : status === -3 ? 'stopped' :
            status === -4 ? 'screen_capture_permission' : status === -5 ? 'screen_share_publish' : 'screen_capture_failed'
          MeetingStageSession.shareFailed(shareId, error)
        }
      }, 150)
      MeetingStageSession.shareStartTimer = setTimeout(() => {
        MeetingStageSession.shareFailed(shareId, 'screen_capture_timeout')
      }, 45000)
      return true
    }
    MeetingStageSession.captureArmed = true
    const command = new Command()
    command.type = 'prepareShare'
    command.id = MeetingStageSession.id
    command.shareId = shareId
    command.text = label
    command.name = cancel
    MeetingStageSession.shareStartTimer = setTimeout(() => {
      MeetingStageSession.shareFailed(shareId, 'screen_capture_timeout')
    }, 65000)
    MeetingStageSession.host?.send(command)
    return true
  }

  static stopShare(): void {
    const lease = MeetingStageSession.shareLease
    if (!lease) return
    const command = new Command()
    command.type = 'stopShare'
    command.id = MeetingStageSession.id
    command.shareId = lease.id
    MeetingStageSession.host?.send(command)
    MeetingStageSession.releaseShare()
  }

  static shareFailed(id: number, error: string): void {
    if (MeetingStageSession.shareLease?.id !== id) return
    MeetingStageSession.shareError = error
    MeetingStageSession.stopShare()
  }

  private static clearShareStartTimer(): void {
    if (MeetingStageSession.shareStartTimer === -1) return
    clearTimeout(MeetingStageSession.shareStartTimer)
    MeetingStageSession.shareStartTimer = -1
  }

  static isShareReleaseRunning(): boolean {
    return MeetingStageSession.shareRelease !== undefined
  }

  private static releaseShare(): void {
    if (MeetingStageSession.nativeSharePoll !== -1) {
      clearInterval(MeetingStageSession.nativeSharePoll)
      MeetingStageSession.nativeSharePoll = -1
      MeetingNativeAudio.nativeStopScreen?.()
    }
    MeetingStageSession.clearShareStartTimer()
    MeetingStageSession.captureArmed = false
    MeetingStageSession.captureAllowed = false
    MeetingStageSession.sharing = false
    MeetingStageSession.awaitingCapture = false
    const lease = MeetingStageSession.shareLease
    if (!lease) return
    MeetingStageSession.shareLease = undefined
    const generation = MeetingStageSession.id
    MeetingStageSession.shareRelease = MeetingStageSession.releaseShareAtServer(lease).finally(() => {
      MeetingStageSession.shareRelease = undefined
      if (generation === MeetingStageSession.id && MeetingStageSession.nativeShareRequested) {
        MeetingStageSession.finishNativeShare()
      }
    })
  }

  private static async releaseShareAtServer(lease: ShareLease): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      let request: http.HttpRequest | undefined
      try {
        request = http.createHttp()
        const response = await request.request(lease.url, {
          method: http.RequestMethod.POST,
          header: { 'content-type': 'application/json' },
          extraData: JSON.stringify({ token: lease.token }),
          connectTimeout: 3000, readTimeout: 3000, expectDataType: http.HttpDataType.STRING,
        })
        if (response.responseCode < 500 && response.responseCode !== 429) {
          if (response.responseCode !== 200 || typeof response.result !== 'string') return
          const result = JSON.parse(response.result) as ShareReleaseResponse
          // Releasing a seat that has already been replaced is terminal.
          if (result.code !== 'IM_30004') return
        }
      } catch (_) {
        // A bounded retry covers a transient connection failure.
      } finally {
        try { request?.destroy() } catch (_) {}
      }
      if (attempt === 0) await new Promise<void>((resolve) => { setTimeout(resolve, 500) })
    }
  }

  static receive(event: BrowserEvent): void {
    if (event.id !== MeetingStageSession.id) return
    if (event.type === 'state') {
      if (MeetingStageSession.nativeShareRequested && MeetingStageSession.audioOwner !== 'web') return
      // 接力期间 ArkWeb 的 Disconnected 是预期状态，不能把仍在原生通话的会议判成退会。
      // `toWeb` 也必须忽略：回前台时 Web 连接失败会先发 disconnected，随后由恢复重试
      // 重新连接；若此处提前落成 disconnected，页面会清空宫格并弹出「连接会议失败」。
      if (event.connection === 'disconnected' && MeetingStageSession.audioOwner !== 'web') return
      const returningToWeb = event.connection === 'connected' && MeetingStageSession.audioOwner === 'toWeb'
      const becameConnected = event.connection === 'connected' && MeetingStageSession.connection !== 'connected'
      MeetingStageSession.connection = event.connection ?? ''
      if (returningToWeb) MeetingStageSession.audioOwner = 'web'
      if (returningToWeb) {
        if (MeetingStageSession.restoreRetryTimer >= 0) clearTimeout(MeetingStageSession.restoreRetryTimer)
        MeetingStageSession.restoreRetryTimer = -1
        MeetingStageSession.restoreRetryCount = 0
        MeetingStageSession.error = ''
      }
      if (returningToWeb && MeetingStageSession.remoteAudioMuted) {
        MeetingStageSession.control('remoteAudio', true)
      }
      if (becameConnected) MeetingStageSession.host?.readSpeaker()
      if (MeetingStageSession.connection === 'disconnected') {
        MeetingStageSession.releaseShare()
        MeetingStageSession.host?.closeCallSession()
        MeetingNativeAudio.releaseMicrophone(event.id)
      }
      MeetingStageSession.people = event.people ?? 0
      if (MeetingStageSession.audioOwner === 'web') {
        const mic = event.mic === true
        if (event.connection === 'connected' && (becameConnected || returningToWeb || mic !== MeetingStageSession.mic)) {
          MeetingStageSession.host?.updateCallSession(event.id, !mic)
        }
        MeetingStageSession.mic = mic
      }
      MeetingStageSession.camera = event.camera === true
      MeetingStageSession.micAllowed = event.micAllowed === true
      MeetingStageSession.cameraAllowed = event.cameraAllowed === true
      // 交接时若收到明确的发布权撤销，废弃预开的采集器和待恢复的开麦意愿。
      if (event.connection === 'connected' && event.micAllowed === false &&
          (MeetingStageSession.audioOwner === 'toNative' || MeetingStageSession.audioOwner === 'native') &&
          MeetingStageSession.restoreMicOn) MeetingStageSession.control('mic', false)
      if (MeetingStageSession.audioOwner === 'web' && MeetingStageSession.foreground &&
          event.connection === 'connected') {
        const restoringMic = returningToWeb && MeetingStageSession.restoreMicOn
        if (MeetingStageSession.micAllowed && MeetingStageSession.mic && MeetingNativeAudio.available()) {
          const generation = event.id
          MeetingNativeAudio.prepareMicrophone(generation, () => MeetingStageSession.id === generation &&
            MeetingStageSession.foreground && MeetingStageSession.audioOwner === 'web' &&
            MeetingStageSession.mic && MeetingStageSession.micAllowed)
        } else if (!restoringMic || !MeetingStageSession.micAllowed) {
          MeetingNativeAudio.releaseMicrophone(event.id)
        }
      }
      // 初始开麦仍走 control：由 ArkTS 先校验发布权限并申请系统麦克风授权，
      // 不让 ArkWeb 直接绕过原生权限链路。清标记后，断线重连不会擅自重开麦。
      if (becameConnected && MeetingStageSession.initialMicOn) {
        MeetingStageSession.initialMicOn = false
        MeetingStageSession.control('mic', true)
      }
      if (returningToWeb) {
        const restoreMic = MeetingStageSession.restoreMicOn
        const restoreCamera = MeetingStageSession.restoreCameraOn
        MeetingStageSession.restoreMicOn = false
        MeetingStageSession.restoreCameraOn = false
        if (restoreMic) MeetingStageSession.control('mic', true)
        if (restoreCamera) MeetingStageSession.control('camera', true)
      }
      MeetingStageSession.level = event.level ?? 0
      MeetingStageSession.raised = event.raised === true
      MeetingStageSession.remoteSpeaker = event.remoteSpeaker ?? ''
      MeetingStageSession.metadata = event.metadata ?? ''
      MeetingStageSession.videos = event.videos ?? ''
      MeetingStageSession.shared = event.shared === true
      MeetingStageSession.host?.pip.setEnabled(MeetingStageSession.isConnected() &&
        (MeetingStageSession.camera || MeetingStageSession.shared || MeetingStageSession.videos.length > 0))
      const lease = MeetingStageSession.shareLease
      const currentShare = lease != null && lease.id === event.shareId
      MeetingStageSession.sharing = currentShare && event.sharing === true
      MeetingStageSession.awaitingCapture = currentShare && event.awaitingCapture === true
      MeetingStageSession.captureAllowed = currentShare && event.captureAllowed === true
      if (MeetingStageSession.sharing) MeetingStageSession.clearShareStartTimer()
      MeetingStageSession.updateBackgroundTask()
      if (becameConnected && !MeetingStageSession.foreground && MeetingNativeAudio.available() &&
          MeetingStageSession.credential) MeetingStageSession.scheduleAudioHandoff()
    } else if (event.type === 'shareError') {
      MeetingStageSession.shareFailed(event.shareId ?? 0, event.error ?? '')
    } else if (event.type === 'message' && event.message) {
      if (MeetingStageSession.messages.length >= 100) MeetingStageSession.messages.shift()
      MeetingStageSession.messages.push(event.message)
    } else if (event.type === 'stageTap' && event.identity && MeetingStageSession.mount) {
      MeetingStageSession.stageTap = JSON.stringify(event)
    } else if (event.type === 'error') {
      if (event.error === 'connect' && MeetingStageSession.audioOwner === 'toWeb' &&
          MeetingStageSession.foreground && MeetingStageSession.restoreRetryCount < 3) {
        const generation = MeetingStageSession.id
        MeetingStageSession.restoreRetryCount += 1
        if (MeetingStageSession.restoreRetryTimer >= 0) clearTimeout(MeetingStageSession.restoreRetryTimer)
        MeetingStageSession.restoreRetryTimer = setTimeout(() => {
          MeetingStageSession.restoreRetryTimer = -1
          if (generation === MeetingStageSession.id && MeetingStageSession.audioOwner === 'toWeb' &&
              MeetingStageSession.foreground) void MeetingStageSession.resumeWeb(generation)
        }, MeetingStageSession.restoreRetryCount * 1500)
      } else if (event.error === 'connect') MeetingStageSession.error = event.error
      else MeetingStageSession.controlError = event.error ?? ''
    }
  }
}

export class MeetingStageHost {
  controller: webview.WebviewController = new webview.WebviewController()
  readonly pip: HarmonyVideoPiP = new HarmonyVideoPiP(this.controller, PiPWindow.PiPTemplateType.VIDEO_MEETING, 320, 180)
  ready: boolean = false
  screenSupported: boolean = false
  private context: common.UIAbilityContext
  private stage: BuilderNode<[MeetingStageHost]> | undefined
  private stagePresentation: string = ''
  leaving: Promise<boolean> | undefined
  private leavingId: number = -1
  private leaveTimer: number = -1
  private finishLeaving: ((left: boolean) => void) | undefined
  private handoffId: number = -1
  private handoffTimer: number = -1
  private finishHandoff: ((left: boolean) => void) | undefined
  private tasks: Promise<void> = Promise.resolve()
  private callSessionWork: Promise<void> = Promise.resolve()
  private callSession: avSession.AVSession | undefined
  private callController: avSession.AVSessionController | undefined
  private callSessionMuted: boolean | undefined
  private callRetryTimer: number = -1
  private callRetries: number = 0
  private activeRetryTimer: number = -1

  constructor(context: common.UIAbilityContext) {
    this.context = context
  }

  frame(context: UIContext): FrameNode | null {
    if (!this.stage) {
      const stage = new BuilderNode<[MeetingStageHost]>(context)
      this.stage = stage
      stage.build(wrapBuilder<[MeetingStageHost]>(buildMeetingStage), this)
    }
    return this.stage.getFrameNode()
  }

  keepActive(): void {
    if (!this.ready) return
    try { this.controller.onActive() } catch (_) {}
    // NodeController.rebuild() 和应用窗口退后台会在当前回调之后才把 Web 标成 inactive。
    // 延迟重放一次 onActive，确保长时任务持有期间 WebRTC 不因最终生命周期状态被挂起。
    if (this.activeRetryTimer >= 0) clearTimeout(this.activeRetryTimer)
    this.activeRetryTimer = setTimeout(() => {
      this.activeRetryTimer = -1
      if (MeetingStageSession.host !== this || !this.ready ||
          (!MeetingStageSession.isConnected() && MeetingStageSession.connection !== 'connecting')) return
      try { this.controller.onActive() } catch (_) {}
    }, 120)
  }

  setStagePresentation(presentation: string): void {
    this.stagePresentation = presentation
    if (this.ready && presentation.length > 0) {
      this.controller.runJavaScript('window.meetingMedia.setStagePresentation(' +
        JSON.stringify(presentation) + ')').catch(() => {})
    }
  }

  dispose(): void {
    this.closeCallSession()
    if (this.activeRetryTimer >= 0) clearTimeout(this.activeRetryTimer)
    this.activeRetryTimer = -1
    this.ready = false
    this.completeHandoff(this.handoffId, false)
    this.pip.detach()
    this.stage?.dispose()
    this.stage = undefined
  }

  acquireBackgroundTask(owner: string, needed: () => boolean): Promise<boolean> {
    return EntryVoipBackgroundTask.acquire(owner, this.context, needed)
  }

  updateCallSession(id: number, muted: boolean, verify: boolean = false): void {
    this.callSessionWork = this.callSessionWork.then(async (): Promise<void> => {
      if (MeetingStageSession.host !== this || MeetingStageSession.id !== id || !MeetingStageSession.isConnected()) return
      try {
        if (!this.callSession) {
          // 保留同一个系统通话会话，覆盖 ArkWeb 离席与原生 RTC 接管之间的空窗。
          if (!MeetingStageSession.isAppForeground()) return
          const session = await avSession.createAVSession(this.context, 'nuwax-meeting', 'voice_call')
          this.callSession = session
          await session.setAVCallState({ state: avSession.CallState.CALL_STATE_ACTIVE, muted })
          await session.activate()
          this.callSessionMuted = muted
          MeetingStageSession.reportAudio('av_active')
        } else {
          const session = this.callSession
          let inactive = false
          if (verify) {
            if (!this.callController) this.callController = await session.getController()
            inactive = !(await this.callController.isActive())
            if (MeetingStageSession.id !== id || !MeetingStageSession.isConnected() ||
                muted !== !MeetingStageSession.mic) return
          }
          if (this.callSessionMuted !== muted || inactive) {
            await session.setAVCallState({ state: avSession.CallState.CALL_STATE_ACTIVE, muted })
            if (inactive) {
              await session.activate()
              MeetingStageSession.reportAudio('av_reactivated')
            }
            this.callSessionMuted = muted
          }
        }
        this.clearCallRetry()
      } catch (error) {
        const code = (error as BusinessError)?.code ?? 0
        if (MeetingStageSession.id === id) MeetingStageSession.reportAudio('av_failed', 'code=' + code)
        if (this.callSessionMuted === undefined || code === 6600102) await this.destroyCallSession()
        if (code === 6600103) this.callController = undefined
        if (this.callRetryTimer >= 0 || this.callRetries >= 2 || MeetingStageSession.id !== id ||
            !MeetingStageSession.isAppForeground() || !MeetingStageSession.isConnected()) return
        this.callRetries++
        this.callRetryTimer = setTimeout(() => {
          this.callRetryTimer = -1
          if (MeetingStageSession.id === id && MeetingStageSession.isAppForeground()) {
            this.updateCallSession(id, !MeetingStageSession.mic, true)
          }
        }, this.callRetries * 1000)
      }
    })
  }

  private clearCallRetry(): void {
    if (this.callRetryTimer >= 0) clearTimeout(this.callRetryTimer)
    this.callRetryTimer = -1
    this.callRetries = 0
  }

  closeCallSession(): void {
    this.clearCallRetry()
    this.callSessionWork = this.callSessionWork.then(() => this.destroyCallSession())
  }

  private async destroyCallSession(): Promise<void> {
    const session = this.callSession
    const controller = this.callController
    this.callController = undefined
    this.callSession = undefined
    this.callSessionMuted = undefined
    if (controller) {
      try { await controller.destroy() } catch (_) {}
    }
    if (!session) return
    try {
      await session.destroy()
    } catch (_) {}
  }

  leave(id: number): Promise<boolean> {
    if (!this.ready) return Promise.resolve(false)
    const leaving = new Promise<boolean>((resolve) => { this.finishLeaving = resolve })
    this.leaving = leaving
    this.leavingId = id
    this.leaveTimer = setTimeout(() => { this.completeLeave(id, false) }, 2500)
    const command = new Command()
    command.type = 'disconnect'
    command.id = id
    this.send(command)
    return leaving
  }

  handoff(id: number): Promise<boolean> {
    if (!this.ready || this.leaving || this.finishHandoff) return Promise.resolve(false)
    const handoff = new Promise<boolean>((resolve) => { this.finishHandoff = resolve })
    this.handoffId = id
    this.handoffTimer = setTimeout(() => { this.completeHandoff(id, false) }, 2500)
    const command = new Command()
    command.type = 'handoff'
    command.id = id
    this.send(command)
    return handoff
  }

  private completeHandoff(id: number, left: boolean): void {
    if (id !== this.handoffId || !this.finishHandoff) return
    clearTimeout(this.handoffTimer)
    this.handoffTimer = -1
    this.handoffId = -1
    const finish = this.finishHandoff
    this.finishHandoff = undefined
    finish(left)
  }

  private completeLeave(id: number, left: boolean): void {
    if (id !== this.leavingId || !this.finishLeaving) return
    clearTimeout(this.leaveTimer)
    this.leaveTimer = -1
    this.leavingId = -1
    this.leaving = undefined
    const finish = this.finishLeaving
    this.finishLeaving = undefined
    finish(left)
    MeetingStageSession.flush()
    MeetingStageSession.releaseIdleHost()
  }

  postMessage(raw: string): void {
    if (MeetingStageSession.host !== this || !this.ready || raw.length > 16384) return
    try {
      const event = JSON.parse(raw) as BrowserEvent
      if (event.type === 'leaveComplete') this.completeLeave(event.id, event.left === true)
      else if (event.type === 'handoffComplete') this.completeHandoff(event.id, event.left === true)
      else MeetingStageSession.receive(event)
    } catch (_) {}
  }

  postPiPFrame(source: string): void {
    this.pip.postFrame(source)
  }

  loaded(url: string): void {
    if (!this.isAsset(url, 'media.html')) return
    const probe = 'typeof window.meetingMedia?.dispatch === "function" ? (typeof navigator.mediaDevices?.getDisplayMedia === "function" ? 2 : 1) : 0'
    this.controller.runJavaScript(probe).then((result) => {
      if (MeetingStageSession.host !== this) return
      this.ready = result === '1' || result === '2'
      this.screenSupported = result === '2'
      if (this.ready) {
        this.setStagePresentation(this.stagePresentation)
        MeetingStageSession.flush()
      } else MeetingStageSession.error = 'connect'
    }).catch(() => {
      if (MeetingStageSession.host === this) MeetingStageSession.error = 'connect'
    })
  }

  isAsset(url: string, name: string): boolean {
    return url === mediaOrigin + '/' + name
  }

  private assetNotFound(): WebResourceResponse {
    const response = new WebResourceResponse()
    response.setResponseData('')
    response.setResponseMimeType('text/plain')
    response.setResponseEncoding('utf-8')
    response.setResponseCode(404)
    response.setReasonMessage('Not Found')
    response.setResponseIsReady(true)
    return response
  }

  assetResponse(url: string): WebResourceResponse {
    const html = this.isAsset(url, 'media.html')
    if (!html && !this.isAsset(url, 'room.js')) return this.assetNotFound()
    const file = html ? meetingAsset : meetingScriptAsset
    try {
      const bytes = this.context.resourceManager.getRawFileContentSync(file)
      const response = new WebResourceResponse()
      response.setResponseData(util.TextDecoder.create('utf-8').decodeToString(bytes))
      response.setResponseMimeType(html ? 'text/html' : 'text/javascript')
      response.setResponseEncoding('utf-8')
      response.setResponseCode(200)
      response.setReasonMessage('OK')
      response.setResponseIsReady(true)
      return response
    } catch (_) { return this.assetNotFound() }
  }

  rendererExited(): void {
    if (MeetingStageSession.host !== this) return
    this.ready = false
    this.screenSupported = false
    if (MeetingStageSession.preserveOnRendererExit()) {
      this.completeHandoff(this.handoffId, false)
      MeetingStageSession.retainHandoffForWeb()
      if (MeetingStageSession.isAppForeground()) this.refreshRenderer()
      return
    }
    MeetingStageSession.disconnect()
    this.completeLeave(this.leavingId, false)
    MeetingStageSession.error = 'connect'
  }

  refreshRenderer(): void {
    try { this.controller.refresh() } catch (_) {}
  }

  captureOriginAllowed(origin: string): boolean {
    return origin === mediaOrigin || origin === mediaOrigin + '/' || origin === mediaURL
  }

  requestScreenCapture(handler: ScreenCaptureHandler): void {
    // The bridge allows this only while the current share's getDisplayMedia request is pending.
    if (MeetingStageSession.host !== this || !MeetingStageSession.isConnected() ||
      !MeetingStageSession.captureArmed || !MeetingStageSession.captureAllowed ||
      !this.captureOriginAllowed(handler.getOrigin())) {
      handler.deny()
      return
    }
    MeetingStageSession.captureArmed = false
    try {
      handler.grant({ captureMode: WebCaptureMode.HOME_SCREEN })
    } catch (_) {
      MeetingStageSession.shareError = 'screen_capture_permission'
      MeetingStageSession.stopShare()
      try { handler.deny() } catch (_) {}
    }
  }

  async send(command: Command): Promise<void> {
    if (!this.ready) return
    const id = command.id
    const encoded = JSON.stringify(command)
    // The join credential is consumed once by the local page.
    command.token = undefined
    try {
      await this.controller.runJavaScript('window.meetingMedia.dispatch(' + encoded + ')')
    } catch (_) {
      if (command.type === 'disconnect') {
        this.completeLeave(id, false)
        return
      }
      if (command.type === 'handoff') {
        this.completeHandoff(id, false)
        return
      }
      if (MeetingStageSession.host !== this || MeetingStageSession.id !== id) return
      if (command.type === 'connect') MeetingStageSession.notifyConnectFailed(id)
      if (command.type === 'prepareShare') {
        MeetingStageSession.shareFailed(command.shareId ?? 0, 'screen_capture_failed')
      }
    }
  }

  control(command: Command): void {
    this.tasks = this.tasks.then(async () => {
      if (MeetingStageSession.host !== this || MeetingStageSession.id !== command.id) return
      if (command.type === 'speaker') {
        if (!MeetingStageSession.isConnected()) return
        const applied = await MeetingStageSession.setSpeakerRoute(command.on === true, command.id)
        if (!applied && MeetingStageSession.host === this && MeetingStageSession.id === command.id &&
            MeetingStageSession.isConnected()) MeetingStageSession.controlError = command.type
        return
      }
      if (command.on && (command.type === 'mic' || command.type === 'camera')) {
        const allowed = command.type === 'mic' ? MeetingStageSession.micAllowed : MeetingStageSession.cameraAllowed
        if (!allowed) {
          // 主持人撤了发布权限（禁止发言 / 未授权摄像头）：这不是设备故障，
          // 用 *_denied 区分开，页面才能给出「已禁言」而不是泛化的「操作失败」。
          if (MeetingStageSession.host === this && MeetingStageSession.id === command.id) {
            MeetingStageSession.controlError = command.type + '_denied'
          }
          return
        }
        if (!MeetingStageSession.isAppForeground()) throw new Error('media permission')
        const permission: Permissions = command.type === 'mic' ? 'ohos.permission.MICROPHONE' : 'ohos.permission.CAMERA'
        const manager = abilityAccessCtrl.createAtManager()
        if (manager.checkAccessTokenSync(this.context.applicationInfo.accessTokenId, permission) !== 0) {
          const result = await manager.requestPermissionsFromUser(this.context, [permission])
          if (result.authResults[0] !== 0) throw new Error('permission')
        }
      }
      if (MeetingStageSession.host === this && MeetingStageSession.id === command.id) await this.send(command)
    }).catch(() => {
      if (MeetingStageSession.id === command.id) MeetingStageSession.controlError = command.type
    })
  }

  readSpeaker(): boolean {
    try {
      // 会议里音频走应用级 AudioSession：有会话时以它记录的输出设备为准。
      const manager = audio.getAudioManager()
      const session = manager.getSessionManager()
      if (session.isAudioSessionActivated()) {
        const device = session.getDefaultOutputDevice()
        if (device !== audio.DeviceType.DEFAULT) {
          MeetingStageSession.speaker = device === audio.DeviceType.SPEAKER
          return true
        }
      }
      // 还没切过（没有会话/未设置）时退回系统当前通信路由，给图标一个初始值。
      MeetingStageSession.speaker = manager.getRoutingManager().isCommunicationDeviceActiveSync(
        audio.CommunicationDeviceType.SPEAKER)
      return true
    } catch (_) {
      return false
    }
  }

  captureResourceAllowed(resource: string): boolean {
    if (MeetingStageSession.host !== this || !MeetingStageSession.isConnected()) return false
    const manager = abilityAccessCtrl.createAtManager()
    const token = this.context.applicationInfo.accessTokenId
    if (resource === ProtectedResourceType.AUDIO_CAPTURE) return MeetingStageSession.micAllowed &&
      manager.checkAccessTokenSync(token, 'ohos.permission.MICROPHONE') === 0
    if (resource === ProtectedResourceType.VIDEO_CAPTURE) return MeetingStageSession.cameraAllowed &&
      manager.checkAccessTokenSync(token, 'ohos.permission.CAMERA') === 0
    return false
  }
}

export class MeetingStageMount extends NodeController {
  readonly id: number
  private host: MeetingStageHost
  private attached: boolean = true

  constructor(id: number, host: MeetingStageHost) {
    super()
    this.id = id
    this.host = host
  }

  makeNode(context: UIContext): FrameNode | null {
    return this.attached ? this.host.frame(context) : null
  }

  aboutToAppear(): void {
    if (!this.attached) return
    this.host.keepActive()
  }

  reattach(): void {
    this.attached = true
    this.rebuild()
    this.host.keepActive()
  }

  detach(): void {
    this.attached = false
    try { this.rebuild() } catch (_) {}
    // Keep the Web page and room alive when the in-app meeting view is popped.
    this.host.keepActive()
  }
}

@Builder
export function buildMeetingMount(mount: MeetingStageMount) {
  NodeContainer(mount).width('100%').height('100%')
}

@Component
struct MeetingStageWeb {
  host: MeetingStageHost = MeetingStageSession.host as MeetingStageHost

  build() {
    Web({ src: mediaURL, controller: this.host.controller })
      .width('100%').height('100%')
      .javaScriptAccess(true).domStorageAccess(false).fileAccess(false).mediaPlayGestureAccess(false)
      .javaScriptProxy({
        object: this.host, name: 'NuwaxMeeting', methodList: ['postMessage', 'postPiPFrame'],
        controller: this.host.controller
      })
      .onLoadIntercept((event) => {
        const url = event.data.getRequestUrl()
        return event.data.isMainFrame() && !this.host.isAsset(url, 'media.html')
      })
      .onInterceptRequest((event) => this.host.assetResponse(event.request.getRequestUrl()))
      .onPageEnd((event) => { this.host.loaded(event.url) })
      .onRenderExited((_event) => { this.host.rendererExited() })
      .onScreenCaptureRequest((event) => { this.host.requestScreenCapture(event.handler) })
      .onPermissionRequest((event) => {
        if (!this.host.captureOriginAllowed(event.request.getOrigin())) {
          event.request.deny()
          return
        }
        const resources = event.request.getAccessibleResource().filter((resource) => this.host.captureResourceAllowed(resource))
        if (resources.length > 0) event.request.grant(resources)
        else event.request.deny()
      })
  }
}

@Builder
function buildMeetingStage(host: MeetingStageHost) {
  Stack() {
    HarmonyVideoPiPSurface({ pip: host.pip })
    MeetingStageWeb({ host: host })
  }.width('100%').height('100%')
}
