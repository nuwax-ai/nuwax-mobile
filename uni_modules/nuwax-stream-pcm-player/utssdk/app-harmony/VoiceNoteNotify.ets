/**
 * 录音退后台后的系统通知：已录时长、暂停/继续、结束。
 * 按钮通过公共事件入队，录音引擎取走后走和面板相同的暂停、继续、结束。
 */
import notificationManager from '@ohos.notificationManager';
import wantAgent, { WantAgent } from '@ohos.app.ability.wantAgent';
import commonEventManager from '@ohos.commonEventManager';

const NOTE_ID: number = 24011;
const PAUSE_EVENT: string = 'com.nuwax.voicenote.pause';
const RESUME_EVENT: string = 'com.nuwax.voicenote.resume';
const FINISH_EVENT: string = 'com.nuwax.voicenote.finish';

let shownMode: string = '';
let shownElapsed: number = -1;
let subscribed: boolean = false;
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
  pending.push(action);
}

function ensureSubscriber(): void {
  if (subscribed) {
    return;
  }
  subscribed = true;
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

function agentFor(action: string, requestCode: number): Promise<WantAgent> {
  const info: wantAgent.WantAgentInfo = {
    wants: [{ action: action }],
    actionType: wantAgent.OperationType.SEND_COMMON_EVENT,
    requestCode: requestCode,
    actionFlags: [wantAgent.WantAgentFlags.CONSTANT_FLAG],
  };
  return wantAgent.getWantAgent(info);
}

function actionButton(title: string, agent: WantAgent): notificationManager.NotificationActionButton {
  const button: notificationManager.NotificationActionButton = {
    title: title,
    wantAgent: agent,
  };
  return button;
}

async function publish(recording: boolean, elapsedMs: number): Promise<void> {
  const pauseAgent = await agentFor(PAUSE_EVENT, 1);
  const resumeAgent = await agentFor(RESUME_EVENT, 2);
  const finishAgent = await agentFor(FINISH_EVENT, 3);
  const primary = actionButton(recording ? '暂停' : '继续', recording ? pauseAgent : resumeAgent);
  const finish = actionButton('结束', finishAgent);
  const normal: notificationManager.NotificationBasicContent = {
    title: recording ? '正在录音' : '录音已暂停',
    text: formatElapsed(elapsedMs),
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
  };
  await notificationManager.publish(request);
}

export class VoiceNoteNotify {
  static update(recording: boolean, elapsedMs: number): void {
    ensureSubscriber();
    const mode = recording ? 'recording' : 'paused';
    const second = Math.floor(elapsedMs / 1000);
    const shownSecond = shownElapsed >= 0 ? Math.floor(shownElapsed / 1000) : -1;
    if (mode == shownMode && second == shownSecond) {
      return;
    }
    shownMode = mode;
    shownElapsed = elapsedMs;
    publish(recording, elapsedMs).catch((e: Object) => {
      console.warn('[voice-note] notify publish failed ' + e);
    });
  }

  static hide(): void {
    shownMode = '';
    shownElapsed = -1;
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
