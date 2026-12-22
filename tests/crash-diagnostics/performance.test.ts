import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  configureDiagnosticFrameScheduler,
  createListDiagnosticPerformance,
  startDiagnosticTabResponse,
} from "@/utils/diagnostics/performance.uts";
import { PullGestureDiagnostics } from "@/utils/diagnostics/pullGesture.uts";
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

it("correlates pull stages and delayed outcomes without logging each move", () => {
  const pull = new PullGestureDiagnostics();
  fixture.enabled = false;
  pull.start(false, false, false, 0);
  pull.reject("entry_not_ready");
  pull.move(210, false, false);
  fixture.enabled = true;
  pull.record("commit");
  expect(fixture.record).not.toHaveBeenCalled();
  pull.reject("missing_agent_target");
  pull.start(true, true, false, 3);
  now += 12;
  pull.move(60, true, true);
  pull.move(210, false, false);
  expect(fixture.record).toHaveBeenCalledTimes(2);
  now += 150;
  pull.record("wait", "reason=component_pending");
  now += 80;
  pull.record("ready", "reason=component_initialized");
  const report = pull.outcomeReporter()!;
  pull.record("commit");
  pull.record("cancel");
  pull.start(false, true, true, 4);
  report("entered");
  report("entered");
  const records = fixture.record.mock.calls.map((call) => call[2] as string);
  expect(records.map((record) => record.split(" ")[0])).toEqual([
    "stage=rejected", "stage=start", "stage=wait", "stage=ready", "stage=commit", "stage=start", "stage=entered",
  ]);
  const interaction = records[1].split(" ")[1];
  expect(records[1]).toContain("generation=3");
  expect(records[1]).toContain("prepared=1 ready=0");
  expect(records[2]).toContain("moves=2 first_ms=12 peak_px=210 elapsed_ms=162");
  expect(records[2]).toContain("missing_shell=1 missing_chat=1 reason=component_pending");
  expect([...records.slice(2, 5), records[6]].every((record) => record.includes(interaction))).toBe(true);
  expect(records[5]).not.toContain(interaction + " ");
});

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
  const { chatForegroundPressure, observeChatFlush } = await import("@/utils/im/chatFlushPressure.uts");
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
  expect(chatForegroundPressure.value).toBe(false);

  list.observeWindowFlush(now);
  list.setStage("hidden");
  now += 730;
  await Promise.resolve();
  expect(onFlush).toHaveBeenCalledTimes(1);
  expect(chatForegroundPressure.value).toBe(false);

  list.setStage("visible");
  list.observeWindowFlush(now);
  now += 730;
  await Promise.resolve();
  expect(onFlush).toHaveBeenCalledTimes(2);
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

it("records degradation only after two consecutive independent slow flushes in the same foreground", async () => {
  vi.resetModules();
  const { observeChatFlush } = await import("@/utils/im/chatFlushPressure.uts");
  const flush = (start: number, end: number, foreground: number) =>
    observeChatFlush(start, end, foreground, "1000-1", "preloaded");
  flush(1000, 1727, 1);
  flush(1100, 1728, 1); // Same update batch.
  flush(2000, 2500, 1); // Exactly at the threshold is healthy.
  flush(2600, 3300, 1);
  flush(3500, 4200, 2); // A different foreground session.
  flush(20000, 20750, 2); // Previous slow sample aged out.
  expect(fixture.record).not.toHaveBeenCalled();
  flush(20800, 21527, 2);
  flush(21600, 22327, 2);
  expect(fixture.record).toHaveBeenCalledExactlyOnceWith("chat_flush_degraded", "/pages/message/chat",
    "flush_ms=727 threshold_ms=500 consecutive=2 foreground=2 list_instance=1000-1 stage=preloaded");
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

it("samples mounted chat rows at commit without changing the initial data count or timing", async () => {
  let mounted = 0;
  const list = createListDiagnosticPerformance("/pages/message/chat", null, () => mounted);
  list.start();
  now += 40;
  list.timedDataReady("cache", 20, now, now, 20);
  mounted = 8;
  now += 70;
  await Promise.resolve();
  expect(fixture.record).toHaveBeenCalledWith("list_initial_data", "/pages/message/chat",
    expect.stringMatching(/rows=20 ui_commit_ms=110 .*rendered_rows=8 .*flush_ms=70/));
});
