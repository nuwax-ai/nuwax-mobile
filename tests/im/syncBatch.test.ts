import { describe, expect, it, vi } from "vitest";
import { ImMsgRow, ImReaction } from "@/pages/message/components/chat-view-model/message-types.uts";
import { chatTimelineImports, loadUtsClass } from "./runtimeHarness";

function fixture() {
  const initial = Object.assign(new ImMsgRow(), { msgId: "old", convId: "a", seq: 1 });
  const reportReadIfNeeded = vi.fn();
  const scheduleChatMediaRefresh = vi.fn();
  const scheduleReadRefresh = vi.fn();
  const scrollToBottom = vi.fn();
  const record = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "({ readString, readNumber, parseReactions, reactionsEqual })", { ImReaction });
  const { IM_AGENT_STATUS_PROCESSING } = loadUtsClass("utils/im/imAgentStatus.uts", "({ IM_AGENT_STATUS_PROCESSING })", {});
  const imports = {
    ...chatTimelineImports, ...record, IM_AGENT_STATUS_PROCESSING,
    createListDiagnosticPerformance: () => ({}),
    parseAgentStatusDetail: () => [], mergeAgentStatusItems: () => null,
    ChatReadReporter: class {},
  };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", imports, "APP-ANDROID");
  const Realtime = loadUtsClass("pages/message/components/chat-view-runtime/chat-realtime.uts", "ChatRealtime", imports, "APP-ANDROID");
  const view = {
    timeline: null as any, realtime: null as any, gestures: { pullEntryDialog: false },
    session: { convId: { value: "a" }, isChatActive: () => true, isChatCurrent: () => true, isAgentP2p: { value: false }, chatUiTimerCount: () => 0 },
    media: { scheduleChatMediaRefresh },
    presentation: {
      isMine: () => false,
      readMsgRow: (obj: any) => Object.assign(new ImMsgRow(), { senderId: "peer", revisionAt: Math.max(obj.editTime ?? 0, obj.revokeTime ?? 0), revoked: obj.msgStatus === 2, ...obj }),
    },
  };
  view.timeline = new Timeline(view);
  view.timeline.messages.value = [initial];
  view.timeline.scrollToBottom = scrollToBottom;
  view.timeline.scheduleJumpLatestCheck = vi.fn();
  view.realtime = new Realtime(view);
  view.realtime.reportReadIfNeeded = reportReadIfNeeded;
  view.realtime.scheduleReadRefresh = scheduleReadRefresh;
  view.realtime.recomputeAgentP2pMarks = vi.fn();
  return {
    timeline: view.timeline,
    onConnectionState: view.realtime.onImConnectionState,
    messages: view.timeline.messages, reportReadIfNeeded, scheduleChatMediaRefresh, scheduleReadRefresh, scrollToBottom,
    handleImMessagesSynced: view.realtime.onImMessagesSynced, handleImMessageReceived: view.realtime.onImMessageReceived,
  };
}
const record = (seq: number, convId = "a") => ({ msgId: `m${seq}`, convId, seq });

it("prepends one sorted history page without shifting existing row references", () => {
  const f = fixture();
  const previous = f.messages.value;
  Object.freeze(previous);
  const original = previous[0];

  expect(f.timeline.prependHistoryRecords([
    record(0), record(-1), record(-1), record(-2, "other"), { ...record(1), msgId: "old" },
  ])).toBe(true);
  expect(previous).toEqual([original]);
  expect(f.messages.value.map((row: { seq: number }) => row.seq)).toEqual([-1, 0, 1]);
  expect(f.messages.value[2]).toBe(original);
});

