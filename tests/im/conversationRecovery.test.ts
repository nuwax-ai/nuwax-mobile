import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync("pages/message/message-content.uvue", "utf8");
function extract(name: string, async = false) {
  const start = source.indexOf(`  ${async ? "async " : ""}function ${name}(`);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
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
