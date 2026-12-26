import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";

function fixture() {
  let resolveDelete: (result: any) => void = () => {};
  const cache = loadUtsClass("utils/im/imChatCache.uts", "({getCachedChatRecords, setCachedChatRecords, removeCachedChatRecord, chatDeleteVersion})", { getImSessionStamp: () => "account" });
  cache.setCachedChatRecords("group", [{ msgId: "one" }, { msgId: "two" }]);
  const listeners: Array<(payload: any) => void> = [];
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    apiImDeleteMsg: () => new Promise(resolve => { resolveDelete = resolve; }),
    apiResCode: (result: any) => result.code, apiResMessage: () => "failed", SUCCESS_CODE: "ok",
    removeCachedChatRecord: cache.removeCachedChatRecord, t: (s: string) => s,
    IM_LOCAL_MESSAGE_DELETED: "deleted", eventBus: { emit: (_event: string, payload: any) => listeners.forEach(fn => fn(payload)) },
    uni: { showToast: vi.fn() },
  });
  let current = true;
  let sameAccount = true;
  const row = { msgId: "one" };
  const view = {
    session: { convId: { value: "group" }, isChatCurrent: () => current, isImSessionCurrent: () => sameAccount },
    presentation: { isConfirmedRow: () => true },
    timeline: { messages: { value: [row, { msgId: "two" }] }, historyCache: { forgetRecord: vi.fn() }, historyGaps: { deleting: vi.fn() } },
  };
  const actions = new Actions(view);
  return { cache, view, row, actions, listeners, finish: (code: string) => resolveDelete({ code }), leave: () => { current = false; }, switchAccount: () => { sameAccount = false; } };
}

it("updates the visible rows and next entry cache only after confirmed deletion", async () => {
  const f = fixture();
  const pending = f.actions.handleActionDelete(f.row);
  expect(f.cache.getCachedChatRecords("group")).toHaveLength(2);
  f.finish("ok"); await pending;
  expect(f.view.timeline.messages.value.map(row => row.msgId)).toEqual(["two"]);
  expect(f.cache.getCachedChatRecords("group")).toBeNull();
  expect(f.view.timeline.historyCache.forgetRecord).toHaveBeenCalledWith("one");
});

it("preserves the cache on failure and handles success after leaving without touching another account", async () => {
  const failure = fixture();
  const failed = failure.actions.handleActionDelete(failure.row); failure.finish("error"); await failed;
  expect(failure.cache.getCachedChatRecords("group")).toHaveLength(2);
  const left = fixture();
  const pending = left.actions.handleActionDelete(left.row); left.leave(); left.finish("ok"); await pending;
  expect(left.cache.getCachedChatRecords("group")).toBeNull();
  const switched = fixture();
  const other = switched.actions.handleActionDelete(switched.row); switched.switchAccount(); switched.finish("ok"); await other;
  expect(switched.cache.getCachedChatRecords("group")).toHaveLength(2);
});

it("removes the deleted row from a newly opened page when the old page completes", async () => {
  const f = fixture();
  const Realtime = loadUtsClass("pages/message/components/chat-view-runtime/chat-realtime.uts", "ChatRealtime", {
    ...chatTimelineImports, ChatReadReporter: class {}, readString: (obj: any, key: string) => String(obj[key] ?? ""),
  }, "APP-ANDROID");
  const rows = { value: [{ msgId: "one" }, { msgId: "two" }] };
  const gaps = { deleting: vi.fn() };
  const forget = vi.fn();
  const realtime = new Realtime({
    session: { isChatCurrent: () => true, convId: { value: "group" } },
    timeline: { historyDiagnostics: { listInstance: "test" }, messages: rows, historyCache: { forgetRecord: forget }, historyGaps: gaps },
  });
  f.listeners.push(realtime.onLocalMessageDeleted);
  const pending = f.actions.handleActionDelete(f.row);
  f.leave(); f.finish("ok"); await pending;
  expect(rows.value).toEqual([{ msgId: "two" }]);
  expect(gaps.deleting).toHaveBeenCalledWith(0);
  expect(forget).toHaveBeenCalledWith("one");
  realtime.onLocalMessageDeleted({ convId: "other", msgId: "two" });
  expect(rows.value).toHaveLength(1);
});

it("discards an older history response after a successful deletion", async () => {
  let version = 0;
  let finish: (result: any) => void = () => {};
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, chatDeleteVersion: () => version, createListDiagnosticPerformance: () => ({}),
    apiImMessages: () => new Promise(resolve => { finish = resolve; }),
    apiResCode: (result: any) => result.code, apiResData: (result: any) => result.data, SUCCESS_CODE: "ok",
  });
  const timeline = new Timeline({ session: { isChatCurrent: () => true } });
  const old = timeline.chatHistoryFetcher("group", 0, 20);
  version++;
  finish({ code: "ok", data: { records: [{ msgId: "one" }] } });
  expect(await old).toBeNull();
  const fresh = timeline.chatHistoryFetcher("group", 0, 20);
  finish({ code: "ok", data: { records: [{ msgId: "two" }] } });
  expect(await fresh).toEqual({ records: [{ msgId: "two" }] });
});
