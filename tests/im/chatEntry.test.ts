import { expect, it, vi } from 'vitest';
import { loadUtsClass } from './runtimeHarness';

function fixture(cached: unknown[] | null) {
  const bottom = vi.fn();
  const history = vi.fn(async () => {});
  let finish: () => void = () => {};
  const sync = vi.fn(() => new Promise<void>(resolve => finish = resolve));
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ref: (value: unknown) => ({ value }),
    getCachedChatRecords: () => cached,
    createListDiagnosticPerformance: () => ({ startData: () => 0, timedDataReady: vi.fn() }),
    setChatNewMsgTipCount: vi.fn(),
  }, 'APP-ANDROID');
  const timeline = new Timeline({
    session: { convId: { value: 'a' }, myUserId: { value: 'self' }, members: { value: [] }, isChatCurrent: () => true },
    delivery: { chatOutbox: { restoreFailedRows: vi.fn() } },
    gestures: { pullEntryDialog: false },
    realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn() },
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

it("limits message windows and discards old-account data", () => {
  let stamp = "a";
  const api = loadUtsClass("utils/im/imChatCache.uts", "({getCachedChatRecords, setCachedChatRecords, getCachedChatScroll, setCachedChatScroll})", { getImSessionStamp: () => stamp });
  api.setCachedChatRecords("1", Array.from({ length: 100 }, (_, i) => ({ msgId: String(i) })));
  expect(api.getCachedChatRecords("1")).toHaveLength(20);
  api.setCachedChatScroll("1", { anchorId: "10", distBottom: 1000 });
  stamp = "b";
  expect(api.getCachedChatRecords("1")).toBeNull();
  expect(api.getCachedChatScroll("1")).toBeFalsy();
  for (let i = 0; i < 4; i++) api.setCachedChatRecords(String(i), [{ msgId: String(i) }]);
  expect(api.getCachedChatRecords("0")).toBeNull();
  expect(api.getCachedChatRecords("3")).toHaveLength(1);
});
