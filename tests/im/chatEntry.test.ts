import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { expect, it, vi } from 'vitest';
import { chatTimelineImports, loadUtsClass } from './runtimeHarness';

function fixture(cached: unknown[] | null) {
  const bottom = vi.fn();
  const history = vi.fn(async () => {});
  let finish: () => void = () => {};
  const sync = vi.fn(() => new Promise<void>(resolve => finish = resolve));
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports,
    getCachedChatRecords: () => cached,
    createListDiagnosticPerformance: () => ({ startData: () => 0, timedDataReady: vi.fn() }),
    setChatNewMsgTipCount: vi.fn(),
  }, 'APP-ANDROID');
  const timeline = new Timeline({
    session: { convId: { value: 'a' }, myUserId: { value: 'self' }, members: { value: [] }, isChatCurrent: () => true, chatUiTimerCount: () => 0 },
    delivery: { chatOutbox: { restoreFailedRows: vi.fn() } },
    gestures: { pullEntryDialog: false },
    realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn(), readInfoCount: () => 0 },
  });
  timeline.mergeSyncedMessages = vi.fn();
  timeline.scrollToBottom = bottom;
  timeline.loadHistory = history;
  timeline.silentSyncLatest = sync;
  return {
    initHistory: () => timeline.initHistory(), userTookOver: () => { timeline.entryFollowLatest = false; },
    bottom, history, finish: () => finish(),
  };
}
it('opens cached chats at the latest message, then follows fresh sync', async () => {
  const f = fixture([{msgId:'cached'}]);
  await f.initHistory();
  expect(f.bottom).toHaveBeenCalledTimes(1);
  expect(f.history).not.toHaveBeenCalled();
  f.finish(); await Promise.resolve();
  expect(f.bottom).toHaveBeenCalledTimes(2);
});
it('does not let a late initial sync override scrolling or a message jump', async () => {
  const f = fixture([{msgId:'cached'}]);
  await f.initHistory(); f.userTookOver(); f.finish(); await Promise.resolve();
  expect(f.bottom).toHaveBeenCalledTimes(1);
});
it('opens uncached chats at the latest page', async () => {
  const f = fixture(null);
  await f.initHistory();
  expect(f.history).toHaveBeenCalledWith(0);
  expect(f.bottom).toHaveBeenCalledOnce();
});

it('keeps the live history window bounded and tracks only actual window updates', () => {
  const observeWindowFlush = vi.fn();
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush }),
    chatForegroundPressure: { value: false },
    setTimeout: vi.fn(() => 1),
  }, 'APP-HARMONY');
  const timeline = new Timeline({
    session: { isChatActive: () => true },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn() },
  });
  timeline.messages.value = Array.from({ length: 1000 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), msgType: 'text', status: 1, bodyText: 'hello', replyId: '',
    imageUrl: '', imageAtts: [], linkAtts: [], audioUrl: '', videoUrl: '',
    cardTitle: '', mergeItems: [], voipMediaType: '',
  }));
  const visible = () => timeline.chatRows.value.entries.map((entry: { message: { msgId: string } | null }) => entry.message).filter(Boolean);
  timeline.putChatAnchorInWindow('chat-bottom');
  expect(visible().at(-1)?.msgId).toBe('1000');
  expect(visible().length).toBeLessThan(40);
  expect(observeWindowFlush).toHaveBeenCalledTimes(1);

  timeline.updateChatWindow();
  expect(observeWindowFlush).toHaveBeenCalledTimes(1);

  timeline.putChatAnchorInWindow('msg-1');
  expect(visible()[0]?.msgId).toBe('1');
  expect(visible().length).toBeLessThan(40);
  expect(timeline.chatRows.value.count).toBe(1000);
  expect(observeWindowFlush).toHaveBeenCalledTimes(2);
});

it("rebinds image and file slots during a fling, then restores detail in batches", () => {
  const timers: (() => void)[] = [];
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: (callback: () => void) => timers.push(callback),
    clearTimeout: vi.fn(),
  }, "APP-ANDROID");
  const releaseChatWindowRow = vi.fn();
  const cancelChatRowPress = vi.fn();
  const timeline = new Timeline({
    session: { isChatActive: () => true },
    gestures: { cancelChatRowPress },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow },
  });
  timeline.messages.value = Array.from({ length: 150 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), msgType: index % 2 === 0 ? "image" : "file", status: 1,
    bodyText: "", replyId: "", imageUrl: index % 2 === 0 ? "/test-image" : "",
    imageAtts: [], linkAtts: index % 2 === 0 ? [] : [{ fileName: "test.pdf", url: "/test-file" }],
    audioUrl: "", videoUrl: "", cardTitle: "", mergeItems: [], voipMediaType: "",
  }));
  const rows = () => timeline.chatRows.value.entries.filter((entry: { message: unknown }) => entry.message);
  timeline.putChatAnchorInWindow("chat-bottom");
  const lastKeys = rows().map((entry: { key: string }) => entry.key);
  expect(lastKeys).toEqual(expect.arrayContaining([expect.stringMatching(/^file-slot:/), expect.stringMatching(/^image-slot:/)]));
  timeline.chatScrolling.value = true;
  timeline.putChatAnchorInWindow("msg-1");
  expect(rows().some((entry: { key: string }) => lastKeys.includes(entry.key))).toBe(true);
  expect(rows().every((entry: { previewHeight: number }) => entry.previewHeight > 0)).toBe(true);
  expect(releaseChatWindowRow).toHaveBeenCalled();
  expect(cancelChatRowPress).toHaveBeenCalledWith("150");
  const before = rows().length;
  timeline.chatScrolling.value = false;
  timeline.scheduleChatDetailRestore();
  timers.at(-1)?.();
  expect(rows().filter((entry: { previewHeight: number }) => entry.previewHeight > 0)).toHaveLength(before - 4);
});

it("stops new rich mounts in a long history and keeps the current message anchor", () => {
  const pressure = { value: false };
  const signal = vi.fn();
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    chatForegroundPressure: pressure,
    applyChatForegroundPressure: signal,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: vi.fn(() => 1),
  }, "APP-ANDROID");
  const timeline = new Timeline({
    session: { isChatActive: () => true },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn() },
    presentation: { applyRichToRow: vi.fn() },
  });
  timeline.messages.value = Array.from({ length: 500 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), msgType: "image", imageUrl: "/test-image",
  }));
  for (let index = 1; index < 500 && !timeline.chatRenderProtected.value; index += 24) {
    timeline.putChatAnchorInWindow("msg-" + index);
  }
  expect(timeline.chatRenderProtected.value).toBe(true);
  expect(signal).toHaveBeenCalledExactlyOnceWith("history_render_budget");
  timeline.putChatAnchorInWindow("msg-400");
  const visible = timeline.chatRows.value.entries.filter((entry: { message: ImMsgRow | null }) => entry.message != null);
  expect(visible.some((entry: { message: ImMsgRow }) => entry.message.msgId === "400")).toBe(true);
  expect(visible.every((entry: { previewHeight: number }) => entry.previewHeight > 0)).toBe(true);
  expect(timeline.messages.value).toHaveLength(500);
});
