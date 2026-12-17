import { expect, it, vi } from "vitest";
import { chatTimelineImports, loadUtsClass } from "./runtimeHarness";

const ref = (value: unknown) => ({ value });
const computed = (fn: () => unknown) => ({ get value() { return fn(); } });

function cache() {
  return loadUtsClass("utils/im/imChatCache.uts", "({getCachedChatRecords, setCachedChatRecords, invalidateCachedChatRecords, patchCachedChatReaction, chatDeleteVersion})", { getImSessionStamp: () => "user" });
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

it("preserves a reaction event and marks earlier requests stale even for a closed chat", () => {
  const c = cache();
  c.setCachedChatRecords("group", [{ msgId: "one", reactions: [] }], true);
  const dispatch = loadUtsClass("utils/im/imWsEventBridge.uts", "dispatchImEnvelope", {
    IM_OP: { MSG_EDIT: 1, MSG_REVOKE: 2, MSG_REACTION: 3 }, eventBus: { emit: vi.fn() },
    imFormatId: (v: unknown) => String(v ?? ""), invalidateCachedChatRecords: c.invalidateCachedChatRecords,
    patchCachedChatReaction: c.patchCachedChatReaction,
  });
  dispatch({ op: 3, body: { convId: "group", msgId: "one", reactions: [{ emoji: "👍" }] } });
  expect(c.getCachedChatRecords("group")[0].reactions).toEqual([{ emoji: "👍" }]);
  expect(c.chatDeleteVersion("group")).toBe(1);
});

it.each(["edit", "revoke"])("invalidates and emits a completed %s even after leaving", async kind => {
  const c = cache();
  c.setCachedChatRecords("group", [{ msgId: "one" }]);
  const emit = vi.fn();
  const dto = { convId: "group", msgId: "one", body: { text: "new" }, editTime: 2, revokeTime: 2 };
  const scope = {
    ref, computed, invalidateCachedChatRecords: c.invalidateCachedChatRecords,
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

it("reconciles only the authoritative latest range and leaves newly arrived and pending rows alone", () => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    readString: (r: any, k: string) => String(r[k] ?? ""), readNumber: (r: any, k: string, fallback: number) => r[k] ?? fallback,
  }, "APP-ANDROID");
  const timeline = new Timeline({ session: { convId: { value: "group" } } });
  const older = { msgId: "older", seq: 2, status: 1, local: false };
  const deleted = { msgId: "deleted", seq: 10, status: 1, local: false };
  const kept = { msgId: "kept", seq: 12, status: 1, local: false };
  const pending = { msgId: "pending", seq: 0, status: 0, local: true };
  const newcomer = { msgId: "new", seq: 13, status: 1, local: false };
  timeline.messages.value = [older, deleted, kept, pending];
  const snapshot = timeline.messages.value.slice();
  timeline.messages.value.push(newcomer);
  timeline.reconcileLatestPage(snapshot, [{ convId: "group", msgId: "kept", seq: 9 }], true);
  expect(timeline.messages.value).toEqual([older, kept, pending, newcomer]);
  timeline.reconcileLatestPage(timeline.messages.value.slice(), [], true);
  expect(timeline.messages.value).toEqual([older, kept, pending, newcomer]);
  timeline.reconcileLatestPage([older, kept], [], false);
  expect(timeline.messages.value).toEqual([pending, newcomer]);
});

it("retries silent sync after a reaction and does not overwrite the newer snapshot", async () => {
  const c = cache();
  c.setCachedChatRecords("group", [{ msgId: "one", reactions: [] }], true);
  const pending: Array<(r: any) => void> = [];
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), chatDeleteVersion: c.chatDeleteVersion,
    setCachedChatRecords: c.setCachedChatRecords,
    apiImMessages: () => new Promise(resolve => pending.push(resolve)),
    apiResCode: (r: any) => r.code, apiResData: (r: any) => r.data, SUCCESS_CODE: "ok",
    readString: (r: any, k: string) => String(r[k] ?? ""), readNumber: (r: any, k: string, fallback: number) => r[k] ?? fallback,
    readBool: (r: any, k: string) => r[k] === true,
  }, "APP-ANDROID");
  const timeline = new Timeline({ session: { convId: { value: "group" }, isChatCurrent: () => true }, realtime: { scheduleReadRefresh: vi.fn() } });
  timeline.mergeSyncedMessages = vi.fn();
  const request = timeline.silentSyncLatest();
  c.patchCachedChatReaction("group", "one", [{ emoji: "👍" }]);
  pending.shift()!({ code: "ok", data: { records: [{ convId: "group", msgId: "one", seq: 1, reactions: [] }], hasMore: false } });
  await Promise.resolve();
  expect(pending).toHaveLength(1);
  pending.shift()!({ code: "ok", data: { records: [{ convId: "group", msgId: "one", seq: 1, reactions: [{ emoji: "👍" }] }], hasMore: false } });
  await request;
  expect(c.getCachedChatRecords("group")[0].reactions).toEqual([{ emoji: "👍" }]);
  expect(timeline.mergeSyncedMessages).toHaveBeenCalledOnce();
});

it.each(["ok", "error"])("does not overwrite a newer reaction event with a stale %s response", async code => {
  let version = 0;
  let finish: (result: any) => void = () => {};
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref, computed, chatDeleteVersion: () => version, SUCCESS_CODE: "ok",
    apiImMsgAddReaction: () => new Promise(resolve => { finish = resolve; }),
    apiResCode: (r: any) => r.code, apiResMessage: () => "failed", t: (s: string) => s,
    uni: { showToast: vi.fn() },
  }, "APP-ANDROID");
  const sync = vi.fn();
  const actions = new Actions({
    session: { convId: { value: "group" }, isChatCurrent: () => true, isImSessionCurrent: () => true },
    timeline: { silentSyncLatest: sync },
  });
  actions.recordEmojiUsage = vi.fn();
  actions.myEmojisOf = () => [];
  actions.applyOptimisticReaction = () => [];
  actions.rollbackReaction = vi.fn();
  actions.applyReactionSnapshot = vi.fn();
  const request = actions.handleActionReact({ msgId: "one" }, "👍");
  version++;
  finish({ code, data: { reactions: [] } });
  await request;
  expect(actions.applyReactionSnapshot).not.toHaveBeenCalled();
  expect(actions.rollbackReaction).not.toHaveBeenCalled();
  expect(sync).toHaveBeenCalledOnce();
});
