import { setImmediate as flush } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";

function voiceFixture(platform: string) {
  const ref = <T>(value: T) => ({ value });
  let current = true;
  let disposed = false;
  const session = {
    convId: ref("42"), isImSessionCurrent: () => current, isChatCurrent: () => current && !disposed,
    myUserId: ref("7"), myDisplayName: ref("Sender"), myAvatar: ref("/avatar.png"),
  };
  const uni = { showToast: vi.fn(), hideKeyboard: vi.fn() };
  const upload = Promise.withResolvers<any>();
  const send = Promise.withResolvers<any>();
  const uploadSingleFile = vi.fn(() => upload.promise);
  const apiImSendMediaMsg = vi.fn(() => send.promise);
  const messages = ref<ImMsgRow[]>([]);
  const reopened = ref<ImMsgRow[]>([]);
  const journal = new Map<string, unknown>();
  let listener: any = null;
  const eventBus = { emit: vi.fn((event: string, payload: any) => {
    if (event === "settled") listener?.applyMediaSettlement(payload, []);
  }) };
  const record = loadUtsClass("pages/message/components/chat-view-model/message-record.uts",
    "({ buildConfirmedRow, readString, readBool, readNumber, compareChatRows, chatInsertIndex, removeConfirmedPlaceholder, carrySentVideoPreview })",
    { ImMsgRow }, platform);
  const ChatOutbox = loadUtsClass("pages/message/components/chat-view-model/outbox.uts", "ChatOutbox", {
    ...record, ImMsgRow, eventBus, EVENT_TYPE: { ImMessageSent: "sent", ImMediaSendSettled: "settled" },
    getFailedSends: () => [...journal.values()],
    upsertFailedSend: (_conv: string, id: string, row: unknown) => journal.set(id, row),
    removeFailedSend: (_conv: string, id: string) => journal.delete(id),
    readStagedMedia: () => [], serializeStagedMedia: () => [], applyChatRichText: vi.fn(),
  }, platform);
  const Delivery = loadUtsClass("pages/message/components/chat-view-runtime/chat-delivery.uts", "ChatDelivery", {
    ...record, ChatOutbox, uni, uploadSingleFile, apiImSendMediaMsg, t: String, chatMuteRejectText: String,
    SUCCESS_CODE: "0000", apiResCode: (r: any) => r.code, apiResData: (r: any) => r.data, apiResMessage: () => "",
  }, platform);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {}, platform);
  const timeline = Object.assign(Object.create(Timeline.prototype), {
    view: { session }, messages, maxSeq: () => 0, scrollToBottom: vi.fn(),
  });
  const view = {
    session, timeline, media: { chatMediaOrigins: new Map() }, gestures: { pageTapSwallowed: () => false },
    composer: { applyQuoteToRow: (row: ImMsgRow) => { row.replyId = "21"; }, quoteTarget: ref(null), resetQuoteMentionSnapshot: vi.fn() },
    realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn() },
  };
  const delivery = new Delivery(view);
  let convert: (wav: unknown) => void;
  const Voice = loadUtsClass("pages/message/components/chat-view-runtime/chat-voice-input.uts", "ChatVoiceInput", {
    uni, ref, computed: vi.fn(), ImMsgRow, generateUUID: () => "voice-1", t: String,
    pcmToWavFile: (_path: string, done: typeof convert) => { convert = done; },
  }, platform);
  const voice = new Voice({ ...view, delivery });
  voice.handleVoiceLiveResult("", "sample.pcm", 4000, 128000);
  voice.handleVoiceMaskAction("sendAudio");
  return {
    messages, reopened, journal, eventBus, uni, timeline, delivery, uploadSingleFile, apiImSendMediaMsg, upload, send,
    converted: () => convert({ ok: true, wavPath: "sample.wav", durationSec: 4 }),
    async uploaded() {
      upload.resolve({ success: true, file: { url: "/remote.wav", name: "voice.wav", size: 128044, type: "audio/wav" } });
      await flush();
    },
    async confirmed() {
      send.resolve({ code: "0000", data: { msgId: "server-voice", seq: 22 } });
      await flush();
    },
    leave() { disposed = true; messages.value = []; timeline.scrollToBottom.mockClear(); uni.hideKeyboard.mockClear(); },
    reopen() {
      const next = new Delivery({ ...view, session: { ...session, isChatCurrent: () => current },
        timeline: { ...timeline, messages: reopened } });
      listener = next.chatOutbox;
      listener.restoreFailedRows([]);
      return next;
    },
    switchAccount() { current = false; journal.clear(); },
  };
}

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 仅发语音", platform => {
  it("转码中退页，仍发送一次并保留原时长、引用和消息 ID", async () => {
    const h = voiceFixture(platform);
    h.leave();
    h.reopen();
    h.converted();
    await h.uploaded();
    expect(h.apiImSendMediaMsg).toHaveBeenCalledExactlyOnceWith(
      "42", "audio", "/remote.wav", "voice.wav", 128044, "audio/wav", "voice-1", "21", 4, "",
    );
    await h.confirmed();
    expect(h.journal.size).toBe(0);
    expect(h.reopened.value).toMatchObject([{
      status: 1, senderId: "7", senderName: "Sender", senderAvatar: "/avatar.png", replyId: "21",
    }]);
    expect(h.uni.hideKeyboard).not.toHaveBeenCalled();
    expect(h.timeline.scrollToBottom).not.toHaveBeenCalled();
  });

  it("上传中退页重进，保持发送中，回执只替换一次占位行", async () => {
    const h = voiceFixture(platform);
    h.converted();
    h.leave();
    const next = h.reopen();
    expect(h.reopened.value[0]).toMatchObject({ status: 0, audioUrl: "sample.wav" });
    next.retrySendRow(h.reopened.value[0]);
    await h.uploaded();
    await h.confirmed();
    expect(h.uploadSingleFile).toHaveBeenCalledTimes(1);
    expect(h.apiImSendMediaMsg).toHaveBeenCalledTimes(1);
    expect(h.reopened.value).toMatchObject([{ status: 1, msgId: "server-voice", audioUrl: "/remote.wav", audioDuration: 4 }]);
    expect(h.journal.size).toBe(0);
    expect(h.timeline.scrollToBottom).not.toHaveBeenCalled();
  });

  it("回执等待中退页，失败通知新页面，重试仍用原 ID", async () => {
    const h = voiceFixture(platform);
    h.converted();
    await h.uploaded();
    h.leave();
    const next = h.reopen();
    h.send.reject(new Error("offline"));
    await flush();
    expect(h.reopened.value[0]).toMatchObject({ status: 2, clientMsgId: "voice-1", audioUrl: "sample.wav" });
    expect(h.uni.showToast).not.toHaveBeenCalled();
    next.localFileReadable = () => true;
    h.apiImSendMediaMsg.mockResolvedValueOnce({ code: "0000", data: { msgId: "retried", seq: 22 } });
    next.retrySendRow(h.reopened.value[0]);
    await flush();
    expect(h.reopened.value).toMatchObject([{ status: 1, msgId: "retried", clientMsgId: "voice-1" }]);
    expect(h.journal.size).toBe(0);
  });

  it("重进早于转码完成，随后上传失败也能在当前会话重试", async () => {
    const h = voiceFixture(platform);
    h.leave();
    h.reopen();
    h.converted();
    h.upload.resolve({ success: false });
    await flush();
    expect(h.apiImSendMediaMsg).not.toHaveBeenCalled();
    expect(h.reopened.value).toMatchObject([{ status: 2, audioUrl: "sample.wav", clientMsgId: "voice-1" }]);
    expect(h.uni.showToast).not.toHaveBeenCalled();
  });

  it("正常留页时防重复发送，成功后移除发件箱记录", async () => {
    const h = voiceFixture(platform);
    h.converted();
    void h.delivery.sendAudioWithRow(h.messages.value[0]);
    await h.uploaded();
    await h.confirmed();
    expect(h.uploadSingleFile).toHaveBeenCalledTimes(1);
    expect(h.apiImSendMediaMsg).toHaveBeenCalledTimes(1);
    expect(h.messages.value).toMatchObject([{ status: 1, audioUrl: "/remote.wav" }]);
    expect(h.journal.size).toBe(0);
  });

  it("上传中换号不续发，已发请求的旧回执也不能更新新账号", async () => {
    for (const stage of ["convert", "upload", "send"]) {
      const h = voiceFixture(platform);
      if (stage !== "convert") h.converted();
      if (stage === "send") await h.uploaded();
      h.leave();
      h.switchAccount();
      if (stage === "convert") h.converted();
      if (stage !== "send") await h.uploaded();
      else await h.confirmed();
      expect(h.apiImSendMediaMsg).toHaveBeenCalledTimes(stage === "send" ? 1 : 0);
      expect(h.journal.size).toBe(0);
      expect(h.eventBus.emit).not.toHaveBeenCalled();
    }
  });
});
