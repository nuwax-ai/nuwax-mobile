import { describe, expect, it, vi } from "vitest";
import { ImMsgRow, ImReaction } from "@/pages/message/components/chat-view-model/message-types.uts";
import { failedPayloadToRow, failedRowToPayload } from "@/pages/message/components/chat-view-model/outbox.uts";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";

vi.mock("@/utils/i18n", () => ({ t: (key: string) => key, emptyI18nParams: () => ({}) }));

function fixture(platform = "APP-ANDROID") {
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
    ChatReadReporter: class {}, removeFailedSend: vi.fn(),
  };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", imports, platform);
  const Realtime = loadUtsClass("pages/message/components/chat-view-runtime/chat-realtime.uts", "ChatRealtime", imports, platform);
  const view = {
    timeline: null as any, realtime: null as any, gestures: { pullEntryDialog: false },
    session: { convId: { value: "a" }, myUserId: { value: "me" }, myDisplayName: { value: "Me" }, myAvatar: { value: "" }, isChatActive: () => true, isChatCurrent: () => true, isAgentP2p: { value: false }, chatUiTimerCount: () => 0 },
    media: { scheduleChatMediaRefresh, queueIncomingVideo: vi.fn(), resumeVideoCoverRetries: vi.fn() },
    presentation: {
      isMine: (row: ImMsgRow) => row.local || row.senderId === "me",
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
    resumeVideoCoverRetries: view.media.resumeVideoCoverRetries,
    onConnectionState: view.realtime.onImConnectionState,
    messages: view.timeline.messages, reportReadIfNeeded, scheduleChatMediaRefresh, scheduleReadRefresh, scrollToBottom,
    handleImMessagesSynced: view.realtime.onImMessagesSynced, handleImMessageReceived: view.realtime.onImMessageReceived,
  };
}
const record = (seq: number, convId = "a") => ({ msgId: `m${seq}`, convId, seq });

it.each(["http", "echo", "sync"])("keeps the second send below a late first confirmation via %s", source => {
  const f = fixture("APP-HARMONY");
  const time = Date.now() + 60_000;
  f.messages.value[0].sendTime = time;
  for (const id of ["a", "b"]) {
    f.timeline.appendOutgoingMessage(Object.assign(new ImMsgRow(), {
      msgId: "local-" + id, clientMsgId: id, local: true,
    }));
  }
  const first = { ...record(2), senderId: "me", clientMsgId: "a", sendTime: time + 100 };
  const ids = () => f.messages.value.map((row: ImMsgRow) => row.msgId);
  expect(ids()).toEqual(["old", "local-a", "local-b"]);
  if (source === "http") {
    const Outbox = loadUtsClass("pages/message/components/chat-view-model/outbox.uts", "ChatOutbox", {
      ...chatTimelineImports, UTSJSONObject: class {}, EVENT_TYPE: {}, eventBus: { emit: vi.fn() },
      removeFailedSend: vi.fn(),
    }, "APP-HARMONY");
    new Outbox({ value: "a" }, f.messages).replaceByClientMsgId(Object.assign(new ImMsgRow(), first, { local: true }));
  } else if (source === "echo") {
    f.handleImMessageReceived({ convId: "a", raw: first });
  } else {
    f.timeline.mergeSyncedMessages([first]);
  }
  expect(ids()).toEqual(["old", "m2", "local-b"]);
  f.timeline.mergeSyncedMessages([{ ...record(4), sendTime: time + 300 }]);
  expect(ids()).toEqual(["old", "m2", "local-b", "m4"]);
  f.timeline.mergeSyncedMessages([{ ...record(3), senderId: "me", clientMsgId: "b", sendTime: time + 200 }]);
  expect(ids()).toEqual(["old", "m2", "m3", "m4"]);
});

it("preserves the third bubble after a same-millisecond batch and failure recovery", () => {
  const f = fixture("APP-HARMONY");
  const time = Date.now() + 60_000;
  f.messages.value[0].sendTime = time;
  for (const id of ["a", "b", "c"]) {
    f.timeline.appendOutgoingMessage(Object.assign(new ImMsgRow(), {
      msgId: "local-" + id, clientMsgId: id, local: true,
    }));
  }
  f.timeline.mergeSyncedMessages([
    { ...record(3), senderId: "me", clientMsgId: "b", sendTime: time },
    { ...record(2), senderId: "me", clientMsgId: "a", sendTime: time },
  ]);
  const ids = () => f.messages.value.map((row: ImMsgRow) => row.msgId);
  expect(ids()).toEqual(["old", "m2", "m3", "local-c"]);
  const restored = failedPayloadToRow(failedRowToPayload(f.messages.value.pop()), []);
  f.messages.value.unshift(restored);
  f.timeline.mergeSyncedMessages([{ ...record(4), sendTime: time + 1 }]);
  expect(ids()).toEqual(["old", "m2", "m3", "local-c", "m4"]);
});

it("keeps a live message without a timestamp visible until sync supplies its position", () => {
  const f = fixture("APP-HARMONY");
  f.messages.value[0].sendTime = 100;
  f.handleImMessageReceived({ convId: "a", raw: record(2) });
  expect(f.messages.value.map((r: ImMsgRow) => r.msgId)).toEqual(["old", "m2"]);
  f.timeline.mergeSyncedMessages([{ ...record(2), sendTime: 80 }]);
  expect(f.messages.value.map((r: ImMsgRow) => r.sendTime)).toEqual([80, 100]);
});

