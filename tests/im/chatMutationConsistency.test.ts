import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";
import { ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";

const ref = (value: unknown) => ({ value });
const computed = (fn: () => unknown) => ({ get value() { return fn(); } });

function cache() {
  return loadUtsClass("utils/im/imChatCache.uts", "({getCachedChatRecords, setCachedChatRecords, invalidateCachedChatRecords, patchCachedChatReaction, chatDeleteVersion, beginChatRead, finishChatRead, removeCachedChatRecord})", { getImSessionStamp: () => "user" });
}

it.each(["edit", "revoke"])("invalidates cached records when a %s event arrives while chat is closed", kind => {
  const c = cache();
  c.setCachedChatRecords("group", [{ msgId: "one", body: "old" }], true);
  const eventBus = { emit: vi.fn() };
  const ops = { MSG_EDIT: 1, MSG_REVOKE: 2, MSG_REACTION: 3 };
  const dispatch = loadUtsClass("utils/im/imWsEventBridge.uts", "dispatchImEnvelope", {
    IM_OP: ops, eventBus, imFormatId: (v: unknown) => String(v ?? ""),
    invalidateCachedChatRecords: c.invalidateCachedChatRecords, patchCachedChatReaction: c.patchCachedChatReaction,
  });
  dispatch({ op: kind === "edit" ? 1 : 2, body: { convId: "group", msgId: "one" } });
  expect(c.getCachedChatRecords("group")).toBeNull();
  expect(c.chatDeleteVersion("group")).toBe(1);
  expect(eventBus.emit).toHaveBeenCalledOnce();
});

it("updates a closed chat reaction without cancelling unrelated history", () => {
  const c = cache();
  c.setCachedChatRecords("group", [{ msgId: "one", reactions: [] }], true);
  const dispatch = loadUtsClass("utils/im/imWsEventBridge.uts", "dispatchImEnvelope", {
    IM_OP: { MSG_EDIT: 1, MSG_REVOKE: 2, MSG_REACTION: 3 }, eventBus: { emit: vi.fn() },
    imFormatId: (v: unknown) => String(v ?? ""), invalidateCachedChatRecords: c.invalidateCachedChatRecords,
    patchCachedChatReaction: c.patchCachedChatReaction,
  });
  dispatch({ op: 3, body: { convId: "group", msgId: "one", reactions: [{ emoji: "👍" }] } });
  expect(c.getCachedChatRecords("group")[0].reactions).toEqual([{ emoji: "👍" }]);
  expect(c.chatDeleteVersion("group")).toBe(0);
});

it.each(["edit", "revoke"])("invalidates and emits a completed %s even after leaving", async kind => {
  const c = cache();
  c.setCachedChatRecords("group", [{ msgId: "one" }]);
  const emit = vi.fn();
  const dto = { convId: "group", msgId: "one", body: { text: "new" }, editTime: 2, revokeTime: 2 };
  const scope = {
    ref, computed, ImQuickCreateRange, invalidateCachedChatRecords: c.invalidateCachedChatRecords,
    readCachedTenantConfig: () => null, readDefaultIMAgentId: () => 0, readDefaultIMAgentUserId: () => "",
    apiImEditMsg: async () => ({ code: "ok", data: dto }), apiImRevokeMsg: async () => ({ code: "ok", data: dto }),
    apiResCode: (r: any) => r.code, apiResData: (r: any) => r.data, SUCCESS_CODE: "ok",
    eventBus: { emit }, EVENT_TYPE: { ImMessageEdited: "edited", ImMessageRevoked: "revoked" },
  };
  const view = { session: { convId: { value: "group" }, isChatCurrent: () => false, isImSessionCurrent: () => true } };
  if (kind === "edit") {
    const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", scope, "APP-ANDROID");
    const composer = new Composer(view);
    composer.editTarget.value = { msgId: "one", originText: "old" };
    await composer.submitEdit("new");
  } else {
    const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", scope, "APP-ANDROID");
    await new Actions(view).handleActionRevoke({ msgId: "one" });
  }
  expect(c.getCachedChatRecords("group")).toBeNull();
  expect(emit).toHaveBeenCalledWith(kind === "edit" ? "edited" : "revoked", dto);
});

it("retries a first history page changed while the request was in flight", async () => {
  let version = 0;
  const pending: Array<(r: any) => void> = [];
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, chatDeleteVersion: () => version, createListDiagnosticPerformance: () => ({ startData: () => 0 }),
    apiImMessages: () => new Promise(resolve => pending.push(resolve)),
    apiResCode: (r: any) => r.code, apiResData: (r: any) => r.data, SUCCESS_CODE: "ok",
    readBool: (r: any, k: string) => r[k] === true, readNumber: (r: any, k: string, fallback: number) => r[k] ?? fallback,
    canRecordLocalDiagnosticLogs: () => false, setCachedChatRecords: vi.fn(),
  }, "APP-ANDROID");
  const timeline = new Timeline({
    session: { convId: { value: "group" }, isChatCurrent: () => true },
    gestures: { pullEntryDialog: false },
    realtime: { refreshReadStatus: vi.fn() },
  });
  timeline.chatPerformance.historyPage = vi.fn();
  timeline.mergeSyncedMessages = vi.fn();
  timeline.reportReadAuto = vi.fn();
  const request = timeline.loadHistory(0);
  version++;
  pending.shift()!({ code: "ok", data: { records: [{ msgId: "deleted" }], hasMore: false } });
  await Promise.resolve();
  expect(pending).toHaveLength(1);
  pending.shift()!({ code: "ok", data: { records: [{ msgId: "kept" }], hasMore: true } });
  await request;
  expect(timeline.mergeSyncedMessages).toHaveBeenCalledOnce();
  expect(timeline.mergeSyncedMessages).toHaveBeenCalledWith([{ msgId: "kept" }]);
  expect(timeline.hasMore.value).toBe(true);
});

