import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow as Row } from "../../pages/message/components/chat-view-model/message-types.uts";
import { failedPayloadToRow, failedRowToPayload } from "../../pages/message/components/chat-view-model/outbox.uts";
import type { UploadResult } from "../../utils/fileUploader.uts";
import { ChatStagedMedia, readStagedMedia, serializeStagedMedia, stagedMediaMime, stagedMediaName } from "../../utils/im/chatStagedMedia.uts";
import { classifyKind, extOf, urlExtOf } from "../../utils/imChatAttachments.uts";
import { readNumber, readString } from "../../pages/message/components/chat-view-model/message-record.uts";
import { evaluateUts, loadUtsClass } from "./runtimeHarness";

function media(path: string, kind = "image") {
  const item = new ChatStagedMedia();
  item.localPath = path;
  item.kind = kind;
  return item;
}

function chatHarness() {
  let id = 0;
  const ref = <T>(value: T) => ({ value });
  const uni = { showToast: vi.fn(), navigateTo: vi.fn(), previewImage: vi.fn() };
  const messages = ref<Row[]>([]);
  const media = {
    stopChatAudio: vi.fn(), pauseChatVideos: vi.fn(), chatMediaOrigins: new Map(),
    resolveRowMedia() {}, resolveSentAttRemote: vi.fn(), preloadChatVideos() {},
    localSendPreviewOf: (path: string) => path,
  };
  const view = {
    composer: {
      inputText: ref(""), quoteTarget: ref(null), resetQuoteMentionSnapshot() {},
      applyActiveMarks: (text: string) => text, scanMentions: () => ({ ids: [], all: false }), applyQuoteToRow() {},
    },
    gestures: { pageTapSwallowed: () => false },
    session: { convId: ref("42"), convDisbanded: ref(false), isChatCurrent: () => true },
    timeline: { messages, maxSeq: () => 20, scrollToBottom() {} },
    presentation: { applyRichToRow() {} },
    realtime: { reportReadIfNeeded() {}, refreshReadStatus() {} },
    media, attachments: null as any,
  };
  const api = {
    apiImSendTextMsg: vi.fn(async (..._args: unknown[]) => ({ code: "0" })),
    uploadSingleFile: vi.fn(async (path: string, _id: string, _progress: unknown, name: string): Promise<UploadResult> => ({
      success: true, file: { url: `/api/f/${encodeURIComponent(path)}`, name, type: "application/octet-stream", size: 123 },
    })),
    apiImSendRichTextMsg: vi.fn(async (..._args: string[]) => ({ code: "0" })),
    apiImSendMediaMsg: vi.fn(async (..._args: unknown[]) => ({ code: "0" })),
  };
  const shared = { ref, uni, StagedImage: ChatStagedMedia, generateUUID: () => String(++id), t: (key: string) => key };
  const Attachments = loadUtsClass(
    "pages/message/components/chat-view-runtime/chat-attachments.uts", "ChatAttachments",
    { ...shared, tCount: shared.t, computed: (read: () => unknown) => ({ get value() { return read(); } }) },
    "APP-ANDROID",
  );
  const Delivery = loadUtsClass(
    "pages/message/components/chat-view-runtime/chat-delivery.uts", "ChatDelivery",
    {
      ...shared, ...api, ImMsgRow: Row, ImMsgAtt, classifyKind, extOf, urlExtOf, stagedMediaName, stagedMediaMime,
      SUCCESS_CODE: "0", apiResCode: (res: { code: string }) => res.code,
      apiResData: () => null, apiResMessage: () => "",
      buildConfirmedRow: (_data: unknown, row: Row) => ({ ...row, outgoingMedia: [], status: 1 }),
      ChatOutbox: class {
        journalOutgoingRow() {}
        markRowFailed() { messages.value[0].status = 2; }
        replaceByClientMsgId(row: Row) { messages.value = [row]; }
        findRowByClientMsgId() { return messages.value[0]; }
      },
    }, "APP-ANDROID",
  );
  const attachments = new Attachments(view);
  view.attachments = attachments;
  const delivery = new Delivery(view);
  delivery.queueMediaRow = vi.fn();
  delivery.localFileReadable = vi.fn(() => true);
  return { attachments, delivery, messages, uni, media, ...api };
}