describe("IM recovery batch side effects", () => {
  it("retries an empty failed history on reconnect without reloading a healthy empty chat", () => {
    const f = fixture();
    f.messages.value = [];
    const init = vi.spyOn(f.timeline, "initHistory").mockResolvedValue(undefined);
    f.onConnectionState({ state: "open" });
    f.timeline.loadFailed.value = true;
    f.onConnectionState({ state: "disconnected" });
    expect(init).not.toHaveBeenCalled();
    f.onConnectionState({ state: "open" });
    expect(init).toHaveBeenCalledOnce();
  });

  it("merges 100 unordered messages with one read report and no scrolling", () => {
    const f = fixture();
    const records = Array.from({ length: 100 }, (_, i) => record(101 - i));
    f.handleImMessagesSynced({ records });
    expect(f.messages.value).toHaveLength(101);
    expect(f.messages.value.map((m: any) => m.seq)).toEqual(Array.from({ length: 101 }, (_, i) => i + 1));
    expect(f.reportReadIfNeeded.mock.calls).toEqual([[101]]);
    expect(f.scheduleReadRefresh).toHaveBeenCalledTimes(1);
    expect(f.scheduleChatMediaRefresh).toHaveBeenCalledTimes(1);
    expect(f.scrollToBottom).not.toHaveBeenCalled();
    f.handleImMessagesSynced({ records });
    expect(f.reportReadIfNeeded).toHaveBeenCalledTimes(1);
    expect(f.scheduleReadRefresh).toHaveBeenCalledTimes(1);
    expect(f.scheduleChatMediaRefresh).toHaveBeenCalledTimes(1);
  });
  it("filters other conversations and duplicate/empty IDs within a batch", () => {
    const f = fixture();
    f.handleImMessagesSynced({ records: [record(2), record(2), record(99, "b"), { convId: "a", msgId: "", seq: 50 }] });
    expect(f.messages.value.map((m: any) => m.seq)).toEqual([1, 2]);
    expect(f.reportReadIfNeeded.mock.calls).toEqual([[2]]);
    f.handleImMessagesSynced({ records: [] });
    expect(f.reportReadIfNeeded).toHaveBeenCalledTimes(1);
  });
  it("ignores legacy sync replay but preserves realtime insertion and scroll", () => {
    const f = fixture();
    f.handleImMessageReceived({ reqId: "sync-fallback", convId: "a", raw: record(2) });
    expect(f.messages.value).toHaveLength(1);
    expect(f.reportReadIfNeeded).not.toHaveBeenCalled();
    f.handleImMessageReceived({ reqId: "ws", convId: "a", raw: record(2) });
    expect(f.messages.value).toHaveLength(2);
    expect(f.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(f.reportReadIfNeeded.mock.calls).toEqual([[2]]);
  });
});

describe("IM snapshot revisions", () => {
  it("applies edits and revokes, never resurrects a revoked message with an old snapshot", () => {
    const f = fixture();
    f.handleImMessagesSynced({ records: [record(2)] });
    f.handleImMessagesSynced({ records: [{ ...record(2), editTime: 20, bodyText: "edited" }] });
    expect(f.messages.value[1].bodyText).toBe("edited");
    f.handleImMessagesSynced({ records: [{ ...record(2), editTime: 10, bodyText: "old" }] });
    expect(f.messages.value[1].bodyText).toBe("edited");
    f.handleImMessagesSynced({ records: [{ ...record(2), msgStatus: 2, revokeTime: 30 }] });
    f.handleImMessagesSynced({ records: [{ ...record(2), editTime: 40, msgStatus: 1 }] });
    expect(f.messages.value[1].revoked).toBe(true);
  });
  it("reconciles confirmed messages with a local clientMsgId and preserves other drafts at the end", () => {
    const f = fixture();
    f.messages.value.push({ msgId: "temp", convId: "a", seq: 0, clientMsgId: "client", local: true, revisionAt: 0, revoked: false });
    f.messages.value.push({ msgId: "pending", convId: "a", seq: 0, clientMsgId: "pending", local: true, revisionAt: 0, revoked: false });
    f.handleImMessagesSynced({ records: [{ ...record(2), clientMsgId: "client" }] });
    expect(f.messages.value.map((m: any) => m.msgId)).toEqual(["old", "m2", "pending"]);
  });
});

it("orders snapshots, live arrivals and overlapping history by time while retaining sequence cursors", () => {
  const f = fixture();
  const page = [{ ...record(3701), sendTime: 200 }, { ...record(3702), sendTime: 100 }];
  f.messages.value = [];
  f.timeline.historyGaps.noteHistoryPage(page);
  f.timeline.mergeSyncedMessages(page);
  f.handleImMessageReceived({ convId: "a", raw: { ...record(3620), sendTime: 300 } });
  expect(f.messages.value.map((r: ImMsgRow) => r.seq)).toEqual([3702, 3701, 3620]);
  expect(f.scrollToBottom).toHaveBeenCalledOnce();
  expect(f.timeline.maxSeq()).toBe(3702);
  expect(f.timeline.historyGaps.oldestSeq()).toBe(3701);

  const older = [{ ...record(3619), sendTime: 150 }, { ...record(3620), sendTime: 300 }];
  f.timeline.historyGaps.noteHistoryPage(older);
  f.timeline.prependHistoryRecords(older);
  expect(f.messages.value.map((r: ImMsgRow) => r.seq)).toEqual([3702, 3619, 3701, 3620]);
  expect(f.timeline.historyGaps.oldestSeq()).toBe(3619);
  f.messages.value = [];
  f.timeline.mergeSyncedMessages([...older, ...page, { ...record(3703), sendTime: 200 }]);
  expect(f.messages.value.map((r: ImMsgRow) => r.seq)).toEqual([3702, 3619, 3701, 3703, 3620]);
});
