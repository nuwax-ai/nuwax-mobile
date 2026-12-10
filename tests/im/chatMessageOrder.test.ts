import { expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { chatTimelineImports, loadUtsClass } from "./runtimeHarness";

it("keeps confirmed and pending messages in sequence order when confirmations arrive out of order", () => {
  const { msgRowPosKey } = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "({ msgRowPosKey })", {});
  const rows = { value: [
    Object.assign(new ImMsgRow(), { msgId: "old", seq: 10, sendTime: 10 }),
    Object.assign(new ImMsgRow(), { msgId: "local-a", clientMsgId: "a", local: true, seq: 0, status: 0, sendTime: 11 }),
    Object.assign(new ImMsgRow(), { msgId: "local-b", clientMsgId: "b", local: true, seq: 0, status: 0, sendTime: 12 }),
  ] };
  const initial = rows.value;
  const removed = vi.fn();
  const Outbox = loadUtsClass("pages/message/components/chat-view-model/outbox.uts", "ChatOutbox", {
    UTSJSONObject: class {}, EVENT_TYPE: { ImMessageSent: "sent" }, eventBus: { emit: vi.fn() },
    removeFailedSend: removed, msgRowPosKey,
  });
  const outbox = new Outbox({ value: "group" }, rows);
  outbox.replaceByClientMsgId(Object.assign(new ImMsgRow(), { msgId: "b", clientMsgId: "b", seq: 12, sendTime: 12 }));
  expect(rows.value.map((row: ImMsgRow) => row.msgId)).toEqual(["old", "b", "local-a"]);
  expect(rows.value).not.toBe(initial);
  outbox.replaceByClientMsgId(Object.assign(new ImMsgRow(), { msgId: "a", clientMsgId: "a", seq: 11, sendTime: 11 }));
  expect(rows.value.map((row: ImMsgRow) => row.msgId)).toEqual(["old", "a", "b"]);
  expect(removed).toHaveBeenCalledTimes(2);
});

it("places incoming messages after failed anchored sends and before pending sends", () => {
  const { msgRowPosKey } = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "({ msgRowPosKey })", {});
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, msgRowPosKey, createListDiagnosticPerformance: () => ({}),
  }, "APP-HARMONY");
  const timeline = new Timeline({ session: { isChatActive: () => false } });
  timeline.scheduleJumpLatestCheck = vi.fn();
  timeline.reportReadAuto = vi.fn();
  timeline.messages.value = [
    Object.assign(new ImMsgRow(), { msgId: "old", seq: 10, sendTime: 10 }),
    Object.assign(new ImMsgRow(), { msgId: "failed", local: true, status: 2, anchorSeq: 10, seq: 0, sendTime: 11 }),
    Object.assign(new ImMsgRow(), { msgId: "pending", local: true, status: 0, seq: 0, sendTime: 13 }),
  ];
  timeline.insertMessageBySeq(Object.assign(new ImMsgRow(), { msgId: "new", seq: 11, sendTime: 12 }), false);
  expect(timeline.messages.value.map((row: ImMsgRow) => row.msgId)).toEqual(["old", "failed", "new", "pending"]);
});
