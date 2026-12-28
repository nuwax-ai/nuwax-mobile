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

it("发送投票保留 int64 精度和安全转义，拒绝错误标识", async () => {
  const { buildImVoteRefEnvelope } = await import("@/utils/im/imDataCardRef");
  const payload = buildImVoteRefEnvelope("1931463741537304579", "1931463741537304580", 'client"1', "device");
  expect(payload).toContain('"convId":1931463741537304579');
  expect(payload).toContain('"dataId":"1931463741537304580"');
  expect(JSON.parse(payload!).clientMsgId).toBe('client"1');
  expect(buildImVoteRefEnvelope("1,\"msgType\":\"text\"", "1", "c", "d")).toBeNull();
  expect(buildImVoteRefEnvelope("1", "9223372036854775808", "c", "d")).toBeNull();
});

it("发送待办引用只带 cardType 与 dataId，并保留会话雪花号", async () => {
  const { buildImTodoRefEnvelope } = await import("@/utils/im/imDataCardRef");
  const payload = buildImTodoRefEnvelope("238932773211996160", "3559", "client-1", "device-1");
  expect(payload).toContain('"convId":238932773211996160');
  expect(payload).toContain('"msgType":"todo"');
  expect(JSON.parse(payload!).body).toEqual({ cardType: "todo", dataId: "3559" });
  expect(payload).not.toContain('"kind":"todo"');
  expect(buildImTodoRefEnvelope("1", "0", "c", "d")).toBeNull();
});
