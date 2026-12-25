import { afterEach, describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const base = "pages/message/components/";
const item = (convId: string, seq = 12) => ({ convId, seq, msgId: String(seq), body: {} });
const page = (id: string, seq = 12) => ({ code: "0000", records: [item(id, seq)], hasMore: true });
const row = (convId: string, convType = 1) => ({ convId, convType, tag: "", peerAgentId: 0, lastMsgSeq: 12 });

function fixture(platform = "APP-ANDROID") {
  let stamp = "a", version = 0, visible = true, idle = true;
  const rows = [row("system"), { ...row("bot"), peerAgentId: 7 }, row("group", 2), row("direct"), row("third")];
  const cache = new Map<string, ReturnType<typeof item>[]>();
  const network = vi.fn(async (id: string) => page(id));
  const invalidate = vi.fn();
  const scope = {
    SUCCESS_CODE: "0000", CHAT_ENTRY_PAGE_SIZE: 40, getImSessionStamp: () => stamp, chatDeleteVersion: () => version,
    apiImMessages: network, apiResCode: (p: any) => p.code, apiResData: (p: any) => p,
    readNumber: (r: any, k: string) => r[k], readBool: (r: any, k: string) => r[k],
    getCachedChatRecords: (id: string) => cache.get(id) ?? null,
    setCachedChatRecords: (id: string, records: any) => cache.set(id, records),
    invalidateCachedChatRecords: invalidate, invalidateCachedConvMembers: vi.fn(),
  };
  const ChatHistorySource = loadUtsClass(base + "chat-view-runtime/chat-history-source.uts", "ChatHistorySource", scope, platform);
  const media = vi.fn(async (url: string) => "/local/" + url);
  const close = vi.fn(), release = vi.fn(), cover = vi.fn(), vote = vi.fn(() => ({ release }));
  const ChatListPreload = loadUtsClass(base + "chat-list-preload.uts", "ChatListPreload", {
    ...scope, ChatHistorySource, getLocalMediaCacheRevision: () => 0, isVoipAudioOccupied: () => false,
    isSystemConv: (r: any) => r.convId === "system", recordDiagnosticMeasurements: vi.fn(),
    getApiBaseUrl: () => "", localMediaResourceKey: (url: string) => url.startsWith("/") ? url : "",
    decodeMessageRecord: (r: any) => ({
      senderAvatar: "/avatar", videoUrl: "/video", imageUrl: "/image", imageAtts: [{ url: "/image" }, { url: "/att" }, { url: "/extra" }],
      dataCard: { kind: "vote", dataId: "vote" }, ...r.body,
    }),
    IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192, imageWidthVariant: (u: string, w: number) => u + "?w=" + w,
    resolveCachedDisplayImageUrl: media, peekLocalVideoCover: (_u: string, id: string) => id === "group" ? "/local" : "",
    ChatVideoRangeServer: class { close = close; }, loadVideoCover: cover, acquireImVoteCard: vote,
  }, platform);
  const preload = new ChatListPreload();
  const schedule = () => preload.schedule(() => rows, () => visible, () => idle);
  return { rows, cache, network, media, close, release, cover, vote, invalidate, preload, schedule,
    source: new ChatHistorySource(), change: () => { stamp = "b"; }, revoke: () => { version++; },
    hide: () => { visible = false; }, scroll: (moving: boolean) => { idle = !moving; } };
}

afterEach(() => vi.useRealTimers());

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 列表预拉", platform => {
  it("停稳后只准备前两个普通会话，优先取消息，复用缓存，限制图片和视频取帧", async () => {
    vi.useFakeTimers();
    const s = fixture(platform);
    s.cache.set("direct", [item("direct")]);
    s.scroll(true);
    s.schedule(); s.schedule();
    await vi.advanceTimersByTimeAsync(700);
    expect(s.network).not.toHaveBeenCalled();
    s.scroll(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(s.network.mock.calls).toEqual([["group", 0, 40]]);
    expect(s.cache.get("group")).toEqual(page("group").records);
    expect(s.media.mock.calls.map(call => call[0])).toEqual(Array(2).fill(["/image?w=448", "/att?w=448", "/avatar?w=192"]).flat());
    expect(s.cover).toHaveBeenCalledOnce();
    expect(s.close).toHaveBeenCalledOnce();
    expect(s.vote).toHaveBeenCalledOnce();
    s.schedule();
    await vi.advanceTimersByTimeAsync(600);
    expect(s.media).toHaveBeenCalledTimes(6);
    s.preload.stop();
    expect(s.release).toHaveBeenCalledOnce();
  });

  it("进入聊天时复用在途首拉，列表停止后不再写入或启动第二个会话", async () => {
    vi.useFakeTimers();
    const s = fixture(platform);
    let done!: (value: ReturnType<typeof page>) => void;
    s.network.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
    s.schedule();
    await vi.advanceTimersByTimeAsync(550);
    s.preload.stop();
    const result = s.source.readPage("group", 0, 0, () => true, vi.fn());
    done(page("group"));
    expect(await result).toEqual(page("group"));
    expect(s.network).toHaveBeenCalledOnce();
    expect(s.cache.size).toBe(0);
    expect(s.media).not.toHaveBeenCalled();
  });
});

