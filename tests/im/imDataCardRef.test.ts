import { expect, it } from "vitest";
import { parseImDataCardRef } from "@/utils/im/imDataCardRef";

it("按 PC 消息契约识别引用，拒绝畸形和未知卡种并保留长 ID", () => {
  expect(parseImDataCardRef("vote", { dataId: " 1931463741537304579 " })).toMatchObject({ kind: "vote", dataId: "1931463741537304579" });
  expect(parseImDataCardRef("schedule", { cardType: "TODO", dataId: "7" })).toMatchObject({ kind: "todo", dataId: "7" });
  for (const [wire, body] of [["vote", { cardType: "other", dataId: "1" }], ["todo", { cardType: "vote", dataId: "1" }], ["vote", { dataId: 1 }], ["card", { dataId: "1" }], ["todo", null]] as const) {
    expect(parseImDataCardRef(wire, body)).toBeNull();
  }
});

it("群聊与私聊通过共同解码入口读取投票引用，异常引用保留摘要", async () => {
  const { loadUtsClass } = await import("./runtimeHarness");
  const { ImMsgRow } = await import("@/pages/message/components/chat-view-model/message-types.uts");
  const decode = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "decodeMessageRecord", {
    ImMsgRow, parseImDataCardRef, applyChatRichText: () => {}, parseAgentStatusDetail: () => [],
    aggregateAgentStatus: () => ({ has: false }),
  });
  for (const convType of [1, 2]) {
    const row = decode({ convType, msgType: "vote", body: { cardType: "vote", dataId: "1931463741537304579" }, digest: "[投票]" }, [], () => "");
    expect(row.dataCard).toMatchObject({ kind: "vote", dataId: "1931463741537304579" });
  }
  const bad = decode({ msgType: "vote", body: { cardType: "unknown", dataId: "7" }, digest: "[投票]" }, [], () => "");
  expect(bad.dataCard).toBeNull();
  expect(bad.digest).toBe("[投票]");
});
