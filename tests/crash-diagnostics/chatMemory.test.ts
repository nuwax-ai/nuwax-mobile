import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

afterEach(() => vi.useRealTimers());

it.each(["APP-HARMONY", "APP-IOS", "APP-ANDROID"])("limits page samples but captures a preload burst and warning on %s", async platform => {
  vi.useFakeTimers();
  let revision = 1;
  const sink = vi.fn();
  const read = vi.fn(async () => "rss_kb=2000");
  const observe = loadUtsClass("utils/diagnostics/appMemory.uts", "observeAppMemory", {
    readDiagnosticChatMemory: read, canRecordLocalDiagnosticLogs: () => true,
    localDiagnosticSettingsRevision: () => revision,
  }, platform);
  const emit = (name: string, measurements = "") =>
    observe({ name, measurements, route: "pages/message/message", time: Date.now() }, sink);
  const preload = () => emit("custom.perf.chat_lifecycle", "list_instance=secret entry=pull stage=preloaded event=init rows=0");
  emit("page_show");
  await vi.advanceTimersByTimeAsync(100);
  emit("page_show");
  preload();
  emit("custom.perf.chat_lifecycle", "entry=pull event=dispose rows=20");
  await vi.advanceTimersByTimeAsync(650);
  preload();
  await vi.advanceTimersByTimeAsync(50);
  expect(sink).toHaveBeenCalledTimes(2);
  expect(sink.mock.lastCall![0].measurements).toMatch(/trigger=preload_burst .*chat_init=2 chat_dispose=1 preloads=2/);
  expect(JSON.stringify(sink.mock.calls)).not.toContain("secret");
  emit("app_memory_warning");
  await vi.advanceTimersByTimeAsync(0);
  expect(sink.mock.lastCall![0].measurements).toContain("trigger=warning");
  emit("app_background");
  await vi.advanceTimersByTimeAsync(20000);
  emit("page_show");
  expect(read).toHaveBeenCalledTimes(3);
  emit("app_foreground");
  revision++;
  await vi.advanceTimersByTimeAsync(0);
  expect(sink).toHaveBeenCalledTimes(3);
  emit("page_show");
  await vi.advanceTimersByTimeAsync(0);
  expect(sink.mock.lastCall![0].measurements).toContain("chat_init=0 chat_dispose=0 preloads=0");
});

function sampler(read: () => Promise<string>) {
  const samples: string[] = [];
  return loadUtsClass("utils/diagnostics/portable.uts", `(() => {
    recordPortableDiagnosticEvent = (_name, _status, _route, _time, _err, fields) => samples.push(fields);
    enabled = true;
    return { notify: observeChatActivity, samples, disable: () => { enabled = false; stopChatMemory(); } };
  })()`, { readDiagnosticChatMemory: read, samples }, "APP-HARMONY");
}

it("密集点击共享一条采样链，静置一分钟后停止，后台不再采集", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => "vm_used_kb=1024 rss_kb=2048");
  const meter = sampler(read);
  for (let i = 0; i < 30; i++) meter.notify("custom.im.vote_card");
  await vi.advanceTimersByTimeAsync(60000);
  expect(meter.samples).toHaveLength(13);
  expect(meter.samples.at(-1)).toContain("idle_ms=60000");
  expect(vi.getTimerCount()).toBe(0);
  meter.notify("app_background");
  meter.notify("custom.perf.chat_lifecycle");
  expect(read).toHaveBeenCalledTimes(13);
  meter.notify("app_foreground");
  meter.notify("custom.perf.chat_lifecycle");
  await vi.advanceTimersByTimeAsync(0);
  expect(meter.samples).toHaveLength(14);
  meter.notify("app_background");
  expect(vi.getTimerCount()).toBe(0);
});

it("关闭诊断时丢弃仍在读取的进程数据", async () => {
  vi.useFakeTimers();
  let resolve!: (fields: string) => void;
  const meter = sampler(() => new Promise<string>(finish => { resolve = finish; }));
  meter.notify("custom.perf.chat_lifecycle");
  meter.disable();
  resolve("vm_used_kb=1024");
  await vi.advanceTimersByTimeAsync(10000);
  expect(meter.samples).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it("鸿蒙堆上限只查询一次，失败不影响已有内存采样", async () => {
  const getLimit = vi.fn(() => ({ vmHeapLimit: 524288n }));
  const hidebug = {
    getAppVMMemoryInfo: () => ({ heapUsed: 1024n, totalHeap: 2048n }),
    getAppMemoryLimit: getLimit,
    getNativeHeapAllocatedSize: () => 4096n,
    getAppNativeMemInfoAsync: async () => ({ rss: 4096, pss: 3072 }),
  };
  const read = loadUtsClass("uni_modules/nuwax-diagnostic-logs/utssdk/app-harmony/DiagnosticMemory.ets", "readChatMemory", {
    hidebug, deviceInfo: { sdkApiVersion: 20 },
  });
  expect(await read()).toContain("vm_limit_kb=524288");
  expect(await read()).toContain("vm_used_kb=1024");
  expect(getLimit).toHaveBeenCalledTimes(1);

  const unavailable = loadUtsClass("uni_modules/nuwax-diagnostic-logs/utssdk/app-harmony/DiagnosticMemory.ets", "readChatMemory", {
    hidebug: { ...hidebug, getAppMemoryLimit: () => { throw new Error("unavailable"); } },
    deviceInfo: { sdkApiVersion: 20 },
  });
  expect(await unavailable()).toContain("vm_used_kb=1024");
  expect(await unavailable()).not.toContain("vm_limit_kb");
});
