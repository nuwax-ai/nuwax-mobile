/**
 * 录音退后台后的系统通知：已录时长、暂停/继续、结束。
 *
 * 鸿蒙 AUDIO_RECORDING 长时任务会再挂一条系统通知，应用侧这条用来提供按钮。
 * WantAgent 必须缓存：每秒 publish 时若反复重建，按钮会点了没反应。
 * 时长按秒刷新；同 id 更新 + 复用 WantAgent，避免整卡闪烁。
 *
 * 每次 publish 必须带 isAlertOnce。SERVICE_INFORMATION 渠道默认 LEVEL_HIGH，
 * 不带时每次更新都按原级别提醒，退后台后每秒响一声。
 *
 * 按钮通过公共事件入队，录音引擎取走后走和面板相同的暂停、继续、结束。
 */
import notificationManager from '@ohos.notificationManager';
import { common, wantAgent, Want, WantAgent } from '@kit.AbilityKit';
import commonEventManager from '@ohos.commonEventManager';

const NOTE_ID: number = 24011;
const PAUSE_EVENT: string = 'com.nuwax.voicenote.pause';
const RESUME_EVENT: string = 'com.nuwax.voicenote.resume';
const FINISH_EVENT: string = 'com.nuwax.voicenote.finish';

let shownMode: string = '';
let shownElapsed: number = -1;
let subscribed: boolean = false;
let bindContext: common.UIAbilityContext | null = null;
let pauseAgent: WantAgent | null = null;
let resumeAgent: WantAgent | null = null;
let finishAgent: WantAgent | null = null;
let agentsReady: boolean = false;
let agentsBusy: boolean = false;
/** 首发成功后，后续只更新已有通知，避免重复创建带来闪烁。 */
let publishedOnce: boolean = false;
let publishBusy: boolean = false;
let pendingRecording: boolean = false;
let pendingElapsedMs: number = -1;
let hasPendingPublish: boolean = false;
const pending: string[] = [];