describe("聊天发送与重试", () => {
  it("文本断网失败后重试用同一个客户端消息 ID，只保留一条确认消息", async () => {
    const h = chatHarness();
    const row = Object.assign(new Row(), { local: true, clientMsgId: "c", msgType: "text", bodyText: "test" });
    h.messages.value = [row];
    h.apiImSendTextMsg.mockRejectedValueOnce(new Error("offline"));
    await h.delivery.sendWithRow(row);
    expect(row.status).toBe(2);

    const send = vi.spyOn(h.delivery, "sendWithRow");
    h.delivery.handleSendFailTap(row);
    await send.mock.results[0].value;
    expect(h.apiImSendTextMsg.mock.calls.map(call => call.slice(0, 3))).toEqual([
      ["42", "test", "c"], ["42", "test", "c"],
    ]);
    expect(h.messages.value).toEqual([expect.objectContaining({ clientMsgId: "c", status: 1 })]);
  });
  it.each(["content://media/external/video/123", "/tmp/IMG_123.MOV", "/cache/视频.mp4"])("stages instead of sending: %s", (path) => {
    const h = chatHarness();
    h.attachments.stagePickedAlbumFiles([path], [true], 9);
    expect(h.attachments.stagedImages.value[0]).toMatchObject({ kind: "video", localPath: path });
    expect(h.delivery.queueMediaRow).not.toHaveBeenCalled();
    expect(h.uploadSingleFile).not.toHaveBeenCalled();
  });
  it("shares the nine item limit across image and video, preserving posters", () => {
    const h = chatHarness();
    h.attachments.stagedImages.value = Array.from({ length: 8 }, () => media("old.jpg"));
    h.attachments.stagePickedAlbumFiles(["a.mp4", "b.jpg"], [true, false], 1, ["cover.jpg", ""]);
    expect(h.attachments.stagedImages.value).toHaveLength(9);
    expect(h.attachments.stagedImages.value[8].poster).toBe("cover.jpg");
    expect(h.uni.showToast).toHaveBeenCalledOnce();
  });
  it("keeps videos out of the image viewer and preserves video URI through routing", () => {
    const h = chatHarness();
    const path = "content://media/视频?id=1&name=100%25";
    h.attachments.stagedImages.value = [media("a.jpg"), media(path, "video"), media("b.jpg")];
    h.attachments.handleStagedImageTap("b.jpg");
    expect(h.uni.previewImage).toHaveBeenCalledWith({ urls: ["a.jpg", "b.jpg"], current: "b.jpg" });
    h.attachments.handleStagedImageTap(path);
    const url = h.uni.navigateTo.mock.calls[0][0].url;
    expect(decodeURIComponent(url.split("?src=")[1])).toBe(path);
    expect(h.media.stopChatAudio).toHaveBeenCalledOnce();
    expect(h.media.pauseChatVideos).toHaveBeenCalledOnce();
    expect(h.uploadSingleFile).not.toHaveBeenCalled();
  });
  it("sends a lone video through the existing media queue only after send", () => {
    const h = chatHarness();
    h.attachments.stagedImages.value = [media("content://video/123", "video")];
    expect(h.delivery.dispatchStagedSend("")).toBe(true);
    expect(h.delivery.queueMediaRow).toHaveBeenCalledWith("content://video/123", "123.mp4", false, true);
    expect(h.attachments.stagedImages.value).toEqual([]);
  });
  it("uploads mixed media in order and sends one message with text and correct kinds", async () => {
    const h = chatHarness();
    h.attachments.stagedImages.value = [media("v.mov", "video"), media("a.png"), media("b.jpg")];
    expect(h.delivery.dispatchStagedSend("一起发送")).toBe(true);
    expect(h.messages.value[0].videoPlayUrl).toBe("v.mov");
    expect(h.messages.value[0].imageAtts).toHaveLength(2);
    await h.delivery.mediaSendChain;
    const call = h.apiImSendRichTextMsg.mock.calls[0];
    expect(call[1]).toBe("一起发送");
    expect(JSON.parse(call[2]).map((a: any) => [a.kind, a.mime])).toEqual([
      ["video", "video/quicktime"], ["image", "image/png"], ["image", "image/jpeg"],
    ]);
    expect(h.apiImSendRichTextMsg).toHaveBeenCalledOnce();
    // 视频排在前面时，远端图片回填仍使用图片数组的下标。
    expect(h.media.resolveSentAttRemote.mock.calls.map((call: any[]) => call[1])).toEqual([0, 1]);
    expect(h.messages.value[0].videoUrl).toContain("/api/f/");
    expect(h.messages.value[0].imageAtts).toHaveLength(2);
    expect(h.attachments.stagedImages.value).toEqual([]);
  });
  it("preserves single video kind when the upload service cannot identify its MIME", async () => {
    const h = chatHarness();
    const row = Object.assign(new Row(), { clientMsgId: "c", msgType: "file", videoUrl: "/tmp/123", videoFileName: "clip.mov" });
    h.messages.value = [row];
    await h.delivery.sendMediaWithRow(row, "/tmp/123", "clip.mov");
    const call = h.apiImSendMediaMsg.mock.calls[0];
    expect(call[1]).toBe("video");
    expect(call[5]).toBe("video/quicktime");
    expect(h.messages.value[0].msgType).toBe("video");
  });
  it("retries a failed video with text as rich media, preserving local metadata", async () => {
    const h = chatHarness();
    h.uploadSingleFile.mockResolvedValueOnce({ success: false, error: "offline" });
    h.attachments.stagedImages.value = [media("/cache/no-extension", "video")];
    h.delivery.dispatchStagedSend("video caption");
    await h.delivery.mediaSendChain;
    let failed = h.messages.value[0];
    expect(failed.status).toBe(2);
    // 模拟持久化再恢复发件箱。
    failed = failedPayloadToRow(JSON.parse(JSON.stringify(failedRowToPayload(failed))), [])!;
    h.messages.value = [failed];
    const sendText = vi.spyOn(h.delivery, "sendWithRow");
    h.delivery.retrySendRow(failed);
    await h.delivery.mediaSendChain;
    expect(JSON.parse(h.apiImSendRichTextMsg.mock.calls[0][2])[0].kind).toBe("video");
    expect(sendText).not.toHaveBeenCalled();
    expect(h.messages.value[0].status).toBe(1);
  });
  it("keeps an expired video in failed state and asks for reselection without uploading", () => {
    const h = chatHarness();
    const failed = Object.assign(new Row(), { status: 2, local: true, msgType: "rich_text", outgoingMedia: [media("/expired", "video")] });
    h.delivery.localFileReadable.mockReturnValue(false);
    h.delivery.retrySendRow(failed);
    expect(failed.status).toBe(2);
    expect(h.uni.showToast).toHaveBeenCalledWith({ title: "Mobile.Message.sendFileExpired", icon: "none" });
    expect(h.uploadSingleFile).not.toHaveBeenCalled();
  });
});

