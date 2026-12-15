import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import * as rowWindow from "@/utils/im/rowWindow.uts";
import * as conversationRefresh from "@/pages/message/components/conversation-list-refresh.uts";
import { ImConvRow } from "@/pages/message/components/im-row-models.uts";
import {
  ConversationPrefix, ConversationSnapshot, ConversationChanges, newerConversationPreview,
  preserveConversationPreview, refreshedConversationOffset, sameConversationRow,
} from "@/pages/message/components/conversation-list-refresh.uts";
import { localMediaResourceKey } from "@/utils/im/localMediaIndex.uts";
import { loadUtsClass, utsForPlatform } from "./runtimeHarness";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync("pages/message/message-content.uvue", "utf8");
function extract(name: string, async = false, file = source) {
  const start = file.indexOf(`  ${async ? "async " : ""}function ${name}(`);
  return file.slice(start, file.indexOf("\n  }", start) + 4);
}

const getApiBaseUrl = () => "https://app.test";
const imageWidths = loadUtsClass("utils/im/imageWidthVariant.uts", "({ imageWidthVariant, IMAGE_AVATAR_WIDTH })", { getApiBaseUrl });

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY", "H5"])("keeps a resolved avatar across list refreshes on %s", platform => {
  const resolvedIconCache = new Map();
  const scope = {
    ...imageWidths, getApiBaseUrl, localMediaResourceKey, resolvedIconCache,
    ImConvRow: class { avatarDisplay = ""; }, isRemoteSvgUrl: () => false,
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    readString: (item, key) => item[key] ?? "", readNumber: (item, key, fallback) => item[key] ?? fallback,
    readBool: () => false, unreadAfterLocalView: () => 0, renderedIconUrls: new Set(), failedIconUrls: new Set(),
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
});

