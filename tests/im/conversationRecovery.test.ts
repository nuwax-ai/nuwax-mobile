import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { ImConvRow } from "@/pages/message/components/im-row-models.uts";
import { ConversationSnapshot, reconcileConversationRows, refreshedConversationOffset, sumConversationBadgeUnread } from "@/pages/message/components/conversation-list-refresh.uts";
import { CONV_AVATAR_MARGIN } from "@/utils/im/rowWindow.uts";
import { localMediaResourceKey } from "@/utils/im/localMediaIndex.uts";
import { loadUtsClass, utsForPlatform } from "./runtimeHarness";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync("pages/message/message-content.uvue", "utf8");
function extract(name: string, async = false, file = source) {
  const start = file.indexOf(`  ${async ? "async " : ""}function ${name}(`);
  return file.slice(start, file.indexOf("\n  }", start) + 4);
}

it("rechecks only a complete comparable unread mismatch once until the counts agree", () => {
  const refreshImUnreadBadge = vi.fn();
  const loadConversations = vi.fn();
  const code = transformSync(extract("conversationUnreadComparison") + extract("recheckConversationUnread"), { loader: "ts" }).code;
  const compare = new Function("refreshImUnreadBadge", "loadConversations", `
    const messagePageDisposed = false, messagePageSession = "account", convRefreshOwed = false;
    const getImSessionStamp = () => "account", isAppInBackground = () => false;
    const convLoading = {}, convLoadingMore = {}, convFailed = {};
    const messagePageVisible = {}, convHasMore = {}, convLoadedBadgeUnread = {}, imUnreadTotalForComparison = {};
    let unreadRecheckUsed = false;
    ${code}
    return (visible, hasMore, list, badge) => {
      messagePageVisible.value = visible;
      convHasMore.value = hasMore;
      convLoadedBadgeUnread.value = list;
      imUnreadTotalForComparison.value = badge;
      recheckConversationUnread(conversationUnreadComparison());
    };
  `)(refreshImUnreadBadge, loadConversations);
  compare(false, false, 0, 1);
  compare(true, true, 0, 1);
  compare(true, false, -1, 1);
  compare(true, false, 0, -1);
  expect(loadConversations).not.toHaveBeenCalled();
  compare(true, false, 0, 1);
  compare(true, false, 0, 2);
  expect(loadConversations.mock.calls).toEqual([[true]]);
  expect(refreshImUnreadBadge.mock.calls).toEqual([[true]]);
  compare(true, false, 0, 0);
  compare(true, false, 0, 1);
  expect(loadConversations).toHaveBeenCalledTimes(2);
});

