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
    pullChatWarmupPaused: { value: false },
    setTimeout: vi.fn(() => 1),
  }, 'APP-HARMONY');
  const timeline = new Timeline({
    session: { isChatActive: () => true },
    media: { refreshChatWindowMedia: vi.fn() },
  });
  timeline.messages.value = Array.from({ length: 1000 }, (_, index) => ({
    msgId: String(index + 1), msgType: 'text', status: 1, bodyText: 'hello', replyId: '',
    imageUrl: '', imageAtts: [], linkAtts: [], audioUrl: '', videoUrl: '',
  }));
  const visible = () => timeline.chatRows.value.entries.flatMap((entry: { rows: { msgId: string }[] }) => entry.rows);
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
