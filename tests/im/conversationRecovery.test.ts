import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { ConversationSnapshot, refreshedConversationOffset } from "@/pages/message/components/conversation-list-refresh.uts";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync("pages/message/message-content.uvue", "utf8");
function extract(name: string, async = false, file = source) {
  const start = file.indexOf(`  ${async ? "async " : ""}function ${name}(`);
  return file.slice(start, file.indexOf("\n  }", start) + 4);
}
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
    let messagePageDisposed = false, convRevision = 0, convRefreshOwed = false;
    const messagePageSession = 'a', CONV_PAGE_SIZE = 50, SUCCESS_CODE = 'ok';
    const convLoading = {value: false}, convLoadingMore = {value: false};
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
  const api = vi.fn(async (cursor: string, size: number) => {
    const from = Number(cursor);
    if (failSecond && from === 50) throw new Error("timeout");
    return { rows: remote.slice(from, from + size), next: from + size < remote.length ? String(from + size) : "" };
  });
  const scope = {
    ConversationSnapshot, conversations, nextCursor, apiImConversations: api, apiResCode: () => "ok",
    apiResData: page => ({records: page.rows}), readConvNextCursor: page => page.next, parseConvRecords: page => page.rows,
    hasLoginSession: () => true, getImSessionStamp: () => "session", waitForConvPageCommitIdle: () => true,
    reorderConvRows: rows => rows, mergeDraftConversationRows: rows => rows,
    scheduleConvLoadRetry: vi.fn(), scheduleConvSilentRetry: vi.fn(), saveImConvCache: vi.fn(),
    sampleConversationRefresh: vi.fn(), listDiagnostics: { startData: () => 0, timedDataReady: vi.fn() },
    scheduleCurrentConvRowsIcons: vi.fn(), assignConvFallbacks: vi.fn(),
  };
  const setup = `
    const messagePageSession = "session", messagePageDisposed = false, convRevision = 1, SUCCESS_CODE = "ok", CONV_PAGE_SIZE = 50;
    const convLoading = {}, convLoadingMore = {}, convLoaded = {}, convFailed = {}, convHasMore = {};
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
