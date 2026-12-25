import { afterEach, describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const base = "pages/message/components/";
const item = (convId: string, seq = 12) => ({ convId, seq, msgId: String(seq), body: {} });
const page = (id: string, seq = 12) => ({ code: "0000", records: [item(id, seq)], hasMore: true });
const row = (convId: string, convType = 1) => ({ convId, convType, tag: "", peerAgentId: 0, lastMsgSeq: 12 });

function fixture(platform = "APP-ANDROID") {
  let stamp = "a", version = 0, visible = true, idle = true, busy = false;
  const pressure = { value: false };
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
  const { ChatListPreload, visibleChatRows } = loadUtsClass(base + "chat-list-preload.uts", "({ChatListPreload, visibleChatRows})", {
    hasPendingApiRequests: () => busy, chatForegroundPressure: pressure,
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
  const schedule = (top = 0, height = 680) => preload.schedule(() => visibleChatRows(rows, top, height, 68), () => visible, () => idle);
  return { rows, cache, pressure, setBusy: (value: boolean) => { busy = value; }, network, media, close, release, cover, vote, invalidate, preload, schedule,
    source: new ChatHistorySource(), change: () => { stamp = "b"; }, revoke: () => { version++; },
    hide: () => { visible = false; }, scroll: (moving: boolean) => { idle = !moving; } };
}

afterEach(() => vi.useRealTimers());

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 列表预拉", platform => {
  it("位于首屏的普通会话都准备详情，复用已有消息，媒体排在详情后", async () => {
    vi.useFakeTimers();
    const s = fixture(platform);
    s.cache.set("direct", [item("direct")]);
    s.scroll(true);
    s.schedule(); s.schedule();
    await vi.advanceTimersByTimeAsync(700);
    expect(s.network).not.toHaveBeenCalled();
    s.scroll(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(s.network.mock.calls).toEqual([["group", 0, 40, true]]);
    expect(s.media).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.network.mock.calls.map(call => call[0])).toEqual(["group", "third"]);
    expect(s.cache.get("group")).toEqual(page("group").records);
    expect(s.media.mock.calls.map(call => call[0])).toEqual(Array(3).fill(["/image?w=448", "/att?w=448", "/avatar?w=192"]).flat());
    expect(s.cover).toHaveBeenCalledTimes(2);
    expect(s.close).toHaveBeenCalledTimes(2);
    expect(s.vote).toHaveBeenCalledOnce();
    s.schedule();
    await vi.advanceTimersByTimeAsync(600);
    expect(s.media).toHaveBeenCalledTimes(9);
    s.preload.stop();
    expect(s.release).toHaveBeenCalledOnce();
  });

  it("按视口相交判断首尾半行，超过八行也覆盖，串行错峰且整屏共享媒体预算", async () => {
    vi.useFakeTimers();
    const s = fixture(platform);
    s.rows.splice(0, s.rows.length, ...Array.from({length: 13}, (_, i) => row(String(i), i % 2 + 1)));
    let inFlight = 0, peak = 0;
    const starts: number[] = [];
    s.network.mockImplementation(async id => {
      starts.push(Date.now());
      peak = Math.max(peak, ++inFlight);
      await new Promise(resolve => setTimeout(resolve, 400));
      inFlight--;
      return page(id);
    });
    s.schedule(69, 680);
    await vi.advanceTimersByTimeAsync(14000);
    expect(s.network.mock.calls.map(c => c[0])).toEqual(Array.from({length: 11}, (_, i) => String(i + 1)));
    expect(peak).toBe(1);
    expect(starts[1] - starts[0]).toBeGreaterThan(400);
    expect(starts[2] - starts[1]).toBeGreaterThan(starts[1] - starts[0]);
    expect(s.media).toHaveBeenCalledTimes(10);
    expect(s.cover).toHaveBeenCalledTimes(2);
    expect(s.vote).toHaveBeenCalledOnce();
  });

  it("普通群和团队群都参与，系统会话、重复行和零消息会话不发请求", async () => {
    vi.useFakeTimers();
    const s = fixture(platform);
    s.rows.splice(0, s.rows.length, row("space", 4), row("notice", 3), row("space", 4),
      { ...row("empty", 2), lastMsgSeq: 0 }, row("group", 2));
    s.schedule();
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.network.mock.calls.map(call => call[0])).toEqual(["space", "group"]);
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

it("普通接口忙时延后，批中有新请求时让出，滚动和内存压力期间不派发", async () => {
  vi.useFakeTimers();
  const s = fixture();
  s.setBusy(true);
  s.schedule();
  await vi.advanceTimersByTimeAsync(950);
  expect(s.network).not.toHaveBeenCalled();
  s.setBusy(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(s.network).toHaveBeenCalledOnce();
  s.setBusy(true);
  await vi.advanceTimersByTimeAsync(800);
  expect(s.network).toHaveBeenCalledOnce();
  s.scroll(true);
  s.setBusy(false);
  await vi.advanceTimersByTimeAsync(300);
  s.pressure.value = true;
  s.scroll(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(s.network).toHaveBeenCalledOnce();
  expect(s.media).not.toHaveBeenCalled();
});

it("预拉挂起不拖住前台，短暂等待后正常首拉，过期响应不覆盖", async () => {
  vi.useFakeTimers();
  const s = fixture();
  let done!: (value: ReturnType<typeof page>) => void;
  s.network.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  s.schedule();
  await vi.advanceTimersByTimeAsync(800);
  s.preload.stop();
  const result = s.source.readPage("group", 0, 0, () => true, vi.fn());
  await vi.advanceTimersByTimeAsync(301);
  expect(s.network.mock.calls).toEqual([["group", 0, 40, true], ["group", 0, 40]]);
  expect(await result).toEqual(page("group"));
  done(page("group"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(s.cache.size).toBe(0);
  expect(s.media).not.toHaveBeenCalled();
});

it("接口持续繁忙时放弃本轮，无排队请求在恢复时突发", async () => {
  vi.useFakeTimers();
  const s = fixture();
  s.setBusy(true);
  s.schedule();
  await vi.advanceTimersByTimeAsync(4500);
  s.setBusy(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(s.network).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("连续两次传输失败后停止本轮，不再逐个请求后续会话", async () => {
  vi.useFakeTimers();
  const s = fixture();
  s.network.mockRejectedValue(new Error("network timeout"));
  s.schedule();
  await vi.advanceTimersByTimeAsync(6000);
  expect(s.network).toHaveBeenCalledTimes(2);
  expect(s.media).not.toHaveBeenCalled();
});

it("慢图片占用后台执行位时不并发提取封面或请求投票，离页后不继续派发", async () => {
  vi.useFakeTimers();
  const s = fixture("APP-HARMONY");
  let finish!: (path: string) => void;
  s.media.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  s.schedule();
  await vi.advanceTimersByTimeAsync(3000);
  expect(s.network).toHaveBeenCalledTimes(3);
  expect(s.media).toHaveBeenCalledOnce();
  s.rows.unshift(row("new"));
  s.schedule();
  await vi.advanceTimersByTimeAsync(1000);
  s.preload.stop();
  finish("/local");
  await vi.advanceTimersByTimeAsync(2000);
  expect(s.network).toHaveBeenCalledTimes(3);
  expect(s.media).toHaveBeenCalledOnce();
  expect(s.cover).not.toHaveBeenCalled();
  expect(s.vote).not.toHaveBeenCalled();
});
