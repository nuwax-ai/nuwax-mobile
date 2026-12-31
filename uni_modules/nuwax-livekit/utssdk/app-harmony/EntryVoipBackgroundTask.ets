import { common, wantAgent, Want } from '@kit.AbilityKit'
import { util } from '@kit.ArkTS'
import { backgroundTaskManager } from '@kit.BackgroundTasksKit'

/** EntryAbility has a single VOIP task on API 20. Meeting and native voice share its ownership. */
export class EntryVoipBackgroundTask {
  private static owners: Set<string> = new Set<string>()
  private static context: common.UIAbilityContext | undefined
  private static launchId: string = ''
  private static queue: Promise<void> = Promise.resolve()
  private static taskId: number = -1
  private static suspended: boolean = false
  static meetingObserver: ((event: string, reason: number) => void) | undefined
  static voiceObserver: ((event: string, reason: number) => void) | undefined

  static active(owner: string): boolean {
    return EntryVoipBackgroundTask.owners.has(owner) && !EntryVoipBackgroundTask.suspended
  }

  // 同一进程还可能有录音、播报和独立通话任务，只认本次 Entry VOIP 的系统 ID。
  private static cancelled(info: backgroundTaskManager.ContinuousTaskCancelInfo): void {
    if (info.id !== EntryVoipBackgroundTask.taskId) return
    EntryVoipBackgroundTask.owners.clear()
    EntryVoipBackgroundTask.clearTask()
    EntryVoipBackgroundTask.meetingObserver?.('task_cancel', info.reason)
    EntryVoipBackgroundTask.voiceObserver?.('task_cancel', info.reason)
  }

  private static paused(info: backgroundTaskManager.ContinuousTaskSuspendInfo): void {
    if (info.continuousTaskId !== EntryVoipBackgroundTask.taskId) return
    EntryVoipBackgroundTask.suspended = true
    EntryVoipBackgroundTask.meetingObserver?.('task_suspend', info.suspendReason)
    EntryVoipBackgroundTask.voiceObserver?.('task_suspend', info.suspendReason)
  }

  private static resumed(info: backgroundTaskManager.ContinuousTaskActiveInfo): void {
    if (info.id !== EntryVoipBackgroundTask.taskId) return
    EntryVoipBackgroundTask.suspended = false
    EntryVoipBackgroundTask.meetingObserver?.('task_active', 0)
    EntryVoipBackgroundTask.voiceObserver?.('task_active', 0)
  }

  private static clearTask(): void {
    EntryVoipBackgroundTask.context = undefined
    EntryVoipBackgroundTask.launchId = ''
    EntryVoipBackgroundTask.suspended = false
    if (EntryVoipBackgroundTask.taskId < 0) return
    EntryVoipBackgroundTask.taskId = -1
    try { backgroundTaskManager.off('continuousTaskCancel', EntryVoipBackgroundTask.cancelled) } catch (_) {}
    try { backgroundTaskManager.off('continuousTaskSuspend', EntryVoipBackgroundTask.paused) } catch (_) {}
    try { backgroundTaskManager.off('continuousTaskActive', EntryVoipBackgroundTask.resumed) } catch (_) {}
  }

  static acquire(owner: string, context: common.UIAbilityContext, needed: () => boolean): Promise<boolean> {
    const operation = EntryVoipBackgroundTask.queue.then(async (): Promise<boolean> => {
      if (!needed()) return false
      if (EntryVoipBackgroundTask.owners.has(owner)) return true
      if (!EntryVoipBackgroundTask.context) {
        const launchId = util.generateRandomUUID(true)
        const target = await wantAgent.getWantAgent({
          wants: [{ bundleName: context.abilityInfo.bundleName, moduleName: context.abilityInfo.moduleName,
            abilityName: 'EntryAbility', parameters: { nuwaxMeetingTask: launchId } }],
          actionType: wantAgent.OperationType.START_ABILITY, requestCode: parseInt(launchId.substring(0, 7), 16),
          actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
        })
        if (!needed()) return false
        const task = await backgroundTaskManager.startBackgroundRunning(context, ['voip'], target)
        EntryVoipBackgroundTask.context = context
        EntryVoipBackgroundTask.launchId = launchId
        EntryVoipBackgroundTask.taskId = task?.continuousTaskId ?? -1
        if (EntryVoipBackgroundTask.taskId >= 0) {
          // 取消事件从 API 15 可用，暂停/恢复从 API 20 可用。旧系统仍保留原任务。
          try { backgroundTaskManager.on('continuousTaskCancel', EntryVoipBackgroundTask.cancelled) } catch (_) {}
          try {
            backgroundTaskManager.on('continuousTaskActive', EntryVoipBackgroundTask.resumed)
            backgroundTaskManager.on('continuousTaskSuspend', EntryVoipBackgroundTask.paused)
          } catch (_) {}
        }
      }
      EntryVoipBackgroundTask.owners.add(owner)
      return true
    })
    EntryVoipBackgroundTask.queue = operation.then(() => {}, () => {})
    return operation
  }

  static acceptsNotification(want: Want): boolean {
    const launchId = EntryVoipBackgroundTask.launchId
    return launchId.length > 0 && want.parameters?.['nuwaxMeetingTask'] === launchId
  }

  static release(owner: string): Promise<void> {
    const operation = EntryVoipBackgroundTask.queue.then(async (): Promise<void> => {
      if (!EntryVoipBackgroundTask.owners.delete(owner) || EntryVoipBackgroundTask.owners.size > 0) return
      const context = EntryVoipBackgroundTask.context
      EntryVoipBackgroundTask.clearTask()
      if (context) await backgroundTaskManager.stopBackgroundRunning(context)
    })
    EntryVoipBackgroundTask.queue = operation.catch(() => {})
    return operation
  }
}
