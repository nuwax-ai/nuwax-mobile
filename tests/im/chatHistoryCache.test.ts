import { afterEach, expect, it, vi } from "vitest";
import { ChatHistoryRange, chatHistoryKeepRange, chatHistoryPageAt, chatHistoryRestoreCursor } from "@/utils/im/chatHistoryWindow.uts";
import { ImRowWindow } from "@/utils/im/rowWindow.uts";
import { parkHistoryRow } from "@/pages/message/components/chat-view-model/history-row.uts";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";

const loadCache = (platform: string) => loadUtsClass("pages/message/components/chat-view-runtime/chat-history-cache.uts", "ChatHistoryCache", {
  ChatHistoryRange, chatHistoryKeepRange, chatHistoryPageAt, chatHistoryRestoreCursor, ImRowWindow, parkHistoryRow,
  toRaw: (rows: ImMsgRow[]) => rows,
  readString: (row: Record<string, unknown>, key: string) => String(row[key] ?? ""),
  mergeAgentStatusItems: () => null,
}, platform);

function fixture(interleaved = false, platform = "APP-ANDROID") {
  const Cache = loadCache(platform);
  vi.useFakeTimers();
  const original = Array.from({ length: 500 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: `m${i}`, seq: i * 3 + 10, sendTime: i, bodyText: `body ${i}`, imageUrl: `image-${i}`,
  }));
  if (interleaved) [original[200].sendTime, original[219].sendTime] = [219, 200];
  const messages = { value: original.slice().sort((a, b) => a.sendTime - b.sendTime) };
  const chatScrolling = { value: false };
  const chatRenderProtected = { value: false };
  const session = { isChatActive: () => true, convId: { value: "conversation" } };
  const fetchPage = vi.fn(async (_convId: string, before: number, limit: number) => ({
    records: original.filter(row => row.seq < before).slice(-limit).map(row => ({ ...row, convId: "conversation" })),
  }));
  const keepHistoryRow = vi.fn((id: string) => id === "m256");
  const cache = new Cache({
    session,
    timeline: {
      messages, chatScrolling, chatRenderProtected, applyHistoryRowBodies: (changes: Map<number, ImMsgRow>) => {
        changes.forEach((row, index) => { messages.value[index] = row; });
      }, chatRowIndices: new Map(messages.value.map((row, i) => [row.msgId, i])),
      isChatVideoPinned: () => false,
      rememberHistoryRowHeight: (index: number) => 67 + index % 20,
      chatHistoryFetcher: fetchPage,
    },
    media: { playingAudioId: { value: "m253" } },
    messageActions: { keepHistoryRow },
    presentation: { readMsgRow: (record: ImMsgRow) => Object.assign(new ImMsgRow(), record) },
  }, 20);
  const move = async (start: number) => {
    cache.update(new ImRowWindow(start, start + 12, 0, 0));
    await vi.runAllTimersAsync();
    expect(cache.measurements()).toContain("resident_rows=" + messages.value.filter(row => row.historyReservedHeight <= 0).length + " ");
  };
  return { cache, move, fetchPage, original, messages, session, chatScrolling, chatRenderProtected };
}

afterEach(() => vi.useRealTimers());

it("bounds resident history and restores the same messages through three 500-row round trips", async () => {
  const { move, fetchPage, original, messages } = fixture();
  const list = messages.value;
  const positions = [0, 93, 241, 379, 488];
  for (let round = 0; round < 3; round++) {
    for (const index of [...positions].reverse().concat(positions.slice(1))) {
      await move(index);
      expect(messages.value).toBe(list);
      expect(messages.value[index].bodyText).toBe(original[index].bodyText);
      expect(messages.value[index].msgId).toBe(original[index].msgId);
      expect(messages.value.filter(row => row.historyReservedHeight <= 0).length).toBeLessThanOrEqual(142);
      expect(messages.value.map(row => row.msgId)).toEqual(original.map(row => row.msgId));
    }
  }
  expect(messages.value[0]).toMatchObject({ bodyText: "", imageUrl: "", historyReservedHeight: 67 });
  expect(messages.value[253].bodyText).toBe("body 253");
  expect(messages.value[256].bodyText).toBe("body 256");
  expect(fetchPage.mock.calls.some(([, cursor]) => cursor === original[19].seq + 1)).toBe(true);
  expect(fetchPage.mock.calls.some(([, cursor]) => cursor === original[379].seq + 1)).toBe(true);
});

it("restores a time-ordered page whose highest sequence is not the last row", async () => {
  const { move, fetchPage, messages, original, chatScrolling, chatRenderProtected } = fixture(true);
  chatRenderProtected.value = true;
  await move(488);
  fetchPage.mockClear();
  chatScrolling.value = true;
  await move(200);
  expect(fetchPage).toHaveBeenCalledTimes(1);
  expect(messages.value[200].bodyText).toBe(original[219].bodyText);
  expect(messages.value[219].bodyText).toBe(original[200].bodyText);
});

it("滚动中先恢复当前窗口和滑动方向的相邻页，停稳再补另一侧", async () => {
  const { cache, move, fetchPage, messages, chatScrolling } = fixture();
  await move(488);
  fetchPage.mockClear();
  chatScrolling.value = true;
  await move(200);
  expect(messages.value[200].bodyText).toBe("body 200");
  expect(messages.value[180].bodyText).toBe("body 180");
  expect(messages.value[220].historyReservedHeight).toBeGreaterThan(0);
  expect(fetchPage).toHaveBeenCalledTimes(2);
  await move(209);
  expect(messages.value[240].historyReservedHeight).toBeGreaterThan(0);
  await move(220);
  expect(messages.value[240].bodyText).toBe("body 240");

  chatScrolling.value = false;
  cache.update(new ImRowWindow(200, 212, 0, 0));
  await vi.runAllTimersAsync();
  expect(messages.value[180].bodyText).toBe("body 180");
  expect(messages.value[220].bodyText).toBe("body 220");
});

