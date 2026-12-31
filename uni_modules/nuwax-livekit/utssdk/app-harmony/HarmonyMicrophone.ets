import { abilityAccessCtrl, common } from '@kit.AbilityKit'
import { audio } from '@kit.AudioKit'

const POLLS_PER_WINDOW = 9 // 9 × 120 ms
const MISSING_WINDOWS = 3
const QUIET_WINDOWS = 10
const MAX_CAPTURE_RETRIES = 2

interface UplinkSample {
  tx: number
  signal: number
  rx: number
  missing: number
}

type UplinkEvent = (event: string, sample?: UplinkSample) => void

// 按实际执行的采样窗口计数。系统挂起后恢复的第一次轮询不能直接判定断流。
class UplinkHealth {
  ticks: number = 0
  received: boolean = false
  missing: number = 0
  attempts: number = 0
  exhausted: boolean = false
  tx: number = -1
  signal: number = -1
  quiet: number = 0
  stalled: number = 0
  condition: string = ''
}

// 一支采集器对应一个实例。业务层拥有通话、发布意愿和释放时机，插件不直接依赖 RTC 库。
export class HarmonyMicrophone {
  state: audio.AudioState | undefined
  recovery: Promise<void> | undefined
  private readonly context: common.UIAbilityContext
  private interrupted: boolean = false
  private focusMuted: boolean = false
  private muted: boolean = false
  private health: UplinkHealth = new UplinkHealth()
  private onRead: (data: ArrayBuffer) => void = () => {}
  private readDetached: boolean = false

  constructor(context: common.UIAbilityContext) {
    this.context = context
  }

  async bind(capturer: audio.AudioCapturer, write: (data: ArrayBuffer) => void): Promise<void> {
    // API 20 起可由系统在焦点被抢占期间输出静音。旧系统仍走中断监听。
    try { await capturer.setWillMuteWhenInterrupted(true) } catch (_) {}
    capturer.on('stateChange', (state: audio.AudioState) => { this.state = state })
    capturer.on('audioCapturerChange', (info: audio.AudioCapturerChangeInfo) => {
      if (info.muted !== undefined) this.muted = info.muted
    })
    capturer.on('audioInterrupt', (event: audio.InterruptEvent) => {
      const hint = event.hintType
      if (hint === audio.InterruptHint.INTERRUPT_HINT_PAUSE || hint === audio.InterruptHint.INTERRUPT_HINT_STOP) {
        this.interrupted = true
      } else if (hint === audio.InterruptHint.INTERRUPT_HINT_RESUME) {
        this.interrupted = false
      } else if (hint === audio.InterruptHint.INTERRUPT_HINT_MUTE) {
        this.focusMuted = true
      } else if (hint === audio.InterruptHint.INTERRUPT_HINT_UNMUTE) {
        this.focusMuted = false
      }
    })
    this.onRead = (data: ArrayBuffer) => {
      if (!data.byteLength) return
      this.health.received = true
      if (!this.interrupted && !this.focusMuted && !this.muted) write(data)
    }
    capturer.on('readData', this.onRead)
  }

  // 主动静音、重新开麦或切换席位时，即便同一支采集器也要作废旧的恢复请求。
  reset(): void {
    this.health = new UplinkHealth()
  }

  poll(capturer: audio.AudioCapturer, requested: () => boolean, taskActive: () => boolean,
    status: (field: number) => number, report: UplinkEvent): void {
    const health = this.health
    if (++health.ticks % POLLS_PER_WINDOW !== 0 || !requested()) return
    const tx = status(2)
    const signal = status(4)
    const received = health.received
    health.received = false
    health.stalled = received && tx === health.tx ? health.stalled + 1 : 0
    health.quiet = received && signal === health.signal ? health.quiet + 1 : 0
    health.tx = tx
    health.signal = signal
    if (this.recovery) return
    if (this.muted || health.quiet === QUIET_WINDOWS || !received) {
      try {
        const muted = capturer.getCurrentAudioCapturerChangeInfo().muted
        if (muted !== undefined) this.muted = muted
      } catch (_) {}
    }
    const blocked = this.interrupted || this.focusMuted || !taskActive() ||
      (!received && !this.canAccessMicrophone())
    health.missing = received || blocked || this.muted ? 0 : health.missing + 1
    if (received) {
      health.attempts = 0
      health.exhausted = false
    }
    // 安静的房间和软件降噪也会连续输出零帧。仅凭电平或网络发送计数绝不能重开麦克风。
    let condition = 'flow'
    if (blocked) condition = 'interrupted'
    else if (this.muted) condition = 'stream_muted'
    else if (health.missing >= MISSING_WINDOWS) condition = 'capture_stalled'
    else if (!received) return
    else if (health.stalled >= 4) condition = 'tx_stalled'
    else if (health.quiet >= QUIET_WINDOWS) condition = 'quiet'
    if (health.condition !== condition || health.ticks % (60 * POLLS_PER_WINDOW) === 0) {
      health.condition = condition
      report(condition, { tx, signal, rx: status(3), missing: health.missing })
    }
    if (condition !== 'capture_stalled' || health.missing % MISSING_WINDOWS !== 0) return
    if (health.attempts >= MAX_CAPTURE_RETRIES) {
      if (!health.exhausted) report('mic_failed')
      health.exhausted = true
      return
    }
    health.attempts++
    this.recovery = this.resume(capturer, health, requested, taskActive, report).finally(() => {
      this.recovery = undefined
    })
  }

  private canAccessMicrophone(): boolean {
    try {
      if (abilityAccessCtrl.createAtManager().checkAccessTokenSync(this.context.applicationInfo.accessTokenId,
        'ohos.permission.MICROPHONE') !== 0) return false
      const volume = audio.getAudioManager().getVolumeManager().getVolumeGroupManagerSync(audio.DEFAULT_VOLUME_GROUP_ID)
      return !volume.isMicrophoneMuteSync()
    } catch (_) {
      return false
    }
  }

  private async resume(capturer: audio.AudioCapturer, health: UplinkHealth,
    requested: () => boolean, taskActive: () => boolean, report: UplinkEvent): Promise<void> {
    const canResume = (): boolean => this.health === health && requested() && taskActive() &&
      !this.interrupted && !this.focusMuted && !this.muted && this.canAccessMicrophone()
    try {
      if (!canResume()) return
      const state = capturer.state ?? this.state
      const running = state === audio.AudioState.STATE_RUNNING
      if (running && health.attempts === 1 && !this.readDetached) {
        // 优先恢复回调，保留前台已启动的流。
        capturer.off('readData', this.onRead)
        this.readDetached = true
      }
      if (this.readDetached) {
        // off 成功但 on 抛错时，下一次恢复也必须先补回监听，否则重启后仍收不到帧。
        capturer.on('readData', this.onRead)
        this.readDetached = false
        report('capture_rebind')
        if (running && health.attempts === 1) return
      }
      if (running) {
        await capturer.stop()
        if (!canResume()) return
      } else if (state !== audio.AudioState.STATE_PAUSED && state !== audio.AudioState.STATE_STOPPED) {
        return
      }
      // 不创建新采集器、不请求权限、不重入房间或解除 RTC 静音。真正恢复以新回调为准。
      report('capture_resume')
      await capturer.start()
    } catch (_) {
      if (this.health === health && requested()) {
        report('capture_retry_failed')
      }
    }
  }
}
