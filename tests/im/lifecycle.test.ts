import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
function readFixture() {
  let active = true;
  let sameSession = true;
  const report = vi.fn(async (_conv: string, seq: number) => ({ code: "ok", seq }));
  const badge = vi.fn();
  const Reporter = loadUtsClass("pages/message/components/chat-view-model/read-reporter.uts", "ChatReadReporter", {
    SUCCESS_CODE: "ok",
    apiImReadReport: report,
    apiResCode: (result: { code: string }) => result.code,
    apiResData: (result: { data?: unknown }) => result.data ?? null,
    trackDiagnostic: vi.fn(),
    confirmedConvReadSeq: (result: { seq?: number }, requested: number) => result.seq ?? requested,
    noteConvReadFromReadReport: vi.fn(),
    noteConvViewedLocally: vi.fn(),
    refreshImUnreadBadge: badge,
  });
  const reporter = new Reporter(() => "a", () => active, () => sameSession);
  return {
    reportReadIfNeeded: (seq: number) => reporter.reportReadIfNeeded(seq),
    leave: () => { active = false; reporter.clearTimer(); return reporter.flushReadReportOnLeave(); },
    report, badge,
    hide: () => { active = false; },
    show: () => { active = true; },
    switchAccount: () => { active = false; sameSession = false; },
  };
}

describe("IM read lifecycle", () => {
  it("coalesces 100 watermarks and performs no hidden read report", async () => {
    const f = readFixture();
    for (let i = 1; i <= 100; i++) f.reportReadIfNeeded(i);
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report.mock.calls).toEqual([["a", 100]]);
    f.reportReadIfNeeded(200); f.hide();
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report).toHaveBeenCalledTimes(1);
    f.show(); f.reportReadIfNeeded(200);
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report.mock.calls).toEqual([["a", 100], ["a", 200]]);
  });
  it("retries the same watermark after failure and ignores a response from the previous account", async () => {
    const f = readFixture();
    f.report.mockRejectedValueOnce(new Error("offline"));
    f.reportReadIfNeeded(100); await vi.advanceTimersByTimeAsync(150);
    expect(f.badge).not.toHaveBeenCalled();
    let finish: (v: any) => void = () => {};
    f.report.mockImplementationOnce(() => new Promise(resolve => finish = resolve));
    f.reportReadIfNeeded(100); await vi.advanceTimersByTimeAsync(150);
    f.switchAccount(); finish({ code: "ok" }); await vi.advanceTimersByTimeAsync(1);
    expect(f.report).toHaveBeenCalledTimes(2);
    expect(f.badge).not.toHaveBeenCalled();
  });
  it("flushes a pending watermark when leaving the same account", async () => {
    const f = readFixture();
    f.reportReadIfNeeded(30);
    await f.leave();
    await vi.advanceTimersByTimeAsync(150);
    expect(f.report.mock.calls).toEqual([["a", 30]]);
    expect(f.badge).toHaveBeenCalledOnce();
  });
});

describe("IM cache account boundaries", () => {
  it("invalidates the deleted conversation window and tracks deletion per conversation", () => {
    let stamp = "a";
    const api = loadUtsClass("utils/im/imChatCache.uts", "({getCachedChatRecords, setCachedChatRecords, removeCachedChatRecord, chatDeleteVersion})", { getImSessionStamp: () => stamp });
    api.setCachedChatRecords("group", [{ msgId: "1" }, { msgId: "2" }]);
    api.setCachedChatRecords("other", [{ msgId: "1" }]);
    api.removeCachedChatRecord("group", "1");
    expect(api.getCachedChatRecords("group")).toBeNull();
    expect(api.getCachedChatRecords("other")).toEqual([{ msgId: "1" }]);
    expect(api.chatDeleteVersion("group")).toBe(1);
    expect(api.chatDeleteVersion("other")).toBe(0);
    api.removeCachedChatRecord("group", "2");
    expect(api.getCachedChatRecords("group")).toBeNull();
    stamp = "b";
    expect(api.chatDeleteVersion("group")).toBe(0);
  });
  it("stores pagination metadata and removes it with empty or evicted windows", () => {
    const api = loadUtsClass("utils/im/imChatCache.uts", "({getCachedChatRecords, setCachedChatRecords, getCachedChatHasMore})", { getImSessionStamp: () => "a" });
    api.setCachedChatRecords("group", [{ msgId: "1" }], true);
    expect(api.getCachedChatHasMore("group")).toBe(true);
    api.setCachedChatRecords("group", [{ msgId: "1" }], false);
    expect(api.getCachedChatHasMore("group")).toBe(false);
    api.setCachedChatRecords("group", [], false);
    expect(api.getCachedChatRecords("group")).toBeNull();
    expect(api.getCachedChatHasMore("group")).toBeNull();
  });
  it("limits message windows and discards old-account data", () => {
    let stamp = "a";
    const api = loadUtsClass("utils/im/imChatCache.uts", "({getCachedChatRecords, setCachedChatRecords, getCachedChatScroll, setCachedChatScroll, getCachedChatHasMore})", { getImSessionStamp: () => stamp });
    const page = Array.from({ length: 40 }, (_, i) => ({ msgId: String(40 - i) }));
    api.setCachedChatRecords("1", page, false);
    expect(api.getCachedChatRecords("1")).toEqual(page);
    expect(api.getCachedChatHasMore("1")).toBe(false);
    api.setCachedChatRecords("1", [...page, { msgId: "older" }], false);
    expect(api.getCachedChatRecords("1")).toEqual(page);
    expect(api.getCachedChatHasMore("1")).toBe(true);
    api.setCachedChatScroll("1", { anchorId: "10", distBottom: 1000 });
    stamp = "b";
    expect(api.getCachedChatRecords("1")).toBeNull();
    expect(api.getCachedChatScroll("1")).toBeFalsy();
    for (let i = 0; i < 4; i++) api.setCachedChatRecords(String(i), [{ msgId: String(i) }]);
    expect(api.getCachedChatRecords("0")).toBeNull();
    expect(api.getCachedChatRecords("3")).toHaveLength(1);
  });
});