it("keeps a new send below the visible exchange on a slow clock, including during a sync", () => {
  const f = fixture();
  const serverTime = Date.now() + 60_000;
  f.timeline.mergeSyncedMessages([
    { ...record(3701), sendTime: serverTime - 1 },
    { ...record(3619), sendTime: serverTime },
  ]);
  const draft = Object.assign(new ImMsgRow(), { msgId: "local", clientMsgId: "mine", local: true });
  f.timeline.appendOutgoingMessage(draft);
  f.timeline.mergeSyncedMessages([{ ...record(3620), sendTime: serverTime + 10 }]);
  expect(f.messages.value.map((row: ImMsgRow) => row.msgId)).toEqual(["old", "m3701", "m3619", "local", "m3620"]);
  expect(draft.status).toBe(0);
  expect(f.timeline.maxSeq()).toBe(3701);
});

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
  it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 重连后通知视频队列并保留原有补拉", platform => {
    const f = fixture(platform);
    f.timeline.silentSyncLatest = vi.fn();
    f.onConnectionState({ state: "disconnected" });
    expect(f.resumeVideoCoverRetries).not.toHaveBeenCalled();
    f.onConnectionState({ state: "open" });
    expect(f.resumeVideoCoverRetries).toHaveBeenCalledOnce();
    expect(f.timeline.silentSyncLatest).toHaveBeenCalledOnce();
  });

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
    f.messages.value.push(Object.assign(new ImMsgRow(), { msgId: "temp", clientMsgId: "client", local: true, status: 0 }));
    f.messages.value.push(Object.assign(new ImMsgRow(), { msgId: "pending", clientMsgId: "pending", local: true, status: 0 }));
    f.handleImMessagesSynced({ records: [
      { ...record(2), senderId: "peer", clientMsgId: "client" },
      { ...record(3), senderId: "me", clientMsgId: "client" },
    ] });
    expect(f.messages.value.map((m: any) => m.msgId)).toEqual(["old", "m2", "m3", "pending"]);
  });

  it("coalesces a live echo, a reply and late HTTP confirmation without reviving the sending bubble", () => {
    const f = fixture();
    const pending = Object.assign(new ImMsgRow(), {
      msgId: "local-a", local: true, status: 0, clientMsgId: "a", anchorSeq: 1, sendTime: 10,
    });
    f.messages.value.push(pending);
    const accepted = { ...record(2), clientMsgId: "a", senderId: "me", sendTime: 11 };
    f.handleImMessageReceived({ convId: "a", raw: { ...accepted, bodyText: "edited", editTime: 15 } });
    f.handleImMessageReceived({ convId: "a", raw: { ...record(3), clientMsgId: "a", senderId: "peer", sendTime: 12 } });
    const ids = () => f.messages.value.map((row: ImMsgRow) => row.msgId);
    expect(ids()).toEqual(["old", "m2", "m3"]);
    const Outbox = loadUtsClass("pages/message/components/chat-view-model/outbox.uts", "ChatOutbox", {
      ...chatTimelineImports, UTSJSONObject: class {}, EVENT_TYPE: {}, eventBus: { emit: vi.fn() },
      removeFailedSend: vi.fn(),
    });
    const outbox = new Outbox({ value: "a" }, f.messages);
    outbox.markRowFailed("a");
    expect(f.messages.value[1].status).toBe(1);
    outbox.replaceByClientMsgId(Object.assign(new ImMsgRow(), accepted, { local: true }));
    expect(ids()).toEqual(["old", "m2", "m3"]);
    expect(f.messages.value[1]).toMatchObject({ status: 1, bodyText: "edited" });
  });
});

it.each(["echo", "sync"])("keeps the outgoing video preview when %s arrives before the HTTP response", source => {
  const f = fixture("APP-ANDROID");
  const draft = Object.assign(new ImMsgRow(), {
    msgId: "local-video", clientMsgId: "video", senderId: "me", local: true, status: 0,
    videoUrl: "/tmp/video.mp4", videoLocalSource: "/tmp/video.mp4",
    videoCoverUrl: "/tmp/poster.jpg", videoAspect: 9 / 16,
  });
  f.messages.value = [draft];
  const confirmed = {
    ...record(2), senderId: "me", clientMsgId: "video", msgType: "video", videoUrl: "/remote/video.mp4",
    videoLocalSource: "", videoCoverUrl: "", videoAspect: 0, videoDuration: 0,
  };
  if (source === "echo") f.timeline.insertTimelineMessage(Object.assign(new ImMsgRow(), confirmed), false);
  else f.timeline.mergeSyncedMessages([confirmed]);
  expect(f.messages.value).toHaveLength(1);
  expect(f.messages.value[0]).toMatchObject({
    msgId: confirmed.msgId, videoUrl: confirmed.videoUrl,
    videoCoverUrl: draft.videoCoverUrl, videoLocalSource: draft.videoLocalSource, videoAspect: draft.videoAspect,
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