describe("聊天草稿", () => {
  function drafts(storage: Map<string, unknown>) {
    return loadUtsClass("utils/im/chatDrafts.uts", "({getChatDraft,getChatDraftMedia,getChatDraftImages,setChatDraft,chatDraftHasContent})", {
      ACCESS_TOKEN: "token", ACCESS_TOKEN_ORIGIN: "origin", ChatStagedMedia, readStagedMedia, serializeStagedMedia,
      readStorageString: (key: string) => `${storage.get(key) ?? ""}`, UTSJSONObject: class {},
      uni: { getStorageSync: (key: string) => storage.get(key) ?? "", setStorageSync: (key: string, value: unknown) => storage.set(key, value) },
    });
  }
  it("重新打开恢复文字和媒体草稿，兼容旧图片草稿并支持清空", () => {
    const storage = new Map<string, unknown>([["IM_CHAT_DRAFTS", JSON.stringify({ s: "|", items: [{ id: "legacy", t: "", imgs: ["old.jpg"] }] })]]);
    const d = drafts(storage);
    expect(d.getChatDraftMedia("legacy")[0].kind).toBe("image");
    d.setChatDraft("new", "draft text", [], [media("content://video/123", "video"), media("/tmp/a.jpg")]);
    const restored = drafts(storage);
    expect(restored.getChatDraft("new")).toBe("draft text");
    expect(restored.getChatDraftMedia("new").map((m: ChatStagedMedia) => m.kind)).toEqual(["video", "image"]);
    expect(restored.getChatDraftImages("new")).toEqual(["/tmp/a.jpg"]);
    expect(restored.chatDraftHasContent("new")).toBe(true);
    restored.setChatDraft("new", "");
    expect(drafts(storage).getChatDraft("new")).toBe("");
    expect(drafts(storage).chatDraftHasContent("new")).toBe(false);
  });
  it("retains video-only drafts and returns independent media objects", () => {
    const d = drafts(new Map());
    d.setChatDraft("c", "", [], [media("/cache/123", "video")]);
    d.getChatDraftMedia("c")[0].kind = "image";
    expect(d.getChatDraftMedia("c")[0].kind).toBe("video");
    expect(d.chatDraftHasContent("c")).toBe(true);
    expect(d.getChatDraftImages("c")).toEqual([]);
  });
});