it.each(["APP-ANDROID", "APP-IOS"])("binds local avatars before the first conversation list commit on %s", platform => {
  const url = "/api/f/s3/pic.jpg";
  const cached = "/data/nuwax-media/nuwax-cache-v1-1-1.jpg";
  const rows = [url, "", "/api/user/avatar/2/new", "/api/f/s3/icon.svg"].map((avatarUrl, i) => ({
    convId:String(i), avatarUrl, avatarDisplay: "", avatarFailed: false,
  }));
  const commits: string[][] = [];
  const conversations = {
    get value() { return commits.length ? rows : []; },
    set value(next) { commits.push(next.map(row => row.avatarDisplay)); },
  };
  const scope = {
    ...imageWidths, getApiBaseUrl, localMediaResourceKey, conversations, resolvedIconCache: new Map(),
    uni: { getWindowInfo: () => ({ windowHeight: 900 }) }, IM_DIRECTORY_ROW_HEIGHT: 67,
    messagePageDisposed: false, messagePageSession: "s", getImSessionStamp: () => "s", getMyUserIdSync: () => "alice",
    convLoaded: { value: false }, nextCursor: {}, convHasMore: {}, convRevision: 1, convPageEpoch: 1, iconLoadRetryTimers: new Map(),
    readImConvCache: () => ({ records: rows, nextCursor: "" }), readConvRow: row => row,
    isRemoteSvgUrl: url => url.endsWith(".svg"), CONV_ICON_REFRESH_MAX_DIRTY_ROWS: 6,
    readLocalAvatarPaths: vi.fn(() => new Map([[url + "?w=192", cached]])),
    mergeConversationBatch: items => items, publishConversationRows: items => { conversations.value = items; },
    convPrefix: new ConversationPrefix(), IM_CONV_CACHE_PAGES: 3,
    scheduleCurrentConvRowsIcons: vi.fn(), listDiagnostics: { startData: () => 0, timedDataReady: vi.fn() },
  };
  const page = utsForPlatform(source, platform);
  const code = transformSync(extract("bindFirstScreenAvatars", false, page) +
    extract("hydrateConversationsFromCache", false, page), { loader: "ts" }).code;
  new Function(...Object.keys(scope), "let conversationPageDepth = 1;" + code + "hydrateConversationsFromCache();")(...Object.values(scope));
  expect(scope.readLocalAvatarPaths).toHaveBeenCalledWith([url + "?w=192", rows[2].avatarUrl], "alice");
  expect(commits).toEqual([[cached, "", "", ""]]);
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
    conversations, firstVisibleConvIndex: 20, messagePageVisible: { value: true },
    getApiBaseUrl, localMediaResourceKey, lookupLocalMediaFile, isRemoteSvgUrl: () => false,
    ...imageWidths,
    getLocalMediaCacheRevision: () => revision, getImSessionStamp: () => "session",
    messagePageSession: "session", messagePageDisposed: false, isAppInBackground: () => false,
    resolvedIconCache: new Map(), iconLoadRetryTimers: new Map(), dirtyConvIconRowIds: new Set(),
    sampleAvatarRefresh: vi.fn(), cloneConvRow: row => ({ ...row }), resolveIconInto: vi.fn(),
  };
  const nativePage = utsForPlatform(source, platform);
  const functions = ["waitConvPageCommitPoll", "findConvRowById", "scheduleCurrentConvRowsIcons", "resolveCurrentConvRowIcon",
    "scheduleDirtyConvIconRows", "copyConvRows", "runConvIconRowRefresh"].map(name => extract(name, false, nativePage));
  for (const name of ["waitForConvPageCommitIdle", "resolveCurrentConvRowsIcons", "restoreCachedConvIcons"]) {
    functions.push(extract(name, true, nativePage));
  }
  const constants = nativePage.split("\n").filter(line => /^  const CONV_(PAGE_|ICON_REFRESH_)/.test(line));
  const code = transformSync(constants.concat(functions).join("\n"), { loader: "ts" }).code;
  const schedule = new Function(...Object.keys(scope), `
    const pageTouchActive = false, rowMenuVisible = {value: false}, lastScrollEventAt = 0, convRevision = 1, convPageEpoch = 1;
    let currentConvIconResolveGeneration = 0, currentConvIconResolveRows = null, convIconRowRefreshTimer = 0;
    ${code}
    return scheduleCurrentConvRowsIcons;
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
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

function fixture() {
  const row = Object.assign(new ImConvRow(), { convId: "a", lastMsgAt: 100, lastMsgDigest: "latest", unreadCount: 3 });
  const scheduleConvRefresh = vi.fn();
  let finish: (v: any) => void = () => {};
  const api = vi.fn(() => new Promise(resolve => finish = resolve));
  const scope = {
    scheduleConvRefresh,
    ImConvRow, newerConversationPreview, rowMenuVisible: {value:false}, pageTouchActive: false, lastScrollEventAt: 0,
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
    extract("reorderConvRows") + extract("publishConversationRows") + extract("flushConversationPreviews") +
    extract("handleImMessageReceived") + extract("loadConversations", true),
    { loader: "ts" }).code;
  const handlers = new Function(...Object.keys(scope), `
    const messagePageVisible = {value: true};
    const pendingPreviews = new Map(); let previewTimer = 0;
    let messagePageDisposed = false, convRevision = 0, convRefreshOwed = false, pendingConvPage = null;
    const messagePageSession = 'a', CONV_PAGE_SIZE = 50, SUCCESS_CODE = 'ok';
    const convLoading = {value: false}, convLoadingMore = {value: false};
    const convLoaded = {value: true}, convFailed = {value: false}, convHasMore = {value: false}, nextCursor = {value: ''};
    const seenMessageIds = new Set(), seenMessageOrder = [];
    ${code}
    return { handleImMessageReceived, flush: () => { clearTimeout(previewTimer); flushConversationPreviews(); }, loadConversations, rows: () => conversations.value, hide: () => messagePageVisible.value = false };
  `)(...Object.values(scope));
  return { row, menu: scope.rowMenuVisible, ...handlers, scheduleConvRefresh, finish: (v: any) => finish(v) };
}

describe("conversation recovery ordering", () => {
  it("does not increment unread or regress previews for duplicate/older messages", () => {
    const f = fixture();
    f.handleImMessageReceived({ convId: "a", msgId: "old", sendTime: 90, digest: "old" });
    f.handleImMessageReceived({ convId: "a", msgId: "old", sendTime: 90, digest: "old" });
    f.flush();
    expect(f.row.lastMsgDigest).toBe("latest"); expect(f.row.unreadCount).toBe(3);
    expect(f.scheduleConvRefresh).toHaveBeenCalledTimes(1);
    f.hide();
    f.handleImMessageReceived({ convId: "a", msgId: "new", sendTime: 200, digest: "new" });
    f.flush();
    expect(f.row.lastMsgDigest).toBe("latest");
    // 列表里始终是原来那一行：隐藏页既不换行也不重排。
    expect(f.rows()).toHaveLength(1); expect(f.rows()[0]).toBe(f.row);
  });
  it("discards an HTTP snapshot when a newer event arrives while it is in flight", async () => {
    const f = fixture(); const pending = f.loadConversations();
    f.handleImMessageReceived({ convId: "a", msgId: "new", sendTime: 200, digest: "new" });
    f.finish({ rows: ["stale"] }); await pending; f.flush();
    // 迟到的快照不落表；列表里是 WS 更新后的新行（换对象身份驱动该行重渲染），旧摘要留在原行对象上。
    expect(f.rows().map(row => row.lastMsgDigest)).toEqual(["new"]);
    expect(f.rows()[0]).not.toBe(f.row);
    expect(f.row.lastMsgDigest).toBe("latest");
    expect(f.scheduleConvRefresh).toHaveBeenCalled();
  });
});

// 用实际条件编译后的依赖初始化预取范围，避免给运行时缺失的行高注入模拟值。
it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS", "H5", "MP-WEIXIN"])(
  "initializes the paging threshold and distinguishes the first and last screen on %s", platform => {
    const file = utsForPlatform(source, platform);
    const setup = file.split("\n").filter(line =>
      /from "(?:@\/utils\/im\/rowWindow|\.\/components\/conversation-list-refresh)"|const convPrefetchRows =/.test(line)
    ).join("\n");
    const modules = { "@/utils/im/rowWindow": rowWindow, "./components/conversation-list-refresh": conversationRefresh };
    const code = transformSync(setup + "\n" + extract("nearConversationEnd", false, file), { loader: "ts", format: "cjs" }).code;
    const nearEnd = new Function("require", "uni", "conversations", code + "return nearConversationEnd;")(
      (name: keyof typeof modules) => modules[name], { getWindowInfo: () => ({windowHeight: 800}) }, { value: new Array(50) },
    );
    expect(nearEnd(0)).toBe(false);
    expect(nearEnd(39)).toBe(true);
  },
);

it.each(["repeat", "scroll-only", "leave", "background", "session", "end"])(
  "rechecks pagination with the latest cursor after a concurrent refresh (%s)", async scenario => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ convId: String(i) }));
    const api = vi.fn(async (cursor: string) => ({ rows, next: scenario === "end" ? "" : "fresh" }));
    let background = false;
    let session = "s";
    const scope = {
      conversations: { value: rows }, apiImConversations: api, apiResCode: () => "ok",
      getImSessionStamp: () => session, isAppInBackground: () => background, hasLoginSession: () => true,
      refreshLoadedConversationPages: (page: any) => ({ rows, depth: 1, cursor: page.next }),
      waitForConvPageCommitIdle: () => true, mergeConversationBatch: (items: any[]) => items,
      publishConversationRows: vi.fn(), scheduleCurrentConvRowsIcons: vi.fn(), persistConversationPrefix: vi.fn(),
      clearRowTouch: vi.fn(), sampleConversationRefresh: vi.fn(), apiResData: () => null,
      listDiagnostics: { startData: () => 0, timedDataReady: vi.fn(), scroll: vi.fn() },
    };
    const file = utsForPlatform(source, "APP-HARMONY");
    const code = ["loadConversations", "loadMoreConversations", "nearConversationEnd", "handleConvScrollLower",
      "handleListScroll"].map(name => extract(name, name.startsWith("load"), file)).join("\n");
    const list = new Function(...Object.keys(scope), `
      const messagePageVisible = {value:true}, messagePageSession = "s", messagePageDisposed = false;
      const convLoading = {}, convLoadingMore = {}, convLoadingMoreIndicator = {}, convFailed = {}, convLoaded = {};
      const convHasMore = {value:true}, nextCursor = {value:"stale"}, convPrefetchRows = 20, CONV_PAGE_SIZE = 50;
      const SUCCESS_CODE = "ok", resolvedIconCache = new Map(), dirtyConvIconRowIds = new Set(), rowMenuVisible = {};
      let convRevision = 0, convPageEpoch = 0, conversationPageDepth = 1, convPrefix, convRefreshOwed = false;
      let firstVisibleConvIndex = 0, lastScrollEventAt = 0, pendingConvPage = null, convLoadRetryCount, convSilentRetryUsed;
      ${transformSync(code, {loader:"ts"}).code}
      return {refresh: loadConversations, lower: handleConvScrollLower, scroll: handleListScroll};
    `)(...Object.values(scope));
    const refreshing = list.refresh();
    list.scroll(39);
    if (scenario !== "scroll-only") {
      list.lower();
      list.lower();
    }
    expect(api).toHaveBeenCalledTimes(1);
    if (scenario === "leave") list.scroll(2);
    if (scenario === "background") background = true;
    if (scenario === "session") session = "replacement";
    await refreshing;
    const expected = scenario === "repeat" || scenario === "scroll-only" ? ["", "fresh"] : [""];
    expect(api.mock.calls.map(([cursor]) => cursor)).toEqual(expected);
  },
);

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
  const api = vi.fn(async (cursor: string, size: number) => {
    const from = Number(cursor);
    if (failSecond && from === 50) throw new Error("timeout");
    return { rows: remote.slice(from, from + size), next: from + size < remote.length ? String(from + size) : "" };
  });
  const scope = {
    ConversationSnapshot, conversations, nextCursor, apiImConversations: api, apiResCode: () => "ok",
    apiResData: page => ({records: page.rows}), readConvNextCursor: page => page.next, parseConvRecords: page => page.rows,
    hasLoginSession: () => true, getImSessionStamp: () => "session", waitForConvPageCommitIdle: () => true,
    mergeConversationBatch: rows => rows, publishConversationRows: rows => { conversations.value = rows; },
    IM_CONV_CACHE_PAGES: 3, persistConversationPrefix: vi.fn(),
    scheduleConvLoadRetry: vi.fn(), scheduleConvSilentRetry: vi.fn(), saveImConvCache: vi.fn(),
    sampleConversationRefresh: vi.fn(), listDiagnostics: { startData: () => 0, timedDataReady: vi.fn() },
    scheduleCurrentConvRowsIcons: vi.fn(), assignConvFallbacks: vi.fn(),
  };
  const setup = `
    const messagePageSession = "session", messagePageDisposed = false, convRevision = 1, SUCCESS_CODE = "ok", CONV_PAGE_SIZE = 50;
    let convPrefix, convPageEpoch = 0, pendingConvPage = null; const convLoading = {}, convLoadingMore = {}, convLoaded = {}, convFailed = {}, convHasMore = {};
    const resolvedIconCache = new Map(), dirtyConvIconRowIds = new Set();
    let firstVisibleConvIndex = ${firstIndex}, conversationPageDepth = 3, convRefreshOwed = false, convSilentRetryUsed = false, convLoadRetryCount = 0;
  `;
  const load = new Function(...Object.keys(scope), setup + transformSync(extract("refreshLoadedConversationPages", true) + extract("loadConversations", true), { loader: "ts" }).code + "return loadConversations;")(...Object.values(scope));
  await load();
  expect(conversations.value).toBe(old);
  expect(nextCursor.value).toBe("old continuation");
  failSecond = false;
  await load();
  expect(api.mock.calls.map(([cursor]) => cursor)).toEqual(["", "50", "", "50", "100", "150"]);
  expect(conversations.value).toEqual(remote);
  expect(nextCursor.value).toBe("");

  const code = transformSync(extract("restoreConversationWindow", false, pane), { loader: "ts" }).code;
  const updateWindow = vi.fn();
  const restore = new Function("updateRowWindow", "refreshedConversationOffset", `
    const convRowHeight = 68, requestedScrollTop = {value: 0}, renderedScrollAnchor = {value: ""};
    let paneScrollTop = ${offset};
    ${code}
    return (rows, old) => { restoreConversationWindow(rows, old); return requestedScrollTop.value; };
  `)(updateWindow, refreshedConversationOffset);
  const applied = restore(conversations.value, old);
  expect(conversations.value[Math.floor(applied / 68)].convId).toBe(old[firstIndex].convId);
  expect(applied % 68).toBe(19);
  expect(updateWindow).toHaveBeenLastCalledWith(applied);
  const withoutAnchor = remote.filter(row => row.convId !== old[firstIndex].convId);
  const nextApplied = restore(withoutAnchor, remote);
  const neighbour = old[firstIndex + 1];
  expect(withoutAnchor.indexOf(neighbour) * 68 - nextApplied).toBe(remote.indexOf(neighbour) * 68 - applied);
});

it("publishes one ordered batch after a gesture and keeps same-time messages in sequence order", () => {
  const f = fixture();
  const a = f.rows()[0];
  a.topFlag = true;
  a.lastMsgSeq = 2;
  const other = Object.assign(new ImConvRow(), { convId: "b", topFlag: true, lastMsgAt: 300 });
  f.rows().unshift(other);
  const before = f.rows();
  f.menu.value = true;
  for (const seq of [3, 5, 4]) {
    f.handleImMessageReceived({ convId: "a", msgId: String(seq), seq, sendTime: 200, digest: "d" + seq });
  }
  f.flush();
  expect(f.rows()).toBe(before);
  f.menu.value = false;
  f.flush();
  expect(f.rows()).not.toBe(before);
  expect(f.rows()[0]).toBe(other);
  expect(f.rows()[1]).toMatchObject({ convId: "a", lastMsgSeq: 5, lastMsgDigest: "d5" });
});

it("places an unpinned row immediately and keeps its position through a stale pinned snapshot", async () => {
  const make = (convId: string, lastMsgAt: number, topFlag = false) =>
    Object.assign(new ImConvRow(), { convId, lastMsgAt, topFlag });
  const target = make("target", 40, true);
  const raw = make("a", 80);
  const visible = new Proxy(raw, {});
  const rows = [make("pinned", 60, true), target, make("draft", 10), visible, make("b", 90), make("c", 20)];
  const conversations = {value: rows};
  const scope = {
    toRaw: (row: ImConvRow) => row === visible ? raw : row,
    conversations, convChanges: new ConversationChanges(), pageTapSwallowed: () => false, apiImConvSetTop: async () => ({}),
    apiResCode: () => "ok", getImSessionStamp: () => "s", chatDraftHasContent: (id: string) => id === "draft",
    cloneConvRow: (row: ImConvRow) => ({...row}), getChatDraftRevision: () => 0, getChatDraftConversationMetas: () => [],
    scheduleConvRefresh: vi.fn(), persistConversationPrefix: vi.fn(), t: String, uni: {showToast: vi.fn()},
    assignConvFallbacks: vi.fn(), sameConversationRow, preserveConversationPreview,
  };
  const code = ["changeConversationSetting", "publishConversationRows", "mergeConversationBatch", "mergeDraftConversationRows",
    "reorderConvRows"].map(name => extract(name, name === "changeConversationSetting", utsForPlatform(source, "APP-HARMONY"))).join("\n");
  const list = new Function(...Object.keys(scope), `
    const messagePageSession = "s", messagePageDisposed = false, SUCCESS_CODE = "ok";
    let convRevision = 0;
    ${transformSync(code, { loader: "ts" }).code}
    return {changeConversationSetting, mergeConversationBatch};
  `)(...Object.values(scope));
  await list.changeConversationSetting(target, true);
  const order = ["pinned", "draft", "a", "b", "target", "c"];
  expect(conversations.value.map(row => row.convId)).toEqual(order);
  expect(conversations.value[4].topFlag).toBe(false);
  expect(conversations.value[2]).toBe(rows[3]);
  const merged = list.mergeConversationBatch(rows.map(row => ({...row})), false);
  expect(merged.map(row => row.convId)).toEqual(order);
  expect(merged[2]).toBe(visible);
  const confirmed = [rows[0], rows[2], rows[3], conversations.value[4], rows[4], rows[5]];
  expect(list.mergeConversationBatch(confirmed, false).map(row => row.convId)).toEqual(["pinned", "draft", "a", "target", "b", "c"]);
});

it("fills draft placeholders and advances pagination despite an unrelated push without undoing a read", async () => {
  const code = ["copyConvRows", "mergeDraftConversationRows", "reorderConvRows", "mergeConversationBatch",
    "publishConversationRows", "loadMoreConversations"].map(name => extract(name, name === "loadMoreConversations",
      utsForPlatform(source, "APP-HARMONY"))).join("\n");
  const current = Object.assign(new ImConvRow(), { convId: "a", lastMsgSeq: 3, unreadKnown: true });
  const draft = Object.assign(new ImConvRow(), { convId: "b", draftOnly: true });
  const conversations = {value: [draft, current]};
  const nextCursor = {value: "page2"};
  const page = [
    Object.assign(new ImConvRow(), { convId: "a", lastMsgSeq: 3, unreadCount: 8, unreadKnown:true }),
    Object.assign(new ImConvRow(), { convId: "b", lastMsgSeq: 9, unreadCount: 7, dnd: true }),
    Object.assign(new ImConvRow(), { convId: "c" }),
  ];
  const scope = {
    toRaw: (row: ImConvRow) => row,
    conversations, nextCursor, ConversationSnapshot, ImConvRow, sameConversationRow, newerConversationPreview,
    preserveConversationPreview, convChanges: new ConversationChanges(), convPrefix: new ConversationPrefix(),
    getChatDraftRevision: () => 0, chatDraftHasContent: id => id === "b", getChatDraftConversationMetas: () => [],
    getImSessionStamp: () => "s", isAppInBackground: () => false, apiImConversations: async () => ({records: page}),
    apiResData: res => res, apiResCode: () => 1, readConvNextCursor: () => "page3", parseConvRecords: res => res.records,
    assignConvFallbacks: vi.fn(), persistConversationPrefix: vi.fn(), waitConvPageCommitNextTick: vi.fn(),
    scheduleCurrentConvRowsIcons: vi.fn(),
  };
  const load = new Function(...Object.keys(scope), `
    const messagePageSession = "s", messagePageDisposed = false, messagePageVisible = {value:true};
    const convHasMore = {value:true}, convLoading = {}, convLoadingMore = {}, convLoadingMoreIndicator = {};
    const CONV_PAGE_SIZE = 50, IM_CONV_CACHE_PAGES = 3, SUCCESS_CODE = 1, CONV_PAGE_COMMIT_SCROLL_IDLE_MS = 500;
    let convPageEpoch = 0, convRevision = 0, conversationPageDepth = 1, convRefreshOwed = false;
    const waitForConvPageCommitIdle = async () => { convRevision++; return true; };
    ${transformSync(code, {loader:"ts"}).code}
    return loadMoreConversations;
  `)(...Object.values(scope));
  await load();
  expect(nextCursor.value).toBe("page3");
  expect(conversations.value.map(r => r.convId)).toEqual(["b", "a", "c"]);
  expect(conversations.value[0]).toMatchObject({ draftOnly: false, lastMsgSeq: 9, unreadCount: 7, dnd: true });
  expect(conversations.value[1]).toBe(current);
  expect(scope.persistConversationPrefix).toHaveBeenCalledTimes(1);
});