it.each(["change", "revoke", "hide", "updated", "wrongConversation", "denied"] as const)("丢弃失效响应 %s", async reason => {
  vi.useFakeTimers();
  const s = fixture();
  s.rows.length = 3;
  s.network.mockImplementationOnce(async () => {
    if (reason === "updated") s.rows[2].lastMsgSeq++;
    else if (reason === "wrongConversation") return page("other");
    else if (reason === "denied") return { ...page("group"), code: "403" };
    else s[reason]();
    return page("group");
  });
  s.schedule();
  await vi.advanceTimersByTimeAsync(600);
  expect(s.network).toHaveBeenCalledOnce();
  expect(s.invalidate).toHaveBeenCalledTimes(reason === "denied" ? 1 : 0);
  expect(s.cache.size).toBe(0);
  expect(s.media).not.toHaveBeenCalled();
});

it("列表在途请求断网时，点进会话仍能走正常首拉", async () => {
  vi.useFakeTimers();
  const s = fixture();
  let fail!: () => void;
  s.network.mockImplementationOnce(() => new Promise((_resolve, reject) => {
    fail = () => reject(new Error("offline"));
  }));
  s.schedule();
  await vi.advanceTimersByTimeAsync(510);
  s.preload.stop();
  const read = s.source.readPage("group", 0, 0, () => true, vi.fn());
  fail();
  expect(await read).toEqual(page("group"));
  expect(s.network).toHaveBeenCalledTimes(2);
  expect(s.cache.size).toBe(0);
});

it("列表序号前进时重新预拉，落后的服务端结果不覆盖已有快照", async () => {
  vi.useFakeTimers();
  const s = fixture();
  s.rows.length = 3;
  s.cache.set("group", [item("group", 12)]);
  s.schedule();
  await vi.advanceTimersByTimeAsync(600);
  expect(s.network).not.toHaveBeenCalled();
  s.rows[2].lastMsgSeq = 14;
  s.network.mockResolvedValueOnce(page("group", 11));
  s.schedule();
  await vi.advanceTimersByTimeAsync(600);
  expect(s.network).toHaveBeenCalledOnce();
  expect(s.cache.get("group")![0].seq).toBe(12);
  s.network.mockResolvedValueOnce(page("group", 14));
  s.schedule();
  await vi.advanceTimersByTimeAsync(600);
  expect(s.network).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(11000);
  s.schedule();
  await vi.advanceTimersByTimeAsync(600);
  expect(s.cache.get("group")![0].seq).toBe(14);
});