const getApiBaseUrl = () => "https://app.test";
const imageWidths = loadUtsClass("utils/im/imageWidthVariant.uts", "({ imageWidthVariant, IMAGE_AVATAR_WIDTH })", { getApiBaseUrl });
const convReaction = loadUtsClass("utils/im/convReaction.uts", "({ parseSummaryReactionEmojis })", {});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY", "H5"])("keeps a resolved avatar across list refreshes on %s", platform => {
  const resolvedIconCache = new Map();
  const blocked = new Map<string, number>();
  const scope = {
    ...imageWidths, getApiBaseUrl, localMediaResourceKey, resolvedIconCache,
    conversationAvatarUrl: loadUtsClass("utils/im/listAvatar.uts", "conversationAvatarUrl", {}, platform),
    avatarFailures: { until: (url: string) => blocked.get(url) ?? 0 }, iconRetryAfter: new Map(),
    ImConvRow: class { avatarDisplay = ""; }, isRemoteSvgUrl: () => false,
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    readString: (item, key) => `${item[key] ?? ""}`, readNumber: (item, key, fallback) => item[key] ?? fallback,
    readBool: () => false, unreadAfterLocalView: () => 0, renderedIconUrls: new Set(), failedIconUrls: new Set(),
    ...convReaction,
  };
  const code = transformSync(extract("readConvRow", false, utsForPlatform(source, platform)), { loader: "ts" }).code;
  const read = new Function(...Object.keys(scope), code + "return readConvRow;")(...Object.values(scope));
  const peerAvatar = "/api/f/s3/pic.jpg";
  expect(read({ peerAvatar }, true)).toMatchObject({
    avatarUrl: peerAvatar, avatarDisplay: platform === "H5" ? peerAvatar + "?w=192" : "",
  });
  expect(read({ peerAvatar: "", avatar: peerAvatar }, false).avatarUrl).toBe(peerAvatar);
  expect(read({ convType: 2, peerAvatar, avatar: "" }, false).avatarUrl).toBe("");
  resolvedIconCache.set(peerAvatar, "resolved");
  expect(read({ peerAvatar }, true).avatarDisplay).toBe("resolved");
  expect(read({ peerAvatar: "" }, true).avatarDisplay).toBe("");
  const invalid = "https://cdn.example/invalid.jpg";
  blocked.set(invalid, Date.now() + 5000);
  expect(read({ peerAvatar: invalid }, true)).toMatchObject({ avatarFailed: true, avatarDisplay: "" });
  expect(read({ peerAvatar: invalid + "?new" }, true).avatarFailed).toBe(false);
  expect(read({ lastMsgId: 1001, lastMsgReactionEmojis: ["👍", "👍", "❤️"] }, true)).toMatchObject({
    lastMsgId: "1001", lastMsgReactionEmojis: ["👍", "❤️"],
  });
  expect(read({}, true)).toMatchObject({ lastMsgId: "", lastMsgReactionEmojis: [] });
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("binds disk hits below the fold before cached and network pages appear on %s", platform => {
  const url = "/api/f/s3/pic.jpg";
  const cached = "/data/nuwax-media/nuwax-cache-v1-1-1.jpg";
  const svg = "/api/f/s3/icon.svg";
  const rows = [...Array(20).fill(""), url, "", "/api/user/avatar/2/new", svg, "https://other.test/icon.svg"].map(avatarUrl => ({
    avatarUrl, avatarDisplay: "", avatarFailed: avatarUrl.length > 0,
  }));
  const commits: string[][] = [];
  const conversations = {
    get value() { return commits.length ? rows : []; },
    set value(next) { commits.push(next.map(row => row.avatarDisplay)); },
  };
  const scope = {
    ...imageWidths, getApiBaseUrl, localMediaResourceKey, conversations, resolvedIconCache: new Map(),
    iconLoadRetryCounts: new Map(),
    messagePageDisposed: false, messagePageSession: "s", getImSessionStamp: () => "s", getMyUserIdSync: () => "alice",
    convLoaded: { value: false }, nextCursor: {}, convHasMore: {}, convRevision: 1, iconLoadRetryTimers: new Map(),
    readImConvCache: () => ({ records: rows, nextCursor: "" }), readConvRow: row => ({ ...row }), apiResData: res => res,
    isRemoteSvgUrl: url => url.endsWith(".svg"), CONV_ICON_REFRESH_MAX_DIRTY_ROWS: 6,
    readLocalAvatarPaths: vi.fn(() => new Map([[url + "?w=192", cached], [svg + "?w=192", cached + ".svg"]])),
    mergeDraftConversationRows: items => items, reorderConvRows: items => items, assignConvFallbacks: vi.fn(),
    scheduleCurrentConvRowsIcons: vi.fn(), listDiagnostics: { startData: () => 0, timedDataReady: vi.fn() },
  };
  const page = utsForPlatform(source, platform);
  const code = transformSync(extract("bindCachedPageAvatars", false, page) +
    extract("hydrateConversationsFromCache", false, page) + extract("parseConvRecords", false, page), { loader: "ts" }).code;
  const parse = new Function(...Object.keys(scope), code + "hydrateConversationsFromCache();return parseConvRecords;")(...Object.values(scope));
  expect(scope.readLocalAvatarPaths).toHaveBeenCalledWith([url + "?w=192", rows[22].avatarUrl, svg + "?w=192"], "alice");
  expect(commits[0].slice(20)).toEqual([cached, "", "", cached + ".svg", ""]);
  const pageRows = parse({ records: rows }, false);
  expect(pageRows[20]).toMatchObject({ avatarDisplay: cached, avatarFailed: false });
  expect(pageRows[22]).toMatchObject({ avatarDisplay: "", avatarFailed: true });
  expect(pageRows[23]).toMatchObject({ avatarDisplay: cached + ".svg", avatarFailed: false });
  scope.iconLoadRetryCounts.set(url, 2);
  expect(parse({ records: rows }, false)[20]).toMatchObject({ avatarDisplay: "", avatarFailed: true });
  expect(scope.resolvedIconCache.get(url)).toBe(cached);
});