function localReadState() {
  let stamp = "account-a";
  const notify = vi.fn();
  const getImSessionStamp = () => stamp;
  const api = loadUtsClass("utils/im/imConvReadLocal.uts", `({
    consumeConvReadMark, noteConvReadFromReadReport, noteConvViewedLocally,
    unreadAfterLocalView, unreadAfterConvRead, confirmedConvReadSeq,
  })`, {
    apiResData: (response: { data: unknown }) => response.data,
    getImSessionStamp,
    eventBus: { emit: notify },
  });
  function report(data = {}, convId = "conv-1") {
    api.noteConvReadFromReadReport(convId, {
      data: { advanced: true, unreadCleared: 2, readSeqAfter: 50, lastMsgSeq: 50, ...data },
    });
  }
  return { api, notify, getImSessionStamp, report, switchAccount: () => { stamp = "account-b"; } };
}

function createReadReporter(isActive: () => boolean, isSameSession: () => boolean = () => true) {
  const { api } = localReadState();
  const report = vi.fn(async (_conv: string, _seq: number) => ({ code: "ok" }));
  const badge = vi.fn();
  const Reporter = loadUtsClass("pages/message/components/chat-view-model/read-reporter.uts", "ChatReadReporter", {
    ...api,
    SUCCESS_CODE: "ok",
    apiImReadReport: report,
    apiResCode: (result: { code: string }) => result.code,
    refreshImUnreadBadge: badge,
  });
  return { reporter: new Reporter(() => "conv-1", isActive, isSameSession), report, badge, api };
}

function readFixture() {
  let active = true;
  let sameSession = true;
  const { reporter, report, badge } = createReadReporter(() => active, () => sameSession);
  return {
    reportReadIfNeeded: (seq: number) => reporter.reportReadIfNeeded(seq),
    leave: () => { active = false; reporter.clearTimer(); return reporter.flushReadReportOnLeave(); },
    report, badge,
    hide: () => { active = false; },
    show: () => { active = true; },
    switchAccount: () => { active = false; sameSession = false; },
  };
}

