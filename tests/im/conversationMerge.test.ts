import { loadUtsClass } from "./runtimeHarness";
import { it, expect, vi } from "vitest";
import { ImConvRow } from "@/pages/message/components/im-row-models.uts";
import { ConversationSnapshot, ConversationPrefix, ConversationChanges, preserveConversationPreview, sameConversationRow } from "@/pages/message/components/conversation-list-refresh.uts";

function row(convId: string, lastMsgSeq = 1, patch: Partial<ImConvRow> = {}) {
  return Object.assign(new ImConvRow(), { convId, lastMsgSeq, lastMsgAt: lastMsgSeq * 100, lastMsgDigest: "d" + lastMsgSeq }, patch);
}

it("keeps one non-empty identity and takes newer fields across overlapping batches", () => {
  const snapshot = new ConversationSnapshot();
  expect(snapshot.append([row(""), row("a"), row("b")], "next")).toBe(true);
  expect(snapshot.append([row("b", 5), row("a", 0), row("c")], "")).toBe(true);
  expect(snapshot.rows.map(r => [r.convId, r.lastMsgSeq])).toEqual([["a", 1], ["b", 5], ["c", 1]]);
});

it("holds the last confirmed setting through a stale response and allows later changes", () => {
  const changes = new ConversationChanges();
  const old = changes.begin("pin:a");
  const current = changes.begin("pin:a");
  expect(changes.finish("pin:a", current, true, true)).toBe(true);
  expect(changes.finish("pin:a", old, true, false)).toBe(false);
  const stale = row("a");
  changes.apply(stale);
  expect(stale.topFlag).toBe(true);
  changes.apply(row("a", 1, { topFlag: true }));
  const remote = row("a");
  changes.apply(remote);
  expect(remote.topFlag).toBe(false);
  changes.remove(row("a", 5));
  expect(changes.accepts("a", 5)).toBe(false);
  expect(changes.accepts("a", 6)).toBe(true);
});

it("keeps newer message state without hiding profile edits and reuses equal rows", () => {
  const current = row("a", 5, { unreadCount: 7, unreadKnown: true });
  const stale = row("a", 1, { displayName: "new name" });
  preserveConversationPreview(stale, current);
  expect(stale).toMatchObject({ lastMsgSeq: 5, lastMsgDigest: "d5", unreadCount: 7, displayName: "new name" });
  expect(sameConversationRow(stale, current)).toBe(false);
  const same = row("a", 5);
  preserveConversationPreview(same, current);
  expect(sameConversationRow(same, current)).toBe(true);
  same.draftRevision++;
  expect(sameConversationRow(same, current)).toBe(false);
  const edited = row("a", 5, { lastMsgDigest: "edited", unreadCount: 0, unreadKnown: true });
  preserveConversationPreview(edited, current);
  expect(edited).toMatchObject({ lastMsgDigest: "edited", unreadCount: 0 });
});

function cacheFixture() {
  let account = "first";
  let value = "";
  const write = vi.fn((_key, json) => { value = json; });
  const cache = loadUtsClass("utils/im/imListCache.uts",
    "({ readImConvCache, saveImConvWindow, saveImConvCache, ImConvListCachePayload, IM_CONV_CACHE_PAGES })", {
      getAuthSessionIdentity: () => account, UTSJSONObject: class {}, apiResData: data => data,
      uni: { getStorageSync: () => value, setStorageSync: write },
    });
  return { ...cache, write, switchAccount: () => { account = "second"; } };
}

it("keeps the first cursor independent of the bounded cached prefix and filters legacy collisions", () => {
  const f = cacheFixture();
  const prefix = new ConversationPrefix();
  for (const id of ["a", "b", "c", "d"]) prefix.append([row(id)], id, f.IM_CONV_CACHE_PAGES);
  expect(prefix.ids).toEqual(["a", "b", "c"]);
  const payload = Object.assign(new f.ImConvListCachePayload(), {
    firstCount: prefix.firstCount, firstCursor: prefix.firstCursor, depth: prefix.depth, nextCursor: prefix.cursor,
    records: prefix.ids.map(convId => ({ convId })),
  });
  f.saveImConvWindow(payload);
  expect(f.readImConvCache()).toMatchObject({ depth: 1, records: [{convId: "a"}], nextCursor: "a" });
  expect(f.readImConvCache(true)).toMatchObject({ depth: 3, records: payload.records, nextCursor: "c" });
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(5000);
    f.saveImConvWindow(payload);
    expect(f.write).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
  f.saveImConvCache({ records: [row("a"), row("a", 2), row("")], nextCursor: "new" });
  expect(f.readImConvCache(true)).toMatchObject({ depth: 1, records: [{convId:"a", lastMsgSeq:2}], nextCursor:"new" });
  f.switchAccount();
  expect(f.readImConvCache(true)).toBeNull();
});

it("falls back to the first cursor when the extra cached batch is too large", () => {
  const f = cacheFixture();
  f.saveImConvWindow({ firstCount: 1, firstCursor: "one", depth: 2, nextCursor: "two",
    records: [{convId:"1"}, {convId:"2", lastMsgDigest:"x".repeat(710000)}] });
  expect(f.readImConvCache(true)).toMatchObject({ depth: 1, nextCursor: "one", records: [{convId:"1"}] });
});
