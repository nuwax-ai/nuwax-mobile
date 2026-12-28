import { expect, it } from "vitest";
import { ImMsgAtt, ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";

const decode = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "decodeMessageRecord", {
  ImMsgRow, ImMsgAtt, classifyKind: () => "file", isValidKind: () => false,
  applyChatRichText: () => {}, parseAgentStatusDetail: () => [], aggregateAgentStatus: () => ({ has: false }),
});
it("保留链接正文、附件及结构化段序标记", () => {
  const body = { text: "/home/chat/123/456", attachments: [{ url: "https://example.com/report.pdf", fileName: "report.pdf" }] };
  const plain = decode({ msgType: "rich_text", body }, [], () => "");
  expect(plain.bodyText).toBe(body.text);
  expect(plain.linkAtts).toHaveLength(1);
  expect(plain.hasOrderedSegments).toBe(false);
  const ordered = decode({ msgType: "rich_text", body: { ...body, segments: [{ type: "image", attachment: 0 }] } }, [], () => "");
  expect(ordered.hasOrderedSegments).toBe(true);
  expect(ordered.linkAtts).toHaveLength(1);
});
