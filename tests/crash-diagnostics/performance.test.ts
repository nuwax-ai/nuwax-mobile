import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  configureDiagnosticFrameScheduler,
  createListDiagnosticPerformance,
  startDiagnosticTabResponse,
} from "@/utils/diagnostics/performance.uts";

const fixture = vi.hoisted(() => ({
  enabled: true,
  background: false,
  foreground: { value: 0 },
  record: vi.fn(),
}));

vi.mock("vue", () => ({
  nextTick: (callback: () => void) => Promise.resolve().then(callback),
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
