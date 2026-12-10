import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  configureDiagnosticFrameScheduler,
  createListDiagnosticPerformance,
  finishDiagnosticTabResponse,
  startDiagnosticTabResponse,
} from "@/utils/diagnostics/performance.uts";
import { ChatPerformance } from "@/utils/diagnostics/chatPerformance.uts";

const fixture = vi.hoisted(() => ({
  enabled: true,
  background: false,
  foreground: { value: 0 },
  record: vi.fn(),
}));

vi.mock("vue", () => ({
  nextTick: (callback: () => void) => Promise.resolve().then(callback),
  ref: (value: unknown) => ({ value }),
  computed: (read: () => unknown) => ({ get value() { return read(); } }),
}));
vi.mock("@/utils/appLifecycle", () => ({
  isAppInBackground: () => fixture.background,
  appForegroundRevision: fixture.foreground,
}));
vi.mock("@/utils/diagnostics/reports", () => ({
  canRecordLocalDiagnosticLogs: () => fixture.enabled,
}));
vi.mock("@/utils/diagnostics/events", () => ({
  recordDiagnosticMeasurements: fixture.record,
}));

const message = "/pages/message/message";
const contacts = "/pages/union-record/union-record";
let now = 1000;

beforeEach(() => {
  now = 1000;
  fixture.enabled = true;
  fixture.background = false;
  fixture.foreground.value = 0;
  fixture.record.mockClear();
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => vi.restoreAllMocks());

function listFixture(route = message) {
  let nextId = 0;
  const frames = new Map<number, (time: number) => void>();
  configureDiagnosticFrameScheduler(
    (callback) => {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    },
    (id) => { frames.delete(id); },
  );
  const list = createListDiagnosticPerformance(route);
  return {
    list,
    frames,
    frame(time: number) {
      now = time;
      const callbacks = [...frames.values()];
      frames.clear();
      expect(callbacks).toHaveLength(1);
      callbacks[0](time);
    },
  };
}

it("does no frame sampling or reporting when local diagnostics are off", async () => {
  fixture.enabled = false;
  const { list, frames } = listFixture();
  list.start();
  list.dataReady("network", 10);
  list.scroll(now);
  expect(startDiagnosticTabResponse()).toBe(0);
  expect(frames.size).toBe(0);
  await Promise.resolve();
  expect(fixture.record).not.toHaveBeenCalled();
});

it("keeps local chat pressure observation active without logging consent", async () => {
  fixture.enabled = false;
  const onFlush = vi.fn();
  const list = createListDiagnosticPerformance("/pages/message/chat", onFlush);
  list.start();
  list.dataReady("cache", 20);
  now += 727;
  await Promise.resolve();
  expect(onFlush).toHaveBeenCalledExactlyOnceWith(1000, 1727, 0, list.listInstance, "");
  expect(fixture.record).not.toHaveBeenCalled();
});

it("observes two independent history window flushes and ignores duplicate or hidden work", async () => {
  vi.resetModules();
  const { chatForegroundPressure, observeChatFlush, pullChatWarmupPaused } = await import("@/utils/im/chatFlushPressure.uts");
  const onFlush = vi.fn(observeChatFlush);
  const list = createListDiagnosticPerformance("/pages/message/chat", onFlush);
  fixture.enabled = false;
  list.start();
  list.setStage("visible");
  list.observeWindowFlush(now);
  list.observeWindowFlush(now + 1);
  now += 730;
  await Promise.resolve();
  expect(onFlush).toHaveBeenCalledTimes(1);
  expect(pullChatWarmupPaused.value).toBe(false);

  list.observeWindowFlush(now);
  list.setStage("hidden");
  now += 730;
  await Promise.resolve();
  expect(onFlush).toHaveBeenCalledTimes(1);
  expect(pullChatWarmupPaused.value).toBe(false);

  list.setStage("visible");
  list.observeWindowFlush(now);
  now += 730;
  await Promise.resolve();
  expect(onFlush).toHaveBeenCalledTimes(2);
  expect(pullChatWarmupPaused.value).toBe(true);
  expect(chatForegroundPressure.value).toBe(true);
});

it("keeps pressure active until the chat confirms low water and keeps a system warning latched", async () => {
  vi.resetModules();
  const { applyChatForegroundPressure, chatForegroundPressure, recoverChatPressureAtLowWater } =
    await import("@/utils/im/chatFlushPressure.uts");

  applyChatForegroundPressure("thumbnail_budget");
  now += 1000;
  recoverChatPressureAtLowWater();
  expect(chatForegroundPressure.value).toBe(true);
  now += 10_000;
  expect(chatForegroundPressure.value).toBe(true);
  recoverChatPressureAtLowWater();
  expect(chatForegroundPressure.value).toBe(false);

  applyChatForegroundPressure("system_memory_warning");
  now += 10_000;
  recoverChatPressureAtLowWater();
  expect(chatForegroundPressure.value).toBe(true);
});

it("pauses warmup only after two consecutive independent slow flushes in the same foreground", async () => {
  vi.resetModules();
  const { observeChatFlush, pullChatWarmupPaused } = await import("@/utils/im/chatFlushPressure.uts");
  const flush = (start: number, end: number, foreground: number) =>
    observeChatFlush(start, end, foreground, "1000-1", "preloaded");
  flush(1000, 1727, 1);
  flush(1100, 1728, 1); // Same update batch.
  expect(pullChatWarmupPaused.value).toBe(false);
  flush(2000, 2500, 1); // Exactly at the threshold is healthy.
  flush(2600, 3300, 1);
  flush(3500, 4200, 2); // A different foreground session.
  flush(20000, 20750, 2); // Previous slow sample aged out.
  expect(pullChatWarmupPaused.value).toBe(false);
  expect(fixture.record).not.toHaveBeenCalled();
  flush(20800, 21527, 2);
  expect(pullChatWarmupPaused.value).toBe(true);
  flush(21600, 22327, 2);
  expect(fixture.record).toHaveBeenCalledExactlyOnceWith("chat_flush_degraded", "/pages/message/chat",
    "flush_ms=727 threshold_ms=500 consecutive=2 action=pause_pull_chat_warmup foreground=2 list_instance=1000-1 stage=preloaded");
});

it("times the first cached and network data commit separately and ignores later refreshes", async () => {
  const { list } = listFixture(contacts);
  list.start();
  now = 1005;
  const cacheStartedAt = list.startData();
  now = 1012;
  const cacheReceivedAt = list.startData();
  now = 1020;
  list.timedDataReady("cache", 200, cacheStartedAt, cacheReceivedAt, 39);
  now = 1032;
  await Promise.resolve();
  now = 1180;
  list.dataReady("network", 42);
  list.dataReady("network", 43);
  now = 1200;
  await Promise.resolve();
  const [cache, network] = fixture.record.mock.calls;
  expect(fixture.record).toHaveBeenCalledTimes(2);
  expect(cache.slice(0, 2)).toEqual(["list_initial_data", contacts]);
  expect(cache[2]).toContain("source=cache rows=200 ui_commit_ms=32");
  expect(cache[2]).toContain("rendered_rows=39 source_ms=7 prepare_ms=8 flush_ms=12");
  expect(network[2]).toContain("source=network rows=42 ui_commit_ms=200");
  expect(network[2].match(/list_instance=\S+/)?.[0]).toBe(cache[2].match(/list_instance=\S+/)?.[0]);
});

it("distinguishes simultaneous instances of the same list route", async () => {
  const first = listFixture().list;
  const second = listFixture().list;
  first.start();
  second.start();
  first.dataReady("cache", 50);
  second.dataReady("network", 50);
  await Promise.resolve();
  const instances = fixture.record.mock.calls.map((call) => call[2].match(/list_instance=\S+/)?.[0]);
  expect(instances).toHaveLength(2);
  expect(instances.every(Boolean)).toBe(true);
  expect(new Set(instances).size).toBe(2);
});

it("aggregates frame delays once per sampled scroll and rate limits the next sample", () => {
  const { list, frames, frame } = listFixture();
  list.scroll(now);
  frame(1016);
  frame(1032);
  frame(1072);
  frame(1088);
  frame(1104);
  expect(fixture.record).not.toHaveBeenCalled();
  frame(1120);
  expect(fixture.record.mock.calls).toEqual([
    ["list_scroll", message, expect.stringMatching(/^window_ms=120 frame_intervals=5 avg_interval_ms=21 max_interval_ms=40 intervals_ge_34ms=1 list_instance=\d+-\d+$/)],
  ]);
  list.scroll(1500);
  expect(frames.size).toBe(0);
  list.scroll(9000);
  expect(frames.size).toBe(1);
  list.stopScroll();
  expect(frames.size).toBe(0);
});

it("drops a queued list result on unmount and stops sampling after backgrounding", async () => {
  const { list, frames, frame } = listFixture();
  list.start();
  list.dataReady("cache", 10);
  list.dispose();
  await Promise.resolve();
  list.scroll(now);
  fixture.background = true;
  frame(1200);
  expect(frames.size).toBe(0);
  expect(fixture.record).not.toHaveBeenCalled();
});

it("keeps only the committed bottom-tab change and separately times an active-tab retap", async () => {
  let activePath = message;
  const current = () => activePath;
  const first = startDiagnosticTabResponse();
  now = 1008;
  activePath = contacts;
  finishDiagnosticTabResponse(first, message, contacts, current);
  const second = startDiagnosticTabResponse();
  now = 1015;
  activePath = message;
  finishDiagnosticTabResponse(second, contacts, message, current);
  now = 1045;
  await Promise.resolve();
  const retap = startDiagnosticTabResponse();
  now = 1048;
  finishDiagnosticTabResponse(retap, message, message, current);
  now = 1060;
  await Promise.resolve();
  expect(fixture.record.mock.calls).toEqual([
    ["tab_response", message, `from=${contacts} interaction=switch handler_ms=7 ui_commit_ms=37 queue_ms=0 coalesced=0`],
    ["tab_response", message, `from=${message} interaction=retap handler_ms=3 ui_commit_ms=15 queue_ms=0 coalesced=0`],
  ]);
});

it("separates queue time from handler time for a coalesced tab switch", async () => {
  const first = startDiagnosticTabResponse();
  now = 1080;
  finishDiagnosticTabResponse(first, message, contacts, () => contacts, 1075, 14);
  now = 1100;
  await Promise.resolve();
  expect(fixture.record).toHaveBeenCalledWith("tab_response", contacts,
    `from=${message} interaction=switch handler_ms=5 ui_commit_ms=100 queue_ms=75 coalesced=14`);
});

it("connects the first data timing to the stage at the point it was queued", async () => {
  fixture.foreground.value = 2;
  const { list } = listFixture();
  list.start();
  list.setStage("preloaded");
  list.dataReady("cache", 20);
  list.setStage("visible");
  await Promise.resolve();
  expect(fixture.record.mock.calls[0][2]).toContain("foreground=2 stage=preloaded");
});

it("aggregates added, removed and rebound row keys before disposal without recording identifiers", () => {
  const chat = new ChatPerformance("1000-2");
  chat.start(true, 6);
  chat.lifecycle("init", "preloaded", 0);
  chat.window("visible", 40, new Map([["slot:0", "private-id-a"], ["media:a", "private-id-b"]]));
  now = 1050;
  chat.window("visible", 1000, new Map([["slot:0", "private-id-c"], ["slot:1", "private-id-d"]]), 3, 48, 975, 12345);
  chat.lifecycle("hide", "preloaded", 60);
  chat.lifecycle("dispose", "preloaded", 60);
  const [init, firstWindow, lastWindow, hide, disposal] = fixture.record.mock.calls;
  expect(init[2]).toContain("entry=pull generation=6 stage=preloaded event=init rows=0 live=1");
  expect(firstWindow[2]).toContain("active_rows=2 peak_active_rows=2 updates=1 added_keys=2");
  expect(lastWindow[2]).toContain("updates=1 added_keys=1 removed_keys=1 rebound_keys=1");
  expect(lastWindow[2]).toContain("first_visible_index=975 retired_rows_total=12345");
  expect(lastWindow[2]).toMatch(/^[a-z0-9_.=/ -]{1,360}$/);
  expect(hide[2]).toContain("event=hide rows=60 live=1");
  expect(disposal[2]).toContain("event=dispose rows=60 live=0");
  expect(JSON.stringify(fixture.record.mock.calls)).not.toContain("private-id");
});

it("samples history-page timing and retains failures inside the sample interval", () => {
  const chat = new ChatPerformance("1000-3");
  chat.start(false, 0);
  now = 1400;
  chat.historyPage("visible", 40, 20, 1000, 1300, true);
  chat.historyPage("visible", 60, 20, 1000, 1300, true);
  chat.historyPage("visible", 60, 0, 1000, 1400, false);
  expect(fixture.record.mock.calls.map((call) => call[0])).toEqual(["chat_history_page", "chat_history_page"]);
  expect(fixture.record.mock.calls[0][2]).toContain("result=ok source_ms=300 apply_ms=100");
  expect(fixture.record.mock.calls[1][2]).toContain("result=failed source_ms=400 apply_ms=0");
  chat.lifecycle("dispose", "hidden", 60);
});