describe("聊天已读", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("coalesces 100 watermarks and performs no hidden read report", async () => {
    const f = readFixture();
    for (let i = 1; i <= 100; i++) f.reportReadIfNeeded(i);
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report.mock.calls).toEqual([["conv-1", 100]]);
    f.reportReadIfNeeded(200); f.hide();
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report).toHaveBeenCalledTimes(1);
    f.show(); f.reportReadIfNeeded(200);
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report.mock.calls).toEqual([["conv-1", 100], ["conv-1", 200]]);
  });
  it("retries the same watermark after failure and ignores a response from the previous account", async () => {
    const f = readFixture();
    f.report.mockRejectedValueOnce(new Error("offline"));
    f.reportReadIfNeeded(100); await vi.advanceTimersByTimeAsync(150);
    expect(f.badge).not.toHaveBeenCalled();
    let finish: (response: { code: string }) => void = () => {};
    f.report.mockImplementationOnce(() => new Promise(resolve => finish = resolve));
    f.reportReadIfNeeded(100); await vi.advanceTimersByTimeAsync(150);
    f.switchAccount(); finish({ code: "ok" }); await vi.advanceTimersByTimeAsync(1);
    expect(f.report).toHaveBeenCalledTimes(2);
    expect(f.badge).not.toHaveBeenCalled();
  });
  it("flushes a pending watermark when leaving the same account", async () => {
    const f = readFixture();
    f.reportReadIfNeeded(30);
    await f.leave();
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report.mock.calls).toEqual([["conv-1", 30]]);
    expect(f.badge).toHaveBeenCalledOnce();
  });
  it("serializes in-flight watermarks without losing the newest value", async () => {
    const f = readFixture();
    let finish: (response: { code: string }) => void = () => {};
    f.report.mockImplementationOnce(() => new Promise(resolve => finish = resolve));
    f.reportReadIfNeeded(10); await vi.advanceTimersByTimeAsync(150);
    f.reportReadIfNeeded(20); f.reportReadIfNeeded(30);
    expect(f.report).toHaveBeenCalledTimes(1);
    finish({ code: "ok" }); await vi.advanceTimersByTimeAsync(1);
    expect(f.report.mock.calls).toEqual([["conv-1", 10], ["conv-1", 30]]);
  });

  it.each(["message/message-content", "union-record/union-record-content"])(
    "%s 返回列表后接住晚回包，保留后来消息的角标",
    (page) => {
      const read = localReadState();
      const original = { convId: "conv-1", unreadCount: 2, lastMsgSeq: 50 };
      const rows = { value: [original] };
      const refresh = vi.fn();
      const source = readFileSync(`pages/${page}.uvue`, "utf8");
      const start = source.indexOf("  function handleImConvUnread(");
      const end = source.indexOf("  function handleImConvUpdated", start);
      const handlers = evaluateUts(source.slice(start, end), "({ applyPendingConvReadMark, handleImConvUnread })", {
        ...read.api, getImSessionStamp: read.getImSessionStamp,
        messagePageDisposed: false, messagePageSession: read.getImSessionStamp(),
        messagePageVisible: true, convRevision: 0, convLoaded: { value: true },
        conversations: rows, isAppInBackground: () => false,
        findConvRowById: (id: string) => rows.value.find(row => row.convId === id) ?? null,
        cloneConvRow: (row: typeof original) => ({ ...row }),
        scheduleConvRefresh: refresh, readString, readNumber,
      });

      handlers.applyPendingConvReadMark();
      expect(rows.value[0].unreadCount).toBe(2);
      read.notify.mockImplementation(handlers.applyPendingConvReadMark);
      read.report();
      expect(rows.value[0].unreadCount).toBe(0);
      expect(rows.value[0]).not.toBe(original);
      expect(refresh).toHaveBeenCalledOnce();

      const staleRows = [original];
      rows.value = staleRows;
      handlers.applyPendingConvReadMark();
      expect(rows.value).not.toBe(staleRows);
      expect(rows.value[0].unreadCount).toBe(0);

      const notifyUnread = (unreadCount: number, lastMsgSeq: number) =>
        handlers.handleImConvUnread({ convId: "conv-1", unreadCount, lastMsgSeq });
      notifyUnread(1, 50);
      expect(rows.value[0].unreadCount).toBe(0);
      notifyUnread(1, 51);
      notifyUnread(0, 50);
      expect(rows.value[0]).toMatchObject({ unreadCount: 1, lastMsgSeq: 51 });
    },
  );

  it("两个列表分别消费各会话的已读，换账号清除旧水位", () => {
    const { api, report, switchAccount } = localReadState();
    report();
    report({}, "conv-2");
    for (const consumer of ["message", "union"]) {
      expect(api.consumeConvReadMark(consumer).convId).toBe("conv-1");
      expect(api.consumeConvReadMark(consumer).convId).toBe("conv-2");
      expect(api.consumeConvReadMark(consumer)).toBeNull();
    }
    report();
    switchAccount();
    expect(api.consumeConvReadMark("message")).toBeNull();
    expect(api.consumeConvReadMark("union")).toBeNull();
    expect(api.unreadAfterLocalView("conv-1", 2, 50)).toBe(2);
  });

  it("确认回包清旧角标，限流和降级不产生已读标记", () => {
    const { api, report } = localReadState();
    report({ rateLimited: true });
    report({ redisDegraded: true });
    expect(api.consumeConvReadMark()).toBeNull();
    expect(api.confirmedConvReadSeq({ data: { rateLimited: true } }, 100)).toBe(0);
    expect(api.confirmedConvReadSeq({ data: { readSeqAfter: 90, clamped: true } }, 100)).toBe(90);
    report({ advanced: false });
    const mark = api.consumeConvReadMark();
    expect(api.unreadAfterConvRead(mark, 2, 50)).toBe(0);
    expect(api.unreadAfterConvRead(mark, 3, 51)).toBe(3);
  });

  it("会话打开立即清未读，通知消费后仍保留查看水位", () => {
    const { api, report } = localReadState();
    api.noteConvViewedLocally("conv-1", 50);
    expect(api.unreadAfterConvRead(api.consumeConvReadMark(), 2, 50)).toBe(0);
    report({ rateLimited: true });
    expect(api.unreadAfterLocalView("conv-1", 2, 50)).toBe(0);
    expect(api.unreadAfterLocalView("unopened", 2, 50)).toBe(2);
    report();
    api.consumeConvReadMark("message");
    api.consumeConvReadMark("union");
    expect(api.unreadAfterLocalView("conv-1", 2, 50)).toBe(0);
    expect(api.unreadAfterLocalView("conv-1", 1, 51)).toBe(1);
  });

  it.each(["独立聊天页", "Stage"])("%s 展示会议卡片时才报已读", async (entry) => {
    const session = { pageVisible: entry === "独立聊天页" };
    const { api, report, reporter } = createReadReporter(() => session.pageVisible);
    const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
      ref: (value: unknown) => ({ value }), createListDiagnosticPerformance: () => ({}),
    }, "APP-ANDROID");
    const enqueueRead = vi.fn((seq: number) => reporter.reportReadIfNeeded(seq));
    const timeline = new Timeline({
      session, gestures: { pullEntryDialog: entry === "Stage" },
      realtime: { reportReadIfNeeded: enqueueRead },
    });
    timeline.messages.value = [{ msgType: "meeting_invite", seq: 50 }];

    if (!session.pageVisible) {
      timeline.reportReadAuto();
      expect(enqueueRead).not.toHaveBeenCalled();
      expect(api.consumeConvReadMark()).toBeNull();
      session.pageVisible = true;
    }
    timeline.reportReadAuto();
    expect(api.consumeConvReadMark().readSeq).toBe(50);
    await vi.advanceTimersByTimeAsync(150);
    expect(report).toHaveBeenCalledExactlyOnceWith("conv-1", 50);
  });
});
