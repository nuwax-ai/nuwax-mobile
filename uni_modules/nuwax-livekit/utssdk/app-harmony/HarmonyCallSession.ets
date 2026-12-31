import { common } from '@kit.AbilityKit'
import { avSession } from '@kit.AVSessionKit'
import { BusinessError } from '@kit.BasicServicesKit'

// 每个媒体宿主持有自己的会话。串行处理系统调用，避免挂断后迟到的激活影响下一通。
export class HarmonyCallSession {
  private readonly context: common.UIAbilityContext
  private readonly tag: string
  private version: number = 0
  private callSessionWork: Promise<void> = Promise.resolve()
  private callSession: avSession.AVSession | undefined
  private callController: avSession.AVSessionController | undefined
  private callSessionMuted: boolean | undefined
  private requestedMuted: boolean | undefined
  private callRetryTimer: number = -1
  private callRetries: number = 0

  constructor(context: common.UIAbilityContext, tag: string) {
    this.context = context
    this.tag = tag
  }

  update(muted: boolean, verify: boolean, live: () => boolean, canStart: () => boolean,
    report: (event: string, measurements?: string) => void): void {
    // 用户或系统切换静音后，不能让旧的激活重试向系统报告过期的开麦状态。
    if (this.requestedMuted !== muted) {
      this.version++
      this.requestedMuted = muted
      this.clearCallRetry()
    }
    const version = this.version
    const current = (): boolean => version === this.version && live()
    this.callSessionWork = this.callSessionWork.then(async (): Promise<void> => {
      if (!current()) return
      try {
        if (!this.callSession) {
          if (!canStart()) return
          const session = await avSession.createAVSession(this.context, this.tag, 'voice_call')
          this.callSession = session
          if (!current()) return
          await session.setAVCallState({ state: avSession.CallState.CALL_STATE_ACTIVE, muted })
          if (!current()) return
          await session.activate()
          this.callSessionMuted = muted
          if (current()) report('av_active')
        } else {
          const session = this.callSession
          let inactive = this.callSessionMuted === undefined
          if (verify) {
            if (!this.callController) this.callController = await session.getController()
            inactive = !(await this.callController.isActive())
            if (!current()) return
          }
          if (this.callSessionMuted !== muted || inactive) {
            await session.setAVCallState({ state: avSession.CallState.CALL_STATE_ACTIVE, muted })
            if (inactive) {
              if (!current()) return
              await session.activate()
              if (current()) report('av_reactivated')
            }
            this.callSessionMuted = muted
          }
        }
        this.clearCallRetry()
      } catch (error) {
        const code = (error as BusinessError)?.code ?? 0
        if (current()) report('av_failed', 'code=' + code)
        if (this.callSessionMuted === undefined || code === 6600102) await this.destroyCallSession()
        if (code === 6600103) this.callController = undefined
        if (this.callRetryTimer >= 0 || this.callRetries >= 2 || !current() || !canStart()) return
        this.callRetries++
        this.callRetryTimer = setTimeout(() => {
          this.callRetryTimer = -1
          if (current() && canStart()) this.update(muted, true, live, canStart, report)
        }, this.callRetries * 1000)
      }
    })
  }

  private clearCallRetry(): void {
    if (this.callRetryTimer >= 0) clearTimeout(this.callRetryTimer)
    this.callRetryTimer = -1
    this.callRetries = 0
  }

  close(): Promise<void> {
    this.version++
    this.requestedMuted = undefined
    this.clearCallRetry()
    this.callSessionWork = this.callSessionWork.then(() => this.destroyCallSession())
    return this.callSessionWork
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
}
