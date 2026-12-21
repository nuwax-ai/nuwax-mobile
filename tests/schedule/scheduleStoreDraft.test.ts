import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

function harness() {
  const storage = new Map<string, string>();
  const uni = {
    getStorageSync: (key: string): unknown => storage.get(key) ?? "",
    setStorageSync: (key: string, value: string): void => { storage.set(key, value); },
    removeStorageSync: (key: string): void => { storage.delete(key); },
  };
  const loaded = loadUtsClass(
    "utils/scheduleStore.uts",
    "({ ScheduleEvent, loadScheduleEvents, appendScheduleEvent, saveScheduleEvent, removeScheduleEvent })",
    { uni, REPEAT_MODE_DAILY: "daily", scheduleRepeatMatchesDay: () => false },
    "H5",
  );
  return { ...loaded, uni };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("本地日程草稿序列化失败只丢缓存，不向调用方抛错", () => {
  const h = harness();
  const event = new h.ScheduleEvent();
  event.id = "e1";
  event.title = "评审";
  event.startDate = "2026-12-21";
  event.endDate = "2026-12-21";
  vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
    throw new Error("serialize failed");
  });
  expect(() => h.appendScheduleEvent(event)).not.toThrow();
  expect(h.loadScheduleEvents()).toEqual([]);
});

it("存储写入失败不向日程操作抛错，旧缓存保持不变", () => {
  const h = harness();
  const first = new h.ScheduleEvent();
  first.id = "e1";
  first.title = "旧日程";
  first.startDate = "2026-12-21";
  first.endDate = "2026-12-21";
  h.appendScheduleEvent(first);
  const next = new h.ScheduleEvent();
  next.id = "e2";
  next.title = "新日程";
  next.startDate = "2026-12-22";
  next.endDate = "2026-12-22";
  vi.spyOn(h.uni, "setStorageSync").mockImplementation(() => {
    throw new Error("quota exceeded");
  });
  expect(() => h.appendScheduleEvent(next)).not.toThrow();
  const saved = h.loadScheduleEvents();
  expect(saved).toHaveLength(1);
  expect(saved[0].id).toBe("e1");
});

it("本地日程草稿落盘后可读回", () => {
  const h = harness();
  const event = new h.ScheduleEvent();
  event.id = "e2";
  event.title = "评审";
  event.startDate = "2026-12-22";
  event.endDate = "2026-12-22";
  h.appendScheduleEvent(event);
  const saved = h.loadScheduleEvents();
  expect(saved).toHaveLength(1);
  expect(saved[0].id).toBe("e2");
  expect(saved[0].title).toBe("评审");
});
