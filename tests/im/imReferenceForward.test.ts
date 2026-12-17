import { expect, it, vi } from "vitest";
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => "s" }));
import { ImForwardItem, ImForwardSession, isValidImForwardTargets } from "@/utils/im/imForwardSession";

it.each(["vote", "todo", "schedule"])("%s 活引用只允许单条转发到来源会话", (type) => {
  const s = new ImForwardSession();
  const item = new ImForwardItem(); item.msgType = type;
  s.sourceConvId = "10"; s.lockedConvId = "10"; s.items = [item];
  expect(isValidImForwardTargets(s, ["10"])).toBe(true);
  expect(isValidImForwardTargets(s, ["20"])).toBe(false);
  expect(isValidImForwardTargets(s, ["10", "20"])).toBe(false);
  s.lockedConvId = "";
  expect(isValidImForwardTargets(s, ["10"])).toBe(false);
  s.lockedConvId = "10"; s.mode = "merge";
  expect(isValidImForwardTargets(s, ["10"])).toBe(false);
});

it("引用卡只能单条转发，撤回或未确认时不能转发", async () => {
  const { loadUtsClass } = await import("./runtimeHarness");
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (read: () => unknown) => ({ get value() { return read(); } }),
  }, "APP-ANDROID");
  const actions = new Actions({ presentation: { isConfirmedRow: () => true } });
  const row = { msgType: "vote", dataCard: { dataId: "5", kind: "vote" }, revoked: false, status: 1, sendTime: 123 };
  expect(actions.canForwardSingle(row)).toBe(true);
  expect(actions.canForwardMsg(row)).toBe(false);
  expect(actions.canForwardSingle({ ...row, revoked: true })).toBe(false);
  expect(actions.canForwardSingle({ ...row, status: 0 })).toBe(false);
});