function formatElapsed(elapsedMs: number): string {
  const total = elapsedMs > 0 ? Math.floor(elapsedMs / 1000) : 0;
  const hour = Math.floor(total / 3600);
  const minute = Math.floor((total % 3600) / 60);
  const second = total % 60;
  const pad = (value: number): string => value < 10 ? `0${value}` : `${value}`;
  return `${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

function pushAction(action: string): void {
  // 同动作连点只保留一个，避免队列堆起来
  if (pending.length > 0 && pending[pending.length - 1] == action) {
    return;
  }
  pending.push(action);
  console.log('[voice-note] notify action queued ' + action);
}

function ensureSubscriber(): void {
  if (subscribed) {
    return;
  }
  subscribed = true;
  // 通知按钮的公共事件常由系统代发，不要用 publisherBundleName 过滤，否则点了收不到。
  const info: commonEventManager.CommonEventSubscribeInfo = {
    events: [PAUSE_EVENT, RESUME_EVENT, FINISH_EVENT],
  };
  commonEventManager.createSubscriber(info).then((subscriber: commonEventManager.CommonEventSubscriber) => {
    commonEventManager.subscribe(subscriber, (err, data) => {
      if (err != null || data == null) {
        return;
      }
      if (data.event == PAUSE_EVENT) {
        pushAction('pause');
      } else if (data.event == RESUME_EVENT) {
        pushAction('resume');
      } else if (data.event == FINISH_EVENT) {
        pushAction('finish');
      }
    });
  }).catch((e: Object) => {
    subscribed = false;
    console.warn('[voice-note] notify subscribe failed ' + e);
  });
}

async function agentFor(action: string, requestCode: number): Promise<WantAgent> {
  const want: Want = {
    action: action,
  };
  const ctx = bindContext;
  if (ctx != null && ctx.abilityInfo.bundleName.length > 0) {
    want.bundleName = ctx.abilityInfo.bundleName;
  }
  const info: wantAgent.WantAgentInfo = {
    wants: [want],
    actionType: wantAgent.OperationType.SEND_COMMON_EVENT,
    requestCode: requestCode,
    // 固定 requestCode 时用 UPDATE，避免每秒 publish 把按钮弄失效
    actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
  };
  return await wantAgent.getWantAgent(info);
}

async function ensureAgents(): Promise<boolean> {
  if (agentsReady && pauseAgent != null && resumeAgent != null && finishAgent != null) {
    return true;
  }
  if (agentsBusy) {
    return false;
  }
  agentsBusy = true;
  try {
    pauseAgent = await agentFor(PAUSE_EVENT, 1);
    resumeAgent = await agentFor(RESUME_EVENT, 2);
    finishAgent = await agentFor(FINISH_EVENT, 3);
    agentsReady = true;
    return true;
  } catch (e) {
    agentsReady = false;
    pauseAgent = null;
    resumeAgent = null;
    finishAgent = null;
    console.warn('[voice-note] notify agents failed ' + e);
    return false;
  } finally {
    agentsBusy = false;
  }
}

function actionButton(title: string, agent: WantAgent): notificationManager.NotificationActionButton {
  const button: notificationManager.NotificationActionButton = {
    title: title,
    wantAgent: agent,
  };
  return button;
}

async function publish(recording: boolean, elapsedMs: number): Promise<void> {
  const ready = await ensureAgents();
  if (!ready || pauseAgent == null || resumeAgent == null || finishAgent == null) {
    return;
  }
  // 复用同一组 WantAgent；仅改时长文案，暂停/结束按钮保持可点
  const primary = actionButton(recording ? '暂停' : '继续', recording ? pauseAgent : resumeAgent);
  const finish = actionButton('结束', finishAgent);
  const title = recording ? '正在录音' : '录音已暂停';
  const elapsed = formatElapsed(elapsedMs);
  const normal: notificationManager.NotificationBasicContent = {
    title: title,
    text: elapsed,
  };
  const content: notificationManager.NotificationContent = {
    notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
    normal: normal,
  };
  const buttons: Array<notificationManager.NotificationActionButton> = [primary, finish];
  const request: notificationManager.NotificationRequest = {
    id: NOTE_ID,
    content: content,
    actionButtons: buttons,
    // 常驻控制条，点按钮不要把通知清掉
    isOngoing: true,
    tapDismissed: false,
    showDeliveryTime: false,
    // 只提醒一次：后续同 id 更新降为 LEVEL_MIN，不再每秒响提示音。
    // SERVICE_INFORMATION 渠道默认 LEVEL_HIGH，缺了它每次 publish 都会响。
    isAlertOnce: true,
    notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
    // 首发后只更新：同 id 替换正文计时，减轻整卡闪烁
    updateOnly: publishedOnce,
  };
  await notificationManager.publish(request);
  publishedOnce = true;
}

function shouldPublish(recording: boolean, elapsedMs: number): boolean {
  const mode = recording ? 'recording' : 'paused';
  if (mode != shownMode) {
    return true;
  }
  if (shownElapsed < 0) {
    return true;
  }
  if (elapsedMs < shownElapsed) {
    return true;
  }
  // 与 Android 一致：整秒变化才更新。用秒数比较而不是 delta >= 1000，
  // 避免 1000ms 定时器抖动（如 995ms）把这一帧判掉，导致计时一会儿 1 秒、一会儿 2 秒跳。
  return Math.floor(elapsedMs / 1000) != Math.floor(shownElapsed / 1000);
}

function flushPublish(recording: boolean, elapsedMs: number): void {
  if (publishBusy) {
    pendingRecording = recording;
    pendingElapsedMs = elapsedMs;
    hasPendingPublish = true;
    return;
  }
  publishBusy = true;
  shownMode = recording ? 'recording' : 'paused';
  shownElapsed = elapsedMs;
  publish(recording, elapsedMs).catch((e: Object) => {
    console.warn('[voice-note] notify publish failed ' + e);
    // 首发失败允许下次再以非 updateOnly 重试
    if (!publishedOnce) {
      shownMode = '';
      shownElapsed = -1;
    }
  }).then(() => {
    publishBusy = false;
    if (!hasPendingPublish) {
      return;
    }
    const nextRecording = pendingRecording;
    const nextElapsed = pendingElapsedMs;
    hasPendingPublish = false;
    // 合并期间若秒数未变且模式未变，可跳过；否则发最新一帧
    if (shouldPublish(nextRecording, nextElapsed) ||
      (nextRecording ? 'recording' : 'paused') != shownMode ||
      Math.floor(nextElapsed / 1000) != Math.floor(shownElapsed / 1000)) {
      flushPublish(nextRecording, nextElapsed);
    }
  });
}

export class VoiceNoteNotify {
  /** 绑定 Ability 上下文，公共事件 Want 带上 bundleName。 */
  static bind(context: common.UIAbilityContext): void {
    bindContext = context;
  }

  static update(recording: boolean, elapsedMs: number): void {
    ensureSubscriber();
    if (!shouldPublish(recording, elapsedMs)) {
      return;
    }
    flushPublish(recording, elapsedMs);
  }

  static hide(): void {
    shownMode = '';
    shownElapsed = -1;
    publishedOnce = false;
    hasPendingPublish = false;
    pendingElapsedMs = -1;
    notificationManager.cancel(NOTE_ID).catch((e: Object) => {
      console.warn('[voice-note] notify cancel failed ' + e);
    });
  }

  static poll(): string {
    if (pending.length == 0) {
      return '';
    }
    const action = pending[0];
    pending.splice(0, 1);
    return action;
  }
}
