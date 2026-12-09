import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow as Row } from "../../pages/message/components/chat-view-model/message-types.uts";
import { ChatOutbox, failedPayloadToRow, failedRowToPayload } from "../../pages/message/components/chat-view-model/outbox.uts";
import { ChatStagedMedia, readStagedMedia, serializeStagedMedia, stagedMediaMime, stagedMediaName } from "../../utils/im/chatStagedMedia.uts";
import { buildConfirmedRow, readNumber, readString } from "../../pages/message/components/chat-view-model/message-record.uts";
import { evaluateUts, loadUtsClass } from "./runtimeHarness";

function media(path: string, kind = "image") {
  const item = new ChatStagedMedia();
  item.localPath = path;
  item.kind = kind;
  return item;
}

function retryFixture(row: Row) {
  const messages = { value: [row] };
  const uni = { showToast: vi.fn() };
  const sendText = vi.fn(async (..._args: unknown[]) => ({ code: "0" }));
  const sendRichText = vi.fn(async (..._args: unknown[]) => ({ code: "0" }));
  const upload = vi.fn(async (_path: string, _id: string, _progress: unknown, name: string) => ({
    success: true, file: { url: "/api/f/video", name, type: "application/octet-stream", size: 123 },
  }));
  const Delivery = loadUtsClass("pages/message/components/chat-view-runtime/chat-delivery.uts", "ChatDelivery", {
    uni, ChatOutbox, ImMsgAtt, stagedMediaName, stagedMediaMime, buildConfirmedRow,
    apiImSendTextMsg: sendText, apiImSendRichTextMsg: sendRichText, uploadSingleFile: upload,
    SUCCESS_CODE: "0", apiResCode: (res: { code: string }) => res.code,
    apiResData: () => null, t: (key: string) => key,
  }, "APP-ANDROID");
  const delivery = new Delivery({
    composer: { quoteTarget: { value: null }, resetQuoteMentionSnapshot() {} },
    gestures: { pageTapSwallowed: () => false },
    session: { convId: { value: "42" }, isChatCurrent: () => true },
    timeline: { messages, maxSeq: () => 20, scrollToBottom() {} },
    realtime: { reportReadIfNeeded() {}, refreshReadStatus() {} },
    media: { localSendPreviewOf: (path: string) => path, resolveRowMedia() {}, preloadChatVideos() {} },
  });
  delivery.localFileReadable = vi.fn(() => true);
  return { delivery, messages, sendText, sendRichText, upload, uni };
}

describe("聊天发送失败后重试", () => {
  it("文本断网失败后重试用同一个客户端消息 ID，只保留一条确认消息", async () => {
    const row = Object.assign(new Row(), { local: true, clientMsgId: "c", msgType: "text", bodyText: "test" });
    const h = retryFixture(row);
    h.sendText.mockRejectedValueOnce(new Error("offline"));
    await h.delivery.sendWithRow(row);
    expect(row.status).toBe(2);

    const send = vi.spyOn(h.delivery, "sendWithRow");
    h.delivery.handleSendFailTap(row);
    await send.mock.results[0].value;
    expect(h.sendText.mock.calls.map(call => call.slice(0, 3))).toEqual([
      ["42", "test", "c"], ["42", "test", "c"],
    ]);
    expect(h.messages.value).toEqual([expect.objectContaining({ clientMsgId: "c", status: 1 })]);
  });

  it("从发件箱恢复的失败消息可按原类型重试附件", async () => {
    const row = Object.assign(new Row(), {
      status: 2, local: true, clientMsgId: "media-c", msgType: "rich_text",
      bodyText: "video caption", outgoingMedia: [media("/cache/no-extension", "video")],
    });
    const restored = failedPayloadToRow(JSON.parse(JSON.stringify(failedRowToPayload(row))), [])!;
    const h = retryFixture(restored);
    h.delivery.handleSendFailTap(restored);
    await h.delivery.mediaSendChain;
    expect(h.upload).toHaveBeenCalledExactlyOnceWith("/cache/no-extension", "media-c-0", null, "no-extension.mp4");
    expect(h.sendRichText).toHaveBeenCalledExactlyOnceWith(
      "42", "video caption", expect.stringContaining('"kind":"video"'), "media-c", null, false, "",
    );
    expect(h.sendText).not.toHaveBeenCalled();
    expect(h.messages.value).toEqual([expect.objectContaining({ clientMsgId: "media-c", status: 1 })]);
  });

  it("重试时本地附件已失效则保留失败状态并提示重选", () => {
    const row = Object.assign(new Row(), {
      status: 2, local: true, msgType: "rich_text", outgoingMedia: [media("/expired", "video")],
    });
    const h = retryFixture(row);
    h.delivery.localFileReadable.mockReturnValue(false);
    h.delivery.handleSendFailTap(row);
    expect(row.status).toBe(2);
    expect(h.uni.showToast).toHaveBeenCalledWith({ title: "Mobile.Message.sendFileExpired", icon: "none" });
    expect(h.upload).not.toHaveBeenCalled();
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
    d.setChatDraft("video-only", "", [], [media("/cache/123", "video")]);
    const restored = drafts(storage);
    expect(restored.getChatDraft("new")).toBe("draft text");
    expect(restored.getChatDraftMedia("new").map((m: ChatStagedMedia) => m.kind)).toEqual(["video", "image"]);
    expect(restored.getChatDraftImages("new")).toEqual(["/tmp/a.jpg"]);
    expect(restored.chatDraftHasContent("new")).toBe(true);
    restored.getChatDraftMedia("video-only")[0].kind = "image";
    expect(restored.getChatDraftMedia("video-only")[0].kind).toBe("video");
    expect(restored.chatDraftHasContent("video-only")).toBe(true);
    expect(restored.getChatDraftImages("video-only")).toEqual([]);
    restored.setChatDraft("new", "");
    expect(drafts(storage).getChatDraft("new")).toBe("");
    expect(drafts(storage).chatDraftHasContent("new")).toBe(false);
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
