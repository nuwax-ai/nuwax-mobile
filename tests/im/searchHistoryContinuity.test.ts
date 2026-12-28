import { expect, it, vi } from "vitest";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";

function scenario(deleted: (seq: number) => boolean = () => false) {
  const rows = Array.from({ length: 1000 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), seq: i + 1, sendTime: i + 1, convId: "group",
  }));
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    readString: (row, key) => String(row[key] ?? ""),
    readNumber: (row, key, fallback) => Number(row[key] ?? fallback),
    readBool: (row, key) => row[key] === true,
    parseAgentStatusDetail: () => [],
    createListDiagnosticPerformance: () => ({ startData: () => 0 }),
  }, "APP-ANDROID");
  const timeline = new Timeline({
    session: { pageVisible: true, convId: { value: "group" }, isChatCurrent: () => true, isChatActive: () => true, chatUiTimerCount: () => 0 },
    media: { scheduleChatMediaRefresh: vi.fn() }, presentation: { readMsgRow: row => row },
    gestures: { pullEntryDialog: false },
    realtime: { recomputeAgentP2pMarks: vi.fn(), refreshReadStatus: vi.fn(), reportReadIfNeeded: vi.fn() },
  });
  timeline.messages.value = rows.slice(-20);
  const fetch = vi.fn(async (_conv: string, before: number, limit: number) => {
    const raw = rows.filter(row => row.seq < before).slice(-limit);
    return { records: raw.filter(row => !deleted(row.seq)), nextCursor: String(raw[0]?.seq ?? ""), hasMore: raw.length === limit };
  });
  timeline.chatHistoryFetcher = fetch;
  // The native scroller reports the visible range. All data/lookup/merge paths are real.
  function show(seq: number) {
    const index = timeline.messages.value.findIndex((r: ImMsgRow) => r.seq === seq);
    timeline.chatRenderWindow.value = { start: index, end: index + 8 };
  }
  timeline.scrollToAnchorWithSettle = (id: string) => show(Number(id.slice(4)));
  for (const name of ["beginLocateLoading", "endLocateLoading", "cancelSettle", "flashHighlight", "verifyAnchorPlaced"]) timeline[name] = vi.fn();
  return { timeline, rows, fetch, show, sequences: (): number[] => timeline.messages.value.map((r: ImMsgRow) => r.seq) };
}

it("reads from search hit 100 through 1000 across the gap without skipping or duplicating a message", async () => {
  const { timeline, fetch, show, sequences } = scenario();
  timeline.pendingJumpId = "100";
  await timeline.jumpToMsg("100", 100);
  expect(fetch.mock.calls.map(call => call[1])).toEqual([101, 141]);
  expect(sequences().slice(29, 50)).toEqual(Array.from({length: 21}, (_, i) => 100 + i));
  for (let seq = 140; seq < 980; seq += 40) {
    expect(timeline.historyGaps.has(seq)).toBe(true);
    show(seq);
    timeline.historyGaps.prefetchVisible();
    await Promise.resolve();
    expect(sequences()).toContain(seq + 1);
  }
  expect(timeline.historyGaps.intervals.value).toEqual([]);
  expect(sequences()).toEqual(Array.from({length: 930}, (_, i) => 71 + i));
});

it("splits a gap on a second jump and resumes a failed probe across filtered pages", async () => {
  const deleted = (seq: number) => seq > 100 && seq < 470;
  const { timeline, fetch, sequences } = scenario(deleted);
  await timeline.fetchJumpWindow(100);
  await timeline.fetchJumpWindow(530);
  expect(timeline.historyGaps.intervals.value.map(gap => [gap.after, gap.before])).toEqual([[100, 501], [530, 981]]);
  fetch.mockResolvedValueOnce(null);
  await timeline.historyGaps.load(100);
  expect(timeline.historyGaps.has(100)).toBe(true);
  expect(timeline.historyGaps.failedAfter).toBe(100);
  for (let page = 0; page < 60 && timeline.historyGaps.intervals.value.length; page++) {
    await timeline.historyGaps.load(timeline.historyGaps.intervals.value[0].after);
  }
  expect(timeline.historyGaps.intervals.value).toEqual([]);
  expect(sequences()).toEqual(Array.from({length: 930}, (_, i) => i + 71).filter(seq => !deleted(seq)));
});

it("stops the rendered list at the gap on slow or failed requests and lets the reader return to latest", async () => {
  const { timeline, fetch, rows } = scenario();
  let reply!: (page: unknown) => void;
  fetch.mockImplementationOnce(async () => ({ records: rows.slice(70, 100), nextCursor: "71", hasMore: true }));
  fetch.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  timeline.pendingJumpId = "100";
  await timeline.jumpToMsg("100", 100);
  const rendered = () => {
    timeline.chatRenderWindow.value = {start: 0, end: timeline.messages.value.length};
    return timeline.chatRows.value.entries.filter(entry => entry.message != null).map(entry => entry.message.seq);
  };
  expect(rendered().at(-1)).toBe(100);
  reply(null);
  await Promise.resolve();
  expect(rendered().at(-1)).toBe(100);
  await timeline.historyGaps.load(100);
  expect(rendered().at(-1)).toBe(140);
  timeline.scrollToAnchorWithSettle = vi.fn();
  timeline.scrollToBottom();
  expect(timeline.scrollToAnchorWithSettle).toHaveBeenCalledWith("chat-bottom", false);
  expect(rendered().at(-1)).toBe(1000);
});

it("keeps a continuation when its boundary message is deleted", async () => {
  const { timeline, rows, sequences } = scenario();
  rows[99].sendTime = 75;
  await timeline.fetchJumpWindow(100);
  timeline.historyGaps.readFrom(100);
  expect(sequences().slice(0, timeline.historyGaps.renderCount()).at(-1)).toBe(99);
  const index = sequences().indexOf(100);
  timeline.historyGaps.deleting(index);
  timeline.messages.value.splice(index, 1);
  expect(timeline.historyGaps.readBoundary.value).toBe(99);
  expect(timeline.historyGaps.has(99)).toBe(true);
});