it("discards responses from an invalidated page and keeps newer revocations", async () => {
  const { cache, move, fetchPage, original, messages } = fixture();
  await move(488);
  const cold = messages.value[0];
  cold.revoked = true;
  cold.revisionAt = 11;
  await move(0);
  expect(messages.value[0]).toMatchObject({ revoked: true, bodyText: "", revisionAt: 11 });
  expect(messages.value[1].bodyText).toBe("body 1");
  let respond!: (data: object) => void;
  fetchPage.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  cache.update(new ImRowWindow(240, 252, 0, 0));
  await vi.advanceTimersByTimeAsync(24);
  cache.reset();
  respond({ records: [{ ...original[240], convId: "conversation" }] });
  await vi.runAllTimersAsync();
  expect(messages.value[240].historyReservedHeight).toBeGreaterThan(0);
});

it("rehydrates recently paged messages from the bounded serialized cache without waiting for a request", async () => {
  const { cache, move, original, fetchPage, messages } = fixture();
  cache.rememberRecords(original.map(row => ({ ...row, convId: "conversation" })));
  await move(488);
  expect(messages.value[0].historyReservedHeight).toBeGreaterThan(0);
  await move(0);
  expect(messages.value[0].bodyText).toBe(original[0].bodyText);
  expect(fetchPage).not.toHaveBeenCalled();
  expect(Number(cache.measurements().match(/history_record_chars=(\d+)/)?.[1])).toBeLessThanOrEqual(2 * 1024 * 1024);
});

it("reindexes an in-place cold-row edit and a changed list length", async () => {
  const { cache, messages, original, move } = fixture();
  await move(488);
  expect(messages.value[0].historyReservedHeight).toBeGreaterThan(0);
  cache.forgetRecord(original[0].msgId);
  messages.value[0] = Object.assign(new ImMsgRow(), original[0], { bodyText: "edited", revisionAt: 42 });
  await move(488);
  expect(messages.value[0].historyReservedHeight).toBeGreaterThan(0);
  messages.value.pop();
  await move(487);
  expect(messages.value.at(-1)?.msgId).toBe("m498");
});

it("iOS 折返先恢复当前窗口已缓存的正文，不等另一页请求，也不恢复过期或未入窗的行", async () => {
  const { cache, move, fetchPage, messages, original, chatScrolling } = fixture(false, "APP-IOS");
  await move(488);
  cache.rememberRecords(original.slice(0, 12).map(row => ({ ...row, convId: "conversation" })));
  let respond!: (value: object) => void;
  fetchPage.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  chatScrolling.value = true;
  cache.update(new ImRowWindow(240, 252, 0, 0));
  await vi.advanceTimersByTimeAsync(24);
  messages.value[3].revoked = true;
  messages.value[5].revisionAt = 7;
  messages.value[7].seq++;
  const next = new ImRowWindow(2, 10, 0, 0);
  cache.restoreEnteringRows(next);
  cache.update(next);
  expect(messages.value[2].bodyText).toBe("body 2");
  expect(messages.value[9].bodyText).toBe("body 9");
  for (const index of [1, 3, 5, 7, 10]) expect(messages.value[index].historyReservedHeight).toBeGreaterThan(0);
  expect(fetchPage).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(24);
  respond({ records: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(messages.value[2].bodyText).toBe("body 2");
  cache.reset();
});

it("iOS 持续上翻提前一页恢复，内存保护仍限于当前页", async () => {
  const { move, messages, chatScrolling, chatRenderProtected } = fixture(false, "APP-IOS");
  await move(488);
  chatScrolling.value = true;
  await move(217);
  expect(messages.value[197].bodyText).toBe("body 197");
  expect(messages.value[179].historyReservedHeight).toBeGreaterThan(0);
  chatRenderProtected.value = true;
  await move(57);
  expect(messages.value[57].bodyText).toBe("body 57");
  expect(messages.value[37].historyReservedHeight).toBeGreaterThan(0);
});

it("iOS 上翻先恢复靠近视口的缓存，折返时取消原方向剩余预取", async () => {
  const { cache, move, fetchPage, messages, original, chatScrolling, chatRenderProtected } = fixture(false, "APP-IOS");
  await move(488);
  chatScrolling.value = true;
  chatRenderProtected.value = true;
  await move(240);
  cache.rememberRecords(original.slice(220, 240).map(row => ({ ...row, convId: "conversation" })));
  fetchPage.mockClear();
  chatRenderProtected.value = false;
  cache.update(new ImRowWindow(240, 252, 0, 0));
  await vi.advanceTimersByTimeAsync(24);
  expect(messages.value[239].bodyText).toBe("body 239");
  expect(messages.value[220].historyReservedHeight).toBeGreaterThan(0);
  expect(fetchPage).not.toHaveBeenCalled();
  cache.update(new ImRowWindow(241, 253, 0, 0));
  await vi.advanceTimersByTimeAsync(48);
  expect(messages.value[220].historyReservedHeight).toBeGreaterThan(0);
  cache.reset();
});
