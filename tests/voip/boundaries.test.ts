import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(uts|uvue)$/.test(path)) files.push(path);
  }
  return files;
}

describe('VoIP feature integration boundary', () => {
  it('keeps host imports on the public lifecycle, audio and UI entries', () => {
    const allowed = new Set([
      '@/features/voip/integration',
      '@/features/voip/audioFocus',
      '@/features/voip/components/chat-actions.uvue',
      '@/features/voip/components/incoming-call-setup-hint.uvue',
      '@/features/voip/components/return-to-call.uvue',
    ]);
    const hosts = ['App.uvue', ...['pages', 'components', 'utils', 'hooks'].flatMap(sourceFiles)];
    for (const path of hosts) {
      const source = read(path);
      for (const match of source.matchAll(/from\s+["'](@\/features\/voip\/[^"']+)["']/g)) {
        expect(allowed.has(match[1]), `${path} imports private feature code ${match[1]}`).toBe(true);
      }
      expect(source, path).not.toMatch(/@\/utils\/voip\//);
    }
  });

  it('keeps registered routes as screen mounts and the main launch free of test routing', () => {
    for (const [route, screen] of [['voip-call', 'call'], ['voip-dev', 'development'], ['voip-history', 'history']]) {
      const page = read(`subpackages/pages/${route}/${route}.uvue`);
      expect(page).toContain(`@/features/voip/screens/${screen}.uvue`);
      expect(page).not.toMatch(/uni\.|onMounted|setInterval|callManager|servers\/voip/);
    }
    expect(read('pages/launch/launch.uvue')).not.toMatch(/voip/i);
  });

  it('closes the app call screen promptly after the call reaches its terminal state', () => {
    const screen = read('features/voip/screens/call.uvue');
    const delay = screen.match(/const END_SCREEN_DELAY_MS = (\d+);/);
    expect(delay).not.toBeNull();
    expect(Number(delay![1])).toBeLessThanOrEqual(500);
    expect(screen).toContain('getVoipPhase() == "ended"');
    expect(screen).toContain('getVoipSnapshot()?.callId == callId) leave();');
  });

  it('keeps development-service declarations in the dedicated build support', () => {
    expect(read('scripts/packaging/android/configure_app.py')).not.toMatch(/voip/i);
    expect(read('uni_modules/nuwax-voip/utssdk/app-android/AndroidManifest.xml')).not.toMatch(/VoipDevControlService|FOREGROUND_SERVICE_SPECIAL_USE/);
    expect(read('scripts/voip-native/device/configure-android.py')).toContain('VoipDevControlService');
  });

  it('uses the shared Android background UI for meeting invitations and leaves foreground presentation to the app', () => {
    const bridge = read('uni_modules/nuwax-voip/utssdk/app-android/src/com/nuwax/voip/VoipBridge.kt');
    const meetingReceiver = bridge.slice(
      bridge.indexOf('private fun receiveMeetingInvitation('),
      bridge.indexOf('private fun emitMeeting('),
    );
    expect(bridge).toContain('type == "voip" || (type == "meeting_invite" && hidden)');
    expect(meetingReceiver).toContain('if (!hidden) return');
    expect(meetingReceiver).toMatch(/requestBackgroundCallUi\(inviteId\)\s+publishCall\(\)/);
    expect(meetingReceiver).not.toContain('requestIncomingCallUi(');
  });

  it('keeps Android meeting signals visible over an active native call', () => {
    const bridge = read('uni_modules/nuwax-voip/utssdk/app-android/src/com/nuwax/voip/VoipBridge.kt');
    const signalReceiver = bridge.slice(
      bridge.indexOf('private fun receiveSignal('),
      bridge.indexOf('private fun project('),
    );
    const nativeView = read('uni_modules/nuwax-voip/utssdk/app-android/src/com/nuwax/voip/VoipNativeCallView.kt');
    const manager = read('features/voip/callManager.uts');
    expect(signalReceiver).toContain('type == "meeting:invite"');
    expect(signalReceiver).toContain('showMediaHint(');
    expect(signalReceiver).toContain('emitMeetingInviteSignal(event)');
    expect(bridge).toContain('snapshot.put("mediaHintTitle"');
    expect(nativeView).toContain('meetingHint.visibility = if (hintShown)');
    expect(manager).toMatch(/#ifdef APP-ANDROID \|\| APP-IOS[\s\S]*?eventBus\.emit\("" \+ EVENT_TYPE\.ImCustomEvent, signal\)/);
    // 通话中原生轻提示必须给出「忽略 / 加入」两个入口：视频通话不再为了避让
    // 右上角本地画面把卡片挤偏（卡片固定在底部操作区上方）。
    expect(bridge).toContain('internal fun rejectMediaHint(');
    expect(bridge).toContain('put("mediaHintInviteId"');
    expect(nativeView).toContain('invite("reject")');
    expect(nativeView).toContain('invite("accept")');
    expect(nativeView).toContain('hintButton(HINT_JOIN_BUSY, HINT_JOIN_BUSY_TEXT)');
    expect(nativeView).toContain('updateLocalVideoTop(');
    expect(nativeView).not.toContain('if (hasVideo) 126 else 16');
    expect(manager).toContain('hideHandledMeetingInviteBanner(msgId, inviteId);');
  });

  it('sends the agent invitation from every native host only after the local RTC join', () => {
    const android = read('uni_modules/nuwax-voip/utssdk/app-android/src/com/nuwax/voip/VoipBridge.kt');
    const ios = read('uni_modules/nuwax-voip/utssdk/app-ios/NuwaxVoipBridge.swift');
    const harmony = read('uni_modules/nuwax-voip/utssdk/app-harmony/VoipBridge.ets');
    // UTS 不再提前发邀请：智能体可能先进空房再退出，而服务端 clientMsgId 幂等会挡住二次唤醒。
    expect(android).not.toContain('if (call.optString("msgId").isNotEmpty()) return@withContext');
    expect(ios).not.toContain('if !wireString(call["msgId"]).isEmpty { return }');
    expect(harmony).not.toContain('if (call.msgId) return');
    expect(android).toContain('.put("clientMsgId", call.getString("callId"))');
    expect(ios).toContain('"clientMsgId": wireString(call["callId"])');
    expect(harmony).toContain('clientMsgId: call.callId');
  });

  it('keeps iOS calls in the app and leaves ordinary notifications enabled', () => {
    const base = 'uni_modules/nuwax-voip/utssdk/app-ios';
    const bridge = read(base + '/NuwaxVoipBridge.swift');
    expect(bridge).not.toMatch(/import (CallKit|PushKit|LiveCommunicationKit)|reportNewIncomingCall|PKPushRegistry/);
    expect(bridge).toContain('"foregroundIncomingPage": incoming');
    expect(bridge).toContain('emit("meetingInviteSignal", ["event": event])');
    expect(bridge).toContain('AVAudioSession.sharedInstance().setActive(true)');
    expect(read(base + '/config.json')).not.toMatch(/(CallKit|PushKit|LiveCommunicationKit)\.framework/);
    expect(read(base + '/Info.plist')).toContain('<string>remote-notification</string>');
    expect(read(base + '/Info.plist')).not.toContain('<string>voip</string>');
  });
});