it.each(["APP-ANDROID", "APP-IOS"])("restores visible avatars before the download queue and rejects stale results on %s", async platform => {
  const rows = Array.from({ length: 35 }, (_, i) => ({
    convId: String(i), avatarUrl: "/api/user/avatar/" + i + "/hash", avatarDisplay: "", avatarFailed: false,
  }));
  rows[20].avatarUrl = "/api/f/s3/user.jpg?ak=fresh";
  rows[21].avatarUrl = "";
  rows[22].avatarUrl = "https://cdn.example/other.png";
  const conversations = { value: rows };
  let revision = 1;
  const pending = new Map<string, (path: string) => void>();
  const lookupLocalMediaFile = (url: string) => new Promise<string>(resolve => pending.set(url, resolve));
  const scope = {
    conversations, visibleConvRows: 8, CONV_AVATAR_MARGIN, messagePageVisible: { value: true },
    getApiBaseUrl, localMediaResourceKey, lookupLocalMediaFile, isRemoteSvgUrl: () => false,
    ...imageWidths,
    getLocalMediaCacheRevision: () => revision, getImSessionStamp: () => "session",
    messagePageSession: "session", messagePageDisposed: false, isAppInBackground: () => false,
    resolvedIconCache: new Map(), iconLoadRetryTimers: new Map(), dirtyConvIconRowIds: new Set(),
    sampleAvatarRefresh: vi.fn(), cloneConvRow: row => ({ ...row }), resolveIconInto: vi.fn(),
  };
  const nativePage = utsForPlatform(source, platform);
  const functions = ["cancelConvAvatarWindow", "queueConvAvatarWindow", "handleWindowRestored", "waitConvPageCommitPoll", "findConvRowById", "scheduleCurrentConvRowsIcons", "resolveCurrentConvRowIcon",
    "scheduleDirtyConvIconRows", "copyConvRows", "runConvIconRowRefresh"].map(name => extract(name, false, nativePage));
  for (const name of ["waitForConvPageCommitIdle", "resolveCurrentConvRowsIcons", "restoreCachedConvIcons"]) {
    functions.push(extract(name, true, nativePage));
  }
  const constants = nativePage.split("\n").filter(line => /^  const CONV_(PAGE_|ICON_REFRESH_)/.test(line));
  const code = transformSync(constants.concat(functions).join("\n"), { loader: "ts" }).code;
  const schedule = new Function(...Object.keys(scope), `
    const pageTouchActive = false, lastScrollEventAt = 0, convRevision = 1;
    let firstVisibleConvIndex = 20, currentConvIconResolveGeneration = 0, convAvatarWindowTimer = 0, convIconRowRefreshTimer = 0;
    ${code}
    return Object.assign(scheduleCurrentConvRowsIcons, { move: handleWindowRestored });
  `)(...Object.values(scope));
  vi.useFakeTimers();
  try {
    schedule(rows, 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pending.size).toBeLessThanOrEqual(12);
    expect(pending.has(rows[0].avatarUrl)).toBe(false);
    expect(pending.has(rows[22].avatarUrl)).toBe(false);
    const old = rows[23].avatarUrl;
    rows[23].avatarUrl = "/api/user/avatar/23/new";
    pending.get(old)!("/old");
    pending.get("/api/f/s3/user.jpg?ak=fresh&w=192")!("/cached");
    await vi.advanceTimersByTimeAsync(40);
    expect(scope.resolveIconInto).not.toHaveBeenCalled();
    expect(conversations.value[20]).not.toBe(rows[20]);
    expect(conversations.value[20].avatarDisplay).toBe("/cached");
    expect(conversations.value[23].avatarDisplay).toBe("");
    revision++;
    pending.get(rows[24].avatarUrl)!("/cleared");
    await vi.advanceTimersByTimeAsync(40);
    expect(scope.resolvedIconCache.size).toBe(1);
    expect(scope.resolveIconInto).toHaveBeenCalled();
    scope.resolveIconInto.mockClear();
    pending.clear();
    schedule.move(30);
    schedule.move(3);
    schedule.move(10);
    await vi.advanceTimersByTimeAsync(1200);
    const expected = [10,11,12,13,14,15,16,17,9,18,8,19,7,20].filter(i => i != 20).map(i => rows[i].avatarUrl);
    expect(scope.resolveIconInto.mock.calls.map(call => call[0])).toEqual(expected);
    expect([...pending.keys()].sort()).toEqual(expected.slice().sort());
    scope.resolveIconInto.mockClear();
    schedule.move(0);
    scope.messagePageVisible.value = false;
    await vi.advanceTimersByTimeAsync(800);
    expect(scope.resolveIconInto).not.toHaveBeenCalled();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

function fixture() {
  const row = { convId: "a", lastMsgAt: 100, lastMsgDigest: "latest", unreadCount: 3 };
  const scheduleConvRefresh = vi.fn();
  let finish: (v: any) => void = () => {};
  const api = vi.fn(() => new Promise(resolve => finish = resolve));
  const scope = {
    scheduleConvRefresh,
    // WS 更新不原位改行：克隆出新行对象后从列表移除旧行、把新行插回所属分区（行不在列表里就不更新）。
    cloneConvRow: (original: any) => ({ ...original }), chatDraftHasContent: () => false,
    conversations: { value: [row] },
    isAppInBackground: () => false,
    readString: (o: any, k: string) => `${o[k] ?? ""}`,
    readNumber: (o: any, k: string, fallback: number) => o[k] ?? fallback,
    getImSessionStamp: () => "a", hasAccessToken: () => true, hasLoginSession: () => true,
    apiImConversations: api, apiResCode: () => "ok", parseConvRecords: (r: any) => r.rows,
    listDiagnostics: { startData: () => 0, timedDataReady: vi.fn() },
    resolveConvRowsIcons: vi.fn(),
  };
  const code = transformSync(
    extract("findConvRowById") + extract("insertConvRowPromoted") +
    extract("handleImMessageReceived") + extract("loadConversations", true),
    { loader: "ts" }).code;
  const handlers = new Function(...Object.keys(scope), `
    const messagePageVisible = {value: true};
    let messagePageDisposed = false, convRevision = 0, convRefreshOwed = false, pendingConvPage = null;
    const messagePageSession = 'a', CONV_PAGE_SIZE = 50, SUCCESS_CODE = 'ok';
    const convLoading = {value: false}, convLoadingMore = {value: false};
    const trackDiagnostic = () => {}, conversationPageDepth = 1, convLoadedBadgeUnread = {value: -1};
    const convLoaded = {value: true}, convFailed = {value: false}, convHasMore = {value: false}, nextCursor = {value: ''};
    const seenMessageIds = new Set(), seenMessageOrder = [];
    ${code}
    return { handleImMessageReceived, loadConversations, rows: () => conversations.value, hide: () => messagePageVisible.value = false };
  `)(...Object.values(scope));
  return { row, ...handlers, scheduleConvRefresh, finish: (v: any) => finish(v) };
}

describe("conversation recovery ordering", () => {
  it("does not increment unread or regress previews for duplicate/older messages", () => {
    const f = fixture();
    f.handleImMessageReceived({ convId: "a", msgId: "old", sendTime: 90, digest: "old" });
    f.handleImMessageReceived({ convId: "a", msgId: "old", sendTime: 90, digest: "old" });
    expect(f.row.lastMsgDigest).toBe("latest"); expect(f.row.unreadCount).toBe(3);
    expect(f.scheduleConvRefresh).toHaveBeenCalledTimes(1);
    f.hide();
    f.handleImMessageReceived({ convId: "a", msgId: "new", sendTime: 200, digest: "new" });
    expect(f.row.lastMsgDigest).toBe("latest");
    // 列表里始终是原来那一行：隐藏页既不换行也不重排。
    expect(f.rows()).toHaveLength(1); expect(f.rows()[0]).toBe(f.row);
  });
  it("discards an HTTP snapshot when a newer event arrives while it is in flight", async () => {
    const f = fixture(); const pending = f.loadConversations();
    f.handleImMessageReceived({ convId: "a", msgId: "new", sendTime: 200, digest: "new" });
    f.finish({ rows: ["stale"] }); await pending;
    // 迟到的快照不落表；列表里是 WS 更新后的新行（换对象身份驱动该行重渲染），旧摘要留在原行对象上。
    expect(f.rows().map(row => row.lastMsgDigest)).toEqual(["new"]);
    expect(f.rows()[0]).not.toBe(f.row);
    expect(f.row.lastMsgDigest).toBe("latest");
    expect(f.scheduleConvRefresh).toHaveBeenCalled();
  });
});

it("refreshes three loaded pages atomically and preserves the visible conversation and pixel offset", async () => {
  const pane = readFileSync("pages/message/components/conv-list-pane.uvue", "utf8");
  const old = Array.from({ length: 150 }, (_, i) => ({ convId: String(i) }));
  const firstIndex = 117;
  const offset = firstIndex * 68 + 19;
  const promoted = Array.from({ length: 40 }, (_, i) => ({ convId: "new" + i }));
  const remote = promoted.concat(old.filter(row => row.convId !== "9"));
  const conversations = { value: old };
  const nextCursor = { value: "old continuation" };
  let failSecond = true;
  const api = vi.fn(async (cursor: string, size: number, _quiet: boolean) => {
    const from = Number(cursor);
    if (failSecond && from === 50) throw new Error("timeout");
    return { rows: remote.slice(from, from + size), next: from + size < remote.length ? String(from + size) : "" };
  });
  const scope = {
    reconcileConversationRows, convFailed: {value: false}, ConversationSnapshot, sumConversationBadgeUnread, conversations, nextCursor, apiImConversations: api, apiResCode: () => "ok",
    messagePageVisible: { value: true }, isAppInBackground: () => false,
    apiResData: page => ({records: page.rows}), readConvNextCursor: page => page.next, parseConvRecords: page => page.rows,
    hasLoginSession: () => true, getImSessionStamp: () => "session", waitForConvPageCommitIdle: () => true,
    reorderConvRows: rows => rows, mergeDraftConversationRows: rows => rows,
    scheduleConvLoadRetry: vi.fn(), scheduleConvSilentRetry: vi.fn(), saveImConvCache: vi.fn(),
    trackDiagnostic: vi.fn(),
    sampleConversationRefresh: vi.fn(), listDiagnostics: { startData: () => 0, timedDataReady: vi.fn() },
    scheduleCurrentConvRowsIcons: vi.fn(), assignConvFallbacks: vi.fn(),
  };
  const setup = `
    const messagePageSession = "session", messagePageDisposed = false, convRevision = 1, SUCCESS_CODE = "ok", CONV_PAGE_SIZE = 50;
    const convLoading = {}, convLoadingMore = {}, convLoaded = {value: true}, convHasMore = {};
    const resolvedIconCache = new Map(), dirtyConvIconRowIds = new Set(), convLoadedBadgeUnread = {value: -1};
    let firstVisibleConvIndex = ${firstIndex}, conversationPageDepth = 3, convRefreshOwed = false, pendingConvPage = null, convSilentRetryUsed = false, convLoadRetryCount = 0;
  `;
  const load = new Function(...Object.keys(scope), setup + transformSync(extract("refreshLoadedConversationPages", true) + extract("loadConversations", true), { loader: "ts" }).code + "return loadConversations;")(...Object.values(scope));
  await load(true);
  expect(scope.trackDiagnostic).toHaveBeenCalledWith("im.unread.list_refresh", expect.objectContaining({
    fields: "result=refresh_failed recheck=1 pages=3 raw_unread=-1 has_more=0",
  }));
  expect(scope.scheduleConvLoadRetry).not.toHaveBeenCalled();
  expect(scope.scheduleConvSilentRetry).not.toHaveBeenCalled();
  expect(api.mock.calls).toEqual([["", 50, true], ["50", 50, true]]);
  expect(conversations.value).toBe(old);
  expect(nextCursor.value).toBe("old continuation");
  await load();
  expect(api.mock.calls.slice(-2)).toEqual([["", 50, true], ["50", 50, true]]);
  expect(scope.convFailed.value).toBe(false);
  expect(scope.scheduleConvSilentRetry).toHaveBeenCalledOnce();
  expect(conversations.value).toBe(old);
  api.mockClear();
  failSecond = false;
  await load();
  expect(api.mock.calls.map(([cursor]) => cursor)).toEqual(["", "50", "100", "150"]);
  expect(conversations.value).toEqual(remote);
  expect(nextCursor.value).toBe("");
  expect(api.mock.calls.every(call => call[2] === true)).toBe(true);
  const visibleList = conversations.value;
  await load();
  expect(conversations.value).toBe(visibleList);

  const code = transformSync(extract("restoreConversationWindow", false, pane), { loader: "ts" }).code;
  const avatarFirst = { value: 0 };
  const emit = vi.fn();
  const updateWindow = vi.fn((offset: number) => { avatarFirst.value = Math.floor(offset / 68); });
  const restore = new Function("updateRowWindow", "refreshedConversationOffset", "emit", "avatarFirst", `
    const convRowHeight = 68, requestedScrollTop = {value: 0}, renderedScrollAnchor = {value: ""};
    let paneScrollTop = ${offset};
    ${code}
    return (rows, old) => { restoreConversationWindow(rows, old); return requestedScrollTop.value; };
  `)(updateWindow, refreshedConversationOffset, emit, avatarFirst);
  const applied = restore(conversations.value, old);
  expect(conversations.value[Math.floor(applied / 68)].convId).toBe(old[firstIndex].convId);
  expect(applied % 68).toBe(19);
  expect(emit).toHaveBeenCalledWith("window-restored", Math.floor(applied / 68));
  expect(updateWindow).toHaveBeenLastCalledWith(applied);
  const withoutAnchor = remote.filter(row => row.convId !== old[firstIndex].convId);
  const nextApplied = restore(withoutAnchor, remote);
  const neighbour = old[firstIndex + 1];
  expect(withoutAnchor.indexOf(neighbour) * 68 - nextApplied).toBe(remote.indexOf(neighbour) * 68 - applied);
});

it("allows failed avatars to resolve again on a later visit without touching healthy rows", () => {
  const row = (avatarUrl: string, avatarFailed = true) => ({ avatarUrl, avatarFailed, avatarDisplay: "old", convId: avatarUrl });
  const rows = [row("expired"), row("expired"), row("cooling"), row("healthy", false), { ...row("cooling", false), avatarDisplay: "/local" }];
  const scope = {
    showFirstListAvatar: (path: string) => path === "/local",
    avatarFailures: { until: (url: string) => url === "cooling" ? Date.now() + 60000 : 0 },
    iconRetryAfter: new Map([["expired", Date.now()-1], ["cooling", Date.now()+60000]]),
    failedIconUrls: new Set(["expired", "cooling"]), iconLoadRetryCounts: new Map([["expired", 2]]),
    resolvedIconCache: new Map([["expired", "old"]]), releaseDisplayImageUrl: vi.fn(),
    messagePageDisposed: false, messagePageSession: "current", getImSessionStamp: () => "current",
    conversations: { value: rows }, scheduleConvIconRowRefresh: vi.fn(),
  };
  const code = transformSync(extract("retryCooledConversationAvatars"), { loader: "ts" }).code;
  new Function(...Object.keys(scope), code + "retryCooledConversationAvatars();")(...Object.values(scope));
  expect(rows.map(r => r.avatarDisplay)).toEqual(["", "", "old", "old", "/local"]);
  expect(rows[4].avatarFailed).toBe(false);
  expect(scope.failedIconUrls).toEqual(new Set(["cooling"]));
  expect(scope.releaseDisplayImageUrl).toHaveBeenCalledOnce();
  expect(scope.iconLoadRetryCounts.has("expired")).toBe(false);
});

it("同址并发解析共享请求，解析一直失败时也能让列表和下次进入直接使用默认头像", async () => {
  vi.useFakeTimers();
  try {
    const raw = "/api/user/avatar/1/missing";
    const rows = ["a", "b"].map(convId => ({
      convId, avatarUrl: raw, avatarDisplay: "", avatarLoaded: false, avatarFailed: false,
    }));
    let until = 0;
    const fail = vi.fn(() => until = Date.now() + 600000);
    const resolve = vi.fn(async () => "");
    const scope = {
      messagePageSession: "test", getImSessionStamp: () => "test", messagePageDisposed: false,
      failedIconUrls: new Set(), renderedIconUrls: new Set(), iconRetryAfter: new Map(), resolvedIconCache: new Map(),
      iconLoadRetryTimers: new Map(), iconLoadRetryCounts: new Map(), iconRequests: new Map(), MAX_ICON_LOAD_RETRIES: 2,
      avatarFailures: { until: () => until, fail }, sampleAvatarResolve: vi.fn(), conversations: { value: rows },
      scheduleConvIconRowRefresh: vi.fn(), resolveConvIconUrl: resolve, iconResolveRetryRunner: vi.fn(),
      releaseDisplayImageUrl: vi.fn(),
    };
    const methods = ["resetRowsForIconRetry", "scheduleRowsResetForIconRetry", "retryIconAfterLoadError", "resolveIconInto"];
    const body = methods.map(name => extract(name, false, utsForPlatform(source, "APP-ANDROID"))).join("\n");
    const run = new Function(...Object.keys(scope), transformSync(body, { loader: "ts" }).code +
      "return resolveIconInto;")(...Object.values(scope));
    const request = () => rows.forEach(() => run(raw, vi.fn()));
    for (const delay of [1000, 2000, 10]) {
      request();
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(fail).toHaveBeenCalledOnce();
    expect(rows.every(row => row.avatarFailed)).toBe(true);
    scope.failedIconUrls.clear();
    request();
    expect(resolve).toHaveBeenCalledTimes(3);

    // 清理媒体缓存后，旧解析即使晚到也不能覆盖新请求，两处引用只释放一次。
    until = 0;
    const apply = vi.fn();
    resolve.mockResolvedValueOnce("blob:old").mockResolvedValueOnce("blob:new");
    const render = () => run(raw, apply, vi.fn());
    render();
    render();
    scope.iconRequests.clear();
    render();
    render();
    await vi.advanceTimersByTimeAsync(1);
    expect(scope.releaseDisplayImageUrl).toHaveBeenCalledExactlyOnceWith("blob:old");
    expect(apply.mock.calls).toEqual([["blob:new"], ["blob:new"]]);
    expect(scope.iconRequests.size).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("连续滚动到最后一屏时只允许追加页提前提交，旧请求和全表重排仍受限", async () => {
  const code = transformSync(extract("waitForConvPageCommitIdle", true), { loader: "ts" }).code;
  const poll = vi.fn();
  const wait = new Function("waitConvPageCommitPoll", `
    const messagePageDisposed = false, messagePageVisible = { value: true }, isAppInBackground = () => false;
    const messagePageSession = "s", getImSessionStamp = () => "s", convRevision = 1;
    const conversations = { value: Array(500) }, visibleConvRows = 10, lastScrollEventAt = Date.now();
    let pageTouchActive = true, firstVisibleConvIndex = 470;
    ${code}
    return { run: waitForConvPageCommitIdle, move: () => { firstVisibleConvIndex = 480; }, hide: () => { messagePageVisible.value = false; } };
  `)(poll);
  poll.mockImplementationOnce(wait.move).mockImplementationOnce(wait.hide);
  expect(await wait.run(0, 180, -1, true)).toBe(false);
  expect(await wait.run(1, 180, -1, true)).toBe(true);
  expect(poll).toHaveBeenCalledTimes(1);
  expect(await wait.run(1, 500)).toBe(false);
  expect(poll).toHaveBeenCalledTimes(2);
});

it("鸿蒙慢网时仅占两个头像槽，反向滑动后丢弃旧窗口的待发请求", async () => {
  const page = utsForPlatform(source, "APP-HARMONY");
  const requests = new Map<string, boolean>();
  const sent: string[] = [];
  const code = transformSync(extract("resolveCurrentConvRowsIcons", true, page), { loader: "ts" }).code;
  const run = new Function("iconRequests", "sent", `
    const CONV_PAGE_ICON_BATCH_SIZE = 4, CONV_PAGE_ICON_BATCH_GAP_MS = 80, CONV_PAGE_BATCH_RESUME_IDLE_MS = 180;
    const waitConvPageCommitPoll = ms => new Promise(resolve => setTimeout(resolve, ms));
    let generation = 0;
    const waitForConvPageCommitIdle = async (revision, ms, version) => version === generation;
    const resolveCurrentConvRowIcon = id => { sent.push(id); iconRequests.set(id, true); };
    ${code}
    return ids => resolveCurrentConvRowsIcons(ids, 1, ++generation);
  `)(requests, sent);
  vi.useFakeTimers();
  try {
    const old = run(["99", "100", "101", "102"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(sent).toEqual(["99", "100"]);
    const current = run(["15", "16"]);
    requests.clear();
    await vi.advanceTimersByTimeAsync(150);
    await Promise.all([old, current]);
    expect(sent).toEqual(["99", "100", "15", "16"]);
  } finally {
    vi.useRealTimers();
  }
});

it("会话翻页只为新行计算默认头像，纯重复页不替换列表但仍推进游标", async () => {
  const previous = Array.from({ length: 1000 }, (_, i) => ({ convId: String(i) }));
  const cached = "unifile://usr//nuwax-media/1-0.jpg";
  const added = { convId: "1000", avatarDisplay: cached, avatarLoaded: false };
  const conversations = { value: previous }, nextCursor = { value: "p1" };
  const assignConvFallbacks = vi.fn();
  const scope = {
    conversations, nextCursor, assignConvFallbacks, convHasMore: { value: true }, convLoadedBadgeUnread: {},
    convLoading: {}, convLoadingMore: {}, convLoadingMoreIndicator: {}, messagePageVisible: { value: true },
    isAppInBackground: () => false, getImSessionStamp: () => "s", messagePageSession: "s", messagePageDisposed: false,
    convRevision: 0, convRefreshOwed: false, CONV_PAGE_SIZE: 50, CONV_PAGE_BATCH_RESUME_IDLE_MS: 0,
    apiImConversations: async (cursor: string) => cursor, apiResCode: () => 0, SUCCESS_CODE: 0,
    waitForConvPageCommitIdle: async () => true, waitConvPageCommitNextTick: async () => {},
    showFirstListAvatar: (value: string) => value === cached,
    parseConvRecords: () => [previous[999], added, { convId: "1000" }, { convId: "1001", avatarDisplay: "https://external.test/a", avatarLoaded: true }],
    readConvNextCursor: (cursor: string) => cursor === "p1" ? "p2" : "",
    scheduleCurrentConvRowsIcons: vi.fn(),
  };
  const code = transformSync(extract("copyConvRows") + extract("loadMoreConversations", true), { loader: "ts" }).code;
  const load = new Function(...Object.keys(scope), `let conversationPageDepth = 0; ${code}; return loadMoreConversations;`)(...Object.values(scope));
  await load();
  const first = conversations.value;
  expect(first).toHaveLength(1002);
  expect(first[999]).toBe(previous[999]);
  expect(first[1000]).toMatchObject({ convId: "1000", avatarDisplay: cached, avatarLoaded: false });
  expect(first[1001]).toMatchObject({ avatarDisplay: "", avatarLoaded: false });
  expect(nextCursor.value).toBe("p2");
  await load();
  expect(conversations.value).toBe(first);
  expect(assignConvFallbacks).toHaveBeenCalledExactlyOnceWith([added, first[1001]]);
  expect(scope.convHasMore.value).toBe(false);
});

it("保留未变行，重排和增删按新快照提交，任一行字段变化都能刷新", () => {
  const row = (id: string) => Object.assign(new ImConvRow(), {convId: id});
  const old = [row("a"), row("b")];
  const same = [row("a"), row("b")];
  expect(reconcileConversationRows(old, same)).toBe(false);
  expect(same[0]).toBe(old[0]);
  const reordered = [row("b"), row("a")];
  expect(reconcileConversationRows(old, reordered)).toBe(true);
  expect(reordered[0]).toBe(old[1]);
  expect(reordered[1]).toBe(old[0]);
  expect(reconcileConversationRows(old, [row("a")])).toBe(true);
  expect(reconcileConversationRows(old, [row("a"), row("b"), row("c")])).toBe(true);
  for (const [key, value] of Object.entries(old[0])) {
    const next = [row("a"), row("b")];
    const replacement = typeof value === "boolean" ? !value : typeof value === "number" ? value + 1 : "updated";
    Object.assign(next[0], { [key]: replacement });
    expect(reconcileConversationRows(old, next), key).toBe(true);
    expect(next[0]).not.toBe(old[0]);
    expect(next[1]).toBe(old[1]);
  }
});

it("三端普通返回不为同一个昵称替换列表，昵称变化只刷新自己的单聊行", async () => {
  const me = {userId: "me", displayName: "A"};
  const other = {convType: 1, peerUserId: "other"};
  const conversations = {value: [other, {convType: 1, peerUserId: "me"}]};
  const scope = { conversations, getCachedMyInfo: () => me, cloneConvRow: row => ({...row}), copyConvRows: rows => rows.slice() };
  const code = transformSync(extract("refreshConvTitlesAfterSelfInfo", true), {loader: "ts"}).code;
  const refresh = new Function(...Object.keys(scope), `
    let myInfoEnsureInFlight = false, lastSelfTitleId = "", lastSelfTitleName = "";
    ${code}
    return refreshConvTitlesAfterSelfInfo;
  `)(...Object.values(scope));
  await refresh();
  const first = conversations.value;
  await refresh();
  expect(conversations.value).toBe(first);
  me.displayName = "B";
  await refresh();
  expect(conversations.value[0]).toBe(other);
  expect(conversations.value[1]).not.toBe(first[1]);
});

function conversationPaging(platform = "APP-HARMONY") {
  const rows = (start: number, size = 50) => Array.from({ length: size }, (_, i) => ({
    convId: String(start + i), avatarDisplay: "", badgeUnreadCount: 0,
  }));
  const conversations = { value: rows(0) };
  const api = vi.fn(async (cursor: string) => cursor === ""
    ? { rows: rows(0), next: "fresh" }
    : { rows: rows(50), next: "third" });
  const scope = {
    conversations, apiImConversations: api, apiResCode: () => 0, SUCCESS_CODE: 0, CONV_PAGE_SIZE: 50,
    getImSessionStamp: vi.fn(() => "s"), isAppInBackground: vi.fn(() => false), hasLoginSession: () => true,
    messagePageVisible: { value: true }, messagePageSession: "s", messagePageDisposed: false,
    refreshLoadedConversationPages: (page: any) => ({ rows: page.rows, depth: 1, cursor: page.next }),
    waitForConvPageCommitIdle: async () => true, waitConvPageCommitNextTick: async () => {},
    nextTick: (run: () => void) => queueMicrotask(run), CONV_PAGE_BATCH_RESUME_IDLE_MS: 0,
    parseConvRecords: (page: any) => page.rows, readConvNextCursor: (page: any) => page.next,
    mergeDraftConversationRows: (list: any[]) => list, reorderConvRows: (list: any[]) => list,
    reconcileConversationRows, sumConversationBadgeUnread, showFirstListAvatar: () => false,
    listDiagnostics: { startData: () => 0, timedDataReady: vi.fn(), scroll: vi.fn() },
    sampleConversationRefresh: vi.fn(), trackDiagnostic: vi.fn(), saveImConvCache: vi.fn(),
    clearRowTouch: vi.fn(), queueConvAvatarWindow: vi.fn(), scheduleConvRefresh: vi.fn(),
    scheduleCurrentConvRowsIcons: vi.fn(), assignConvFallbacks: vi.fn(),
  };
  const file = utsForPlatform(source, platform);
  const functions = ["copyConvRows", "handleWindowRestored", "handleListScroll", "nearConversationEnd", "handleConvScrollLower",
    "loadConversations", "loadMoreConversations"];
  const code = functions.map(name => extract(name, file.includes("async function " + name + "("), file)).join("\n");
  const list = new Function(...Object.keys(scope), `
    const convLoading = {}, convLoadingMore = {}, convLoadingMoreIndicator = {}, rowMenuVisible = {};
    const convLoaded = {}, convFailed = {}, convHasMore = {value:true}, nextCursor = {value:"old"};
    const resolvedIconCache = new Map(), dirtyConvIconRowIds = new Set(), convLoadedBadgeUnread = {value:0};
    let convRevision = 0, conversationPageDepth = 1, convRefreshOwed = false, convLoadRetryCount, convSilentRetryUsed;
    let firstVisibleConvIndex = 0, lastScrollEventAt = 0, visibleConvRows = 11, pendingConvPage = null;
    ${transformSync(code, {loader:"ts"}).code}
    return { refresh: loadConversations, lower: handleConvScrollLower, scroll: handleListScroll, invalidate: () => convRevision++ };
  `)(...Object.values(scope));
  return { ...list, scope, api, rows, cursors: () => api.mock.calls.map(([cursor]) => cursor),
    settle: () => new Promise<void>(resolve => setTimeout(resolve, 0)) };
}

describe("会话列表触底翻页", () => {
  it.each(["APP-HARMONY", "APP-IOS", "APP-ANDROID"])("%s 只有滚动事件也能连续翻页，同一页重复触底只请求一次", async platform => {
    const f = conversationPaging(platform);
    f.scroll(4);
    expect(f.cursors()).toEqual([]);
    f.scroll(39);
    expect(f.cursors()).toEqual(["old"]);
    f.lower();
    f.scroll(40);
    await f.settle();
    expect(f.scope.conversations.value).toHaveLength(100);
    f.api.mockResolvedValueOnce({ rows: f.rows(100, 3), next: "" });
    f.scroll(89);
    await f.settle();
    f.scroll(92);
    f.lower();
    expect(f.cursors()).toEqual(["old", "third"]);
    expect(f.scope.conversations.value).toHaveLength(103);
  });

  it.each(["stay", "leave", "hidden", "background", "session", "end"])("刷新期间触底，按当前窗口和新游标补一次 %s", async scenario => {
    const f = conversationPaging();
    if (scenario === "end") f.api.mockResolvedValueOnce({ rows: f.rows(0), next: "" });
    const refresh = f.refresh();
    f.scroll(39);
    f.lower();
    f.lower();
    expect(f.cursors()).toEqual([""]);
    if (scenario === "leave") f.scroll(2);
    if (scenario === "hidden") f.scope.messagePageVisible.value = false;
    if (scenario === "background") f.scope.isAppInBackground.mockReturnValue(true);
    if (scenario === "session") f.scope.getImSessionStamp.mockReturnValue("other");
    await refresh;
    await f.settle();
    expect(f.cursors()).toEqual(scenario === "stay" ? ["", "fresh"] : [""]);
  });

  it("预取失败后继续滑到底，仅靠滚动事件可再次加载", async () => {
    const f = conversationPaging();
    f.api.mockRejectedValueOnce(new Error("offline"));
    f.scroll(28);
    await f.settle();
    f.scroll(31);
    f.scroll(38);
    expect(f.cursors()).toEqual(["old"]);
    f.scroll(39);
    await f.settle();
    expect(f.cursors()).toEqual(["old", "old"]);
    expect(f.scope.conversations.value).toHaveLength(100);
  });

  it("异常游标循环或连续空页都不会无限请求", async () => {
    const f = conversationPaging();
    f.api.mockImplementation(async cursor => ({ rows: [], next: cursor === "old" ? "other" : "old" }));
    f.scroll(39);
    await f.settle();
    expect(f.cursors()).toEqual(["old", "other"]);
    f.api.mockImplementation(async cursor => ({ rows: [], next: cursor + "+" }));
    f.lower();
    await f.settle();
    expect(f.cursors()).toEqual(["old", "other", "old", "old+", "old++"]);
  });

  it("翻页在途被推送作废，等下一次有效刷新后再补页", async () => {
    const f = conversationPaging();
    f.scroll(39);
    f.lower();
    f.invalidate();
    await f.settle();
    expect(f.scope.conversations.value).toHaveLength(50);
    expect(f.scope.scheduleConvRefresh).toHaveBeenCalled();
    await f.refresh();
    await f.settle();
    expect(f.cursors()).toEqual(["old", "", "fresh"]);
    expect(f.scope.conversations.value).toHaveLength(100);
  });

  it("整页重复且游标前进时继续取下一页，失败不自动重试", async () => {
    const f = conversationPaging();
    f.api.mockResolvedValueOnce({ rows: f.rows(0), next: "more" }).mockRejectedValueOnce(new Error("offline"));
    f.scroll(39);
    f.lower();
    await f.settle();
    expect(f.cursors()).toEqual(["old", "more"]);
    f.lower();
    await f.settle();
    expect(f.cursors()).toEqual(["old", "more", "more"]);
    expect(f.scope.conversations.value).toHaveLength(100);
  });
});
