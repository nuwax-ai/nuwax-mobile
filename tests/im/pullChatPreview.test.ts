import { expect, it, vi } from "vitest";
import { chatInlineEnd } from "../../pages/message/components/chat-view-model/message-rich-text.uts";
import { loadUtsClass } from "./runtimeHarness";
import { IMAGE_AVATAR_WIDTH, imageWidthVariant } from "../../utils/im/imageWidthVariant.uts";

function fixture(coldId: string | null = null) {
  let session = "a";
  const readChatSnapshot = vi.fn();
  const resolved = new Map<string, string>();
  const paths = new Map<string, string>();
  const peekLocalChatAvatar = vi.fn((url: string) => paths.get(url) ?? "");
  const me = { userId: "self", displayName: "用户", avatar: "" };
  const cache = loadUtsClass("utils/im/imChatCache.uts",
    "({peekPullChatRecords, getCachedChatRecords, setCachedChatRecords, invalidateCachedChatRecords, rememberReceivedChatRecord})",
    { getImSessionStamp: () => session, readChatSnapshot }, "APP-HARMONY");
  const preview = loadUtsClass("pages/message/components/pull-chat-preview.uts", "pullChatPreview", {
    chatInlineEnd, peekPullChatRecords: cache.peekPullChatRecords,
    getCachedMyInfo: () => coldId == null ? me : null,
    getMyUserIdSync: () => coldId ?? "",
    currentListAvatars: () => ({ resolved }), peekLocalChatAvatar, imageWidthVariant, IMAGE_AVATAR_WIDTH,
    isLocalAvatarPath: loadUtsClass("utils/im/useAvatarFallback.uts", "isLocalAvatarPath", {}),
    isBundledStaticPath: (url: string) => url.startsWith("/static/"), isRemoteSvgUrl: (url: string) => url.endsWith(".svg"),
    ...loadUtsClass("utils/im/defaultAvatar.uts", "({defaultAvatarInitial, defaultAvatarTone})", {}),
  }, "APP-HARMONY");
  return { cache, preview, readChatSnapshot, resolved, paths, me, peekLocalChatAvatar, switchAccount() { session = "b"; } };
}

const target = { convId: "c", lastMsgSeq: 7, lastMsgDigest: "会话的最新摘要" };
function message(seq: number) {
  return { convId: "c", seq, msgId: String(seq), senderId: seq % 2 ? "assistant" : "self",
    senderName: "智能体", msgType: "text", body: { text: "消息" + seq } };
}

it("按序号还原末屏及多行正文，保留原始缓存顺序且不携带媒体地址", () => {
  const { cache, preview } = fixture();
  const page = [message(5), message(1), { ...message(7), msgType: "video", digest: "[视频]", body: { url: "private" } },
    message(3), { ...message(6), msgType: "rich_text", body: { text: "字".repeat(500) } }, message(4), message(2)];
  cache.setCachedChatRecords("c", page);
  const rows = preview("c", target);
  expect(rows.slice(-4)).toMatchObject([
    { text: "消息4", mine: true, initial: "用" }, { text: "消息5", mine: false, initial: "智" },
    { text: "字".repeat(500), mine: true }, { text: "[视频]", mine: false },
  ]);
  expect(JSON.stringify(rows)).not.toContain("private");
  expect(cache.getCachedChatRecords("c").map((r: any) => r.seq)).toEqual([5, 1, 7, 3, 6, 4, 2]);
});

it("连续短消息保留一屏，长文与正式气泡使用相同换行及字符截断边界", () => {
  const { preview, cache } = fixture();
  const page = Array.from({ length: 40 }, (_, i) => message(i + 1));
  page[38].body.text = "段落\n".repeat(14);
  page[39].body.text = "字".repeat(639) + "😃尾";
  cache.setCachedChatRecords("c", page);
  const rows = preview("c", target);
  expect(rows).toHaveLength(12);
  expect(rows[0].text).toBe("消息29");
  expect(rows[10].text).toBe("段落\n".repeat(11) + "段落…");
  expect(rows[11].text).toBe("字".repeat(639) + "…");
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

it("下拉时对端借用列表本地图，本人同步取 192 缓存，重复行只查一次", () => {
  const f = fixture();
  const agent = { ...target, convType: 1, peerUserId: "assistant", avatarUrl: "/api/user/avatar/1/agent" };
  f.me.avatar = "/api/f/s3/user.jpg";
  f.resolved.set(agent.avatarUrl, "file:///data/agent.jpg");
  f.paths.set(f.me.avatar + "?w=192", "/data/user.jpg");
  f.cache.setCachedChatRecords("c", [4, 5, 6, 7].map(message));
  const rows = f.preview("c", agent);
  expect(rows.map((row: any) => row.avatarPath)).toEqual([
    "/data/user.jpg", "file:///data/agent.jpg", "/data/user.jpg", "file:///data/agent.jpg",
  ]);
  expect(f.peekLocalChatAvatar).toHaveBeenCalledExactlyOnceWith(f.me.avatar + "?w=192", "c");
  expect(JSON.stringify(rows)).not.toContain("/api/");
  expect(f.readChatSnapshot).not.toHaveBeenCalled();
});

it("未命中的发送者头像只留位置，不把远程地址或群头像带进手势预览", () => {
  const f = fixture();
  const raw = "/api/user/avatar/1/snapshot";
  f.resolved.set(raw, "https://example.org/remote.jpg");
  f.cache.setCachedChatRecords("c", [
    { ...message(5), senderAvatar: raw }, { ...message(6), senderAvatar: "/static/me.jpg" }, message(7),
  ]);
  const rows = f.preview("c", { ...target, convType: 2, peerUserId: "assistant", avatarUrl: "/static/group.jpg" });
  expect(rows).toMatchObject([
    { avatarPath: "", pendingAvatar: true }, { avatarPath: "/static/me.jpg", pendingAvatar: false },
    { avatarPath: "", pendingAvatar: false, initial: "智" },
  ]);
  expect(JSON.stringify(rows)).not.toMatch(/snapshot|remote\.jpg|group\.jpg/);
});

it("下拉预览在个人资料未加载时用当前登录 ID 对齐正文，空 ID 不归为本人", () => {
  const f = fixture("self");
  f.cache.setCachedChatRecords("c", [message(5), message(6)]);
  expect(f.preview("c", null).map(row => row.mine)).toEqual([false, true]);
  const unknown = fixture("");
  unknown.cache.setCachedChatRecords("c", [{ ...message(6), senderId: "" }]);
  expect(unknown.preview("c", null)[0].mine).toBe(false);
});
