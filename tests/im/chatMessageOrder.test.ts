import { expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";
import { chatOrder, chatTimelineImports } from "./chatTimelineHarness";

it("keeps a pending question before its reply and the next send when confirmations arrive in reverse", () => {
  const rows = { value: [
    Object.assign(new ImMsgRow(), { msgId: "old", seq: 10, sendTime: 10 }),
    Object.assign(new ImMsgRow(), { msgId: "local-a", clientMsgId: "a", local: true, anchorSeq: 10, status: 0, sendTime: 11 }),
  ] };
  const ids = () => rows.value.map(row => row.msgId);
  const reply = Object.assign(new ImMsgRow(), { msgId: "reply-a", seq: 12, sendTime: 12 });
  rows.value.splice(chatOrder.chatInsertIndex(rows.value, reply), 0, reply);
  expect(ids()).toEqual(["old", "local-a", "reply-a"]);
  rows.value.push(Object.assign(new ImMsgRow(), {
    msgId: "local-b", clientMsgId: "b", local: true, anchorSeq: 12, status: 0, sendTime: 13,
  }));
  const initial = rows.value;
  const removed = vi.fn();
  const Outbox = loadUtsClass("pages/message/components/chat-view-model/outbox.uts", "ChatOutbox", {
    UTSJSONObject: class {}, EVENT_TYPE: { ImMessageSent: "sent" }, eventBus: { emit: vi.fn() },
    removeFailedSend: removed, ...chatOrder,
  });
  const outbox = new Outbox({ value: "group" }, rows);
  outbox.replaceByClientMsgId(Object.assign(new ImMsgRow(), { msgId: "b", clientMsgId: "b", seq: 13, sendTime: 13 }));
  expect(ids()).toEqual(["old", "local-a", "reply-a", "b"]);
  expect(rows.value).not.toBe(initial);
  outbox.replaceByClientMsgId(Object.assign(new ImMsgRow(), { msgId: "a", clientMsgId: "a", seq: 11, sendTime: 11 }));
  expect(ids()).toEqual(["old", "a", "reply-a", "b"]);
  expect(removed).toHaveBeenCalledTimes(2);
});

it("updates a reopened chat when a media send settles on the previous page", () => {
  const listeners: Array<(payload: unknown) => void> = [];
  const eventBus = {
    emit(eventName: string, payload: unknown) {
      if (eventName == "media_settled") listeners.forEach((listener) => listener(payload));
    },
    on(_eventName: string, listener: (payload: unknown) => void) {
      listeners.push(listener);
    },
  };
  const Outbox = loadUtsClass("pages/message/components/chat-view-model/outbox.uts", "ChatOutbox", {
    UTSJSONObject: class {},
    EVENT_TYPE: { ImMessageSent: "sent", ImMediaSendSettled: "media_settled" },
    eventBus,
    removeFailedSend: vi.fn(),
    ...chatOrder,
    readString: (value: Record<string, unknown>, key: string) => String(value[key] ?? ""),
    readBool: (value: Record<string, unknown>, key: string) => value[key] === true,
  });
  const staleRows = { value: [] as ImMsgRow[] };
  const reopenedRows = {
    value: [Object.assign(new ImMsgRow(), {
      msgId: "local-image", clientMsgId: "image-1", local: true, status: 2, sendTime: 1,
    })],
  };
  const staleOutbox = new Outbox({ value: "42" }, staleRows);
  const reopenedOutbox = new Outbox({ value: "42" }, reopenedRows);
  eventBus.on("media_settled", (payload) => reopenedOutbox.applyMediaSettlement(payload as any, []));
  const confirmed = Object.assign(new ImMsgRow(), {
    msgId: "server-image", clientMsgId: "image-1", seq: 11, status: 1, sendTime: 1,
  });

  staleOutbox.beginMediaSend("image-1");
  staleOutbox.replaceByClientMsgId(confirmed, true);

  expect(reopenedRows.value).toHaveLength(1);
  expect(reopenedRows.value[0]).toMatchObject({ msgId: "server-image", status: 1 });
});

it("places a late older reply after a failed send and before a newer pending send", () => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
  }, "APP-HARMONY");
  const timeline = new Timeline({ session: { isChatActive: () => false, convId: { value: "a" } } });
  timeline.scheduleJumpLatestCheck = vi.fn();
  timeline.reportReadAuto = vi.fn();
  timeline.messages.value = [
    Object.assign(new ImMsgRow(), { msgId: "old", seq: 10, sendTime: 10 }),
    Object.assign(new ImMsgRow(), { msgId: "failed", local: true, status: 2, anchorSeq: 10, seq: 0, sendTime: 11 }),
    Object.assign(new ImMsgRow(), { msgId: "pending", local: true, status: 0, anchorSeq: 10, seq: 0, sendTime: 13 }),
  ];
  timeline.insertTimelineMessage(Object.assign(new ImMsgRow(), { msgId: "new", seq: 11, sendTime: 12 }), false);
  expect(timeline.messages.value.map((row: ImMsgRow) => row.msgId)).toEqual(["old", "failed", "new", "pending"]);
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS", "H5"])(
  "keeps a later send below older messages from a higher sequence segment on %s",
  platform => {
    const record = loadUtsClass("pages/message/components/chat-view-model/message-record.uts",
      "({ buildConfirmedRow, chatInsertIndex, removeConfirmedPlaceholder })", { ImMsgRow }, platform);
    const Outbox = loadUtsClass("pages/message/components/chat-view-model/outbox.uts", "ChatOutbox", {
      carrySentVideoPreview: chatOrder.carrySentVideoPreview, ...record, UTSJSONObject: class {}, EVENT_TYPE: { ImMessageSent: "sent" },
      eventBus: { emit: vi.fn() }, removeFailedSend: vi.fn(),
    }, platform);
    const draft = Object.assign(new ImMsgRow(), {
      msgId: "local-me", clientMsgId: "me", local: true, status: 0, sendTime: 300,
      msgType: "image", imageUrl: "/local/photo.jpg",
    });
    const rows = [
      Object.assign(new ImMsgRow(), { msgId: "first", seq: 3619, sendTime: 100 }),
      Object.assign(new ImMsgRow(), { msgId: "old", seq: 3701, sendTime: 200 }),
      draft,
    ];
    const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
      ...chatTimelineImports, createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
      setTimeout: vi.fn(() => 1),
    }, platform);
    const timeline = new Timeline({
      session: { isChatActive: () => true, isGroupLike: { value: false } },
      presentation: { isMine: (row: ImMsgRow) => row.local, dividerTimeOf: () => "" },
      media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
      gestures: { cancelChatRowPress: vi.fn() },
    });
    timeline.messages.value = rows;
    const outbox = new Outbox({ value: "group" }, timeline.messages);
    const rendered = () => {
      timeline.putChatAnchorInWindow("chat-bottom");
      return timeline.chatRows.value.entries;
    };
    const pending = rendered();
    expect(pending.map(entry => entry.message?.msgId)).toEqual(["first", "old", "local-me"]);
    outbox.replaceByClientMsgId(record.buildConfirmedRow({ msgId: "new", seq: 3620, sendTime: 301 }, draft));
    const confirmed = rendered();
    expect(confirmed.map(entry => entry.message?.msgId)).toEqual(["first", "old", "new"]);
    expect(confirmed.at(-1)?.key).toBe(pending.at(-1)?.key);
  },
);