it("follows a filtered page and reconciles only covered rows present before sync", async () => {
  const row = (seq: number) => ({ seq, convId: "group", msgId: String(seq), status: 1 });
  const save = vi.fn();
  const history = vi.fn()
    .mockResolvedValueOnce({ data: { records: [], nextCursor: "21", hasMore: true } })
    .mockResolvedValueOnce({ data: { records: [row(20)], nextCursor: "10", hasMore: true } });
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), apiImMessages: history,
    apiResCode: () => "ok", SUCCESS_CODE: "ok", apiResData: (r: any) => r.data, setCachedChatRecords: save,
    ...loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "({readString, readNumber, readBool})", {}),
  }, "APP-ANDROID");
  const timeline = new Timeline({ session: { convId: ref("group"), isChatCurrent: () => true }, realtime: { scheduleReadRefresh: vi.fn() } });
  timeline.mergeSyncedMessages = vi.fn();
  timeline.listSettled.value = true;
  timeline.scheduleJumpLatestCheck = vi.fn();
  const pending = { msgId: "pending", seq: 0, local: true };
  timeline.messages.value = [row(2), row(10), row(20), row(21), pending];
  const sync = timeline.silentSyncLatest();
  timeline.messages.value.push(row(41));
  await sync;
  expect(history.mock.calls.map(args => args[1])).toEqual([0, 21]);
  expect(history.mock.calls.map(args => args[3])).toEqual([true, true]);
  expect(save).toHaveBeenLastCalledWith("group", [row(20)], true);
  expect(timeline.messages.value).toEqual([row(2), row(20), pending, row(41)]);
  expect(timeline.hasMore.value).toBe(false); // already reached the beginning via older pages
  expect(timeline.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
  const visible = timeline.messages.value;
  history.mockResolvedValueOnce({ data: { records: [row(41), row(20)], nextCursor: 20, hasMore: true } });
  timeline.mergeSyncedMessages.mockReturnValue(false);
  await timeline.silentSyncLatest();
  expect(timeline.messages.value).toBe(visible);
  expect(timeline.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
});

it("keeps concurrent changes in history and reconnect responses without retrying either", async () => {
  const c = cache();
  const pending: Array<(r: any) => void> = [];
  const request = vi.fn(() => new Promise(resolve => pending.push(resolve)));
  const api = loadUtsClass("servers/im.uts", "({apiImMessages, apiImSync})", {
    ...c, request, UTSJSONObject: class {}, SUCCESS_CODE: "ok",
    apiResCode: (r: any) => r.code, apiResData: (r: any) => r.data,
  }, "APP-ANDROID");
  const history = api.apiImMessages("group", 0, 20);
  const sync = api.apiImSync({ deviceId: "test" });
  const row = { convId: "group", msgId: "one", reactions: [] };
  const removed = { convId: "group", msgId: "two" };
  const other = { ...removed, convId: "other" };
  const reactions = [{ emoji: "👍" }];
  c.patchCachedChatReaction("group", "one", reactions);
  c.removeCachedChatRecord("group", "two");
  pending[0]({ code: "ok", data: { records: [{ ...row }] } });
  pending[1]({ code: "ok", data: { messages: [{ ...row }, removed, other] } });
  expect((await history).data.records).toEqual([{ ...row, reactions }]);
  expect((await sync).data.messages).toEqual([{ ...row, reactions }, other]);
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(["ok", "error"])("preserves a newer reaction on the same message after a stale %s response", async code => {
  const c = cache();
  let finish: (result: any) => void = () => {};
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ...c, ref, computed, SUCCESS_CODE: "ok", ImReaction: class {},
    apiImMsgAddReaction: () => new Promise(resolve => { finish = resolve; }),
    apiResCode: (r: any) => r.code, apiResData: (r: any) => r.data, apiResMessage: () => "failed",
    parseReactions: (raw: any) => raw, t: (s: string) => s, uni: { showToast: vi.fn() },
  }, "APP-ANDROID");
  const row = { msgId: "one", reactions: [] };
  const actions = new Actions({
    session: { convId: ref("group"), myUserId: ref("me"), myDisplayName: ref("me"), isChatCurrent: () => true, isImSessionCurrent: () => true },
    timeline: { messages: ref([row]), historyCache: { forgetRecord: vi.fn() } },
    media: { scheduleChatMediaRefresh: vi.fn() },
  });
  actions.recordEmojiUsage = vi.fn();
  const pending = actions.handleActionReact(row, "👍");
  const latest = [{ emoji: "😊", userId: "peer" }];
  actions.applyReactionSnapshot("one", latest);
  finish({ code, data: { reactions: [] } });
  await pending;
  expect(row.reactions).toEqual(latest);
  const failed = actions.handleActionReact(row, "👍");
  c.patchCachedChatReaction("group", "another", []);
  finish({ code: "error" });
  await failed;
  expect(row.reactions).toEqual(latest);
});
