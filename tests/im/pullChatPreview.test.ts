import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function fixture() {
  let session = "a";
  const readChatSnapshot = vi.fn();
  const cache = loadUtsClass("utils/im/imChatCache.uts",
    "({peekPullChatRecords, getCachedChatRecords, setCachedChatRecords, invalidateCachedChatRecords, rememberReceivedChatRecord})",
    { getImSessionStamp: () => session, readChatSnapshot }, "APP-HARMONY");
  const preview = loadUtsClass("pages/message/components/pull-chat-preview.uts", "pullChatPreview", {
    peekPullChatRecords: cache.peekPullChatRecords,
    getCachedMyInfo: () => ({ userId: "self", displayName: "用户" }),
    ...loadUtsClass("utils/im/defaultAvatar.uts", "({defaultAvatarInitial, defaultAvatarTone})", {}),
  }, "APP-HARMONY");
  return { cache, preview, readChatSnapshot, switchAccount() { session = "b"; } };
}

const target = { convId: "c", lastMsgSeq: 7, lastMsgDigest: "会话的最新摘要" };
function message(seq: number) {
  return { convId: "c", seq, msgId: String(seq), senderId: seq % 2 ? "assistant" : "self",
    senderName: "智能体", msgType: "text", body: { text: "消息" + seq } };
}

it("只展示最近四条，按序号还原对话，保留原始缓存顺序且不携带媒体地址", () => {
  const { cache, preview } = fixture();
  const page = [message(5), message(1), { ...message(7), msgType: "video", digest: "[视频]", body: { url: "private" } },
    message(3), { ...message(6), msgType: "rich_text", body: { text: "字".repeat(500) } }, message(4), message(2)];
  cache.setCachedChatRecords("c", page);
  const rows = preview("c", target);
  expect(rows).toMatchObject([
    { text: "消息4", mine: true, initial: "用" }, { text: "消息5", mine: false, initial: "智" },
    { text: "字".repeat(120), mine: true }, { text: "[视频]", mine: false },
  ]);
  expect(JSON.stringify(rows)).not.toContain("private");
  expect(cache.getCachedChatRecords("c").map((r: any) => r.seq)).toEqual([5, 1, 7, 3, 6, 4, 2]);
});

it("冷启动和新消息先到列表时用当前会话摘要，不读盘，不串目标或账号", () => {
  const f = fixture();
  expect(f.preview("c", target)).toMatchObject([{ text: target.lastMsgDigest, initial: "" }]);
  expect(f.preview("other", target)).toEqual([]);
  f.cache.setCachedChatRecords("c", [message(6)]);
  expect(f.preview("c", target).map((r: any) => r.text)).toEqual(["消息6", target.lastMsgDigest]);
  for (const seq of [6, 7, 7]) f.cache.rememberReceivedChatRecord({ ...message(seq), sendTime: 100 });
  expect(f.preview("c", target).map((r: any) => r.text)).toEqual(["消息6", "消息7"]);
  f.switchAccount();
  expect(f.preview("c", null)).toEqual([]);
  expect(f.readChatSnapshot).not.toHaveBeenCalled();
});

it("撤回、不可见内容和失效快照不会进入预览", () => {
  const { preview, cache } = fixture();
  cache.setCachedChatRecords("c", [message(4), { ...message(5), msgStatus: 2 },
    { ...message(6), convId: "other" }, { ...message(7), body: null, digest: "已屏蔽" }]);
  expect(preview("c", target)).toMatchObject([{ text: "消息4" }]);
  cache.invalidateCachedChatRecords("c");
  expect(preview("c", target)).toEqual([]);
});
