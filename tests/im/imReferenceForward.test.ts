import { expect, it, vi } from "vitest";
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => "s" }));
vi.mock("@/utils/system", () => ({ navigateToPageOnce: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: vi.fn() }));
vi.mock("@/utils/im/currentUserId", () => ({ resolveMyUserId: () => "", ensureMyUserIdReady: async () => "" }));
import { ImForwardItem, ImForwardSession, isValidImForwardTargets } from "@/utils/im/imForwardSession";
import { parseImTaskLinks } from "@/utils/im/imTaskCard";

it.each(["vote", "schedule"])("%s 活引用只允许单条转发到来源会话", (type) => {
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

it("待办引用在转发页也不能发送，包括混入多选时", () => {
  const s = new ImForwardSession();
  const todo = new ImForwardItem(); todo.msgType = "todo";
  const text = new ImForwardItem(); text.msgType = "text";
  s.sourceConvId = "10"; s.lockedConvId = "10"; s.items = [todo];
  expect(isValidImForwardTargets(s, ["10"])).toBe(false);
  s.lockedConvId = ""; s.items = [text, todo]; s.mode = "merge";
  expect(isValidImForwardTargets(s, ["10"])).toBe(false);
});

it("引用卡只能单条转发，撤回或未确认时不能转发", async () => {
  const { loadUtsClass } = await import("./runtimeHarness");
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (read: () => unknown) => ({ get value() { return read(); } }),
    parseImTaskLinks,
  }, "APP-ANDROID");
  const actions = new Actions({ presentation: { isConfirmedRow: () => true } });
  const row = { msgType: "vote", bodyText: "", dataCard: { dataId: "5", kind: "vote" }, revoked: false, status: 1, sendTime: 123 };
  expect(actions.canForwardSingle(row)).toBe(true);
  expect(actions.canForwardMsg(row)).toBe(false);
  expect(actions.canForwardSingle({ ...row, revoked: true })).toBe(false);
  expect(actions.canForwardSingle({ ...row, status: 0 })).toBe(false);
  expect(actions.canForwardSingle({ ...row, msgType: "todo" })).toBe(false);
  expect(actions.canForwardMsg({ ...row, msgType: "todo" })).toBe(false);
  expect(actions.canForwardSingle({ ...row, msgType: "card", cardKind: "todo" })).toBe(false);
});

it("任务链接消息不允许单条或多选转发，普通文本仍可转发", async () => {
  const { loadUtsClass } = await import("./runtimeHarness");
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (read: () => unknown) => ({ get value() { return read(); } }), parseImTaskLinks,
  }, "APP-ANDROID");
  const actions = new Actions({ presentation: { isConfirmedRow: () => true } });
  const row = { msgType: "text", bodyText: "https://example.com/home/chat/12/34", revoked: false, status: 1, sendTime: 123 };
  for (const candidate of [row, { ...row, msgType: "rich_text", bodyText: "/app/chat/34/12" }, { ...row, bodyText: "/home/chat/12/34 /home/chat/13/34" }]) {
    expect(actions.canForwardSingle(candidate)).toBe(false);
    expect(actions.canForwardMsg(candidate)).toBe(false);
  }
  expect(actions.canForwardSingle({ ...row, bodyText: "普通消息" })).toBe(true);
  expect(actions.canForwardMsg({ ...row, bodyText: "普通消息" })).toBe(true);
});
