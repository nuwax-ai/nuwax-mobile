import { expect, it, vi } from "vitest";
vi.mock("@/utils/i18n", () => ({ emptyI18nParams: () => ({}), t: () => "" }));
import { parseImCalendarCard } from "@/utils/im/imCalendarCard";

it("以实时 category 决定卡片并只允许需要确认的本人加入日程", () => {
  const data = { category: "WORK", title: " 评审 ", status: "ACTIVE", startTime: "2026-12-17T02:00:00Z", participants: [{ userId: "123", nickName: "小林", replyStatus: "NEED_ACTION" }] };
  expect(parseImCalendarCard(data, "123")).toMatchObject({ kind: "schedule", title: "评审", start: Date.parse(data.startTime), participants: ["小林"], canAccept: true });
  expect(parseImCalendarCard(data, "456").canAccept).toBe(false);
  expect(parseImCalendarCard({ ...data, status: "COMPLETED" }, "123").canAccept).toBe(false);
  expect(parseImCalendarCard({ ...data, category: "TODO", priority: 3 }, "123")).toMatchObject({ kind: "todo", priority: 3, canAccept: false });
});

it("共享解码器识别日程和待办引用，缺失引用时保留可读降级", async () => {
  const { loadUtsClass } = await import("./runtimeHarness");
  const { parseImDataCardRef } = await import("@/utils/im/imDataCardRef");
  const { ImMsgRow } = await import("@/pages/message/components/chat-view-model/message-types.uts");
  const decode = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "decodeMessageRecord", {
    ImMsgRow, parseImDataCardRef, applyChatRichText: () => {}, parseAgentStatusDetail: () => [],
    aggregateAgentStatus: () => ({ has: false }), t: (key: string) => key,
  });
  for (const wire of ["schedule", "todo"]) {
    for (const convType of [1, 2]) {
      const row = decode({ convType, msgType: wire, body: { dataId: "1931463741537304579" } }, [], () => "");
      expect(row.dataCard).toMatchObject({ kind: wire, dataId: "1931463741537304579" });
    }
    const bad = decode({ msgType: wire, body: {} }, [], () => "");
    expect(bad.dataCard).toBeNull();
    expect(bad.digest.length).toBeGreaterThan(0);
  }
});
