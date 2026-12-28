import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const flags = { enabled: true, revision: 1, foreground: { value: 1 }, background: false };
  const read = vi.fn((_id: string, done: (s: string) => void) => done("1_1_0_0_1710"));
  const record = vi.fn();
  let dispose = () => {};
  const Probe = loadUtsClass("utils/diagnostics/iosScrollGesture.uts", "IosScrollGesture", {
    readDiagnosticScrollState: read, recordDiagnosticMeasurements: record,
    localDiagnosticSettingsRevision: () => flags.revision,
    canRecordLocalDiagnosticLogs: () => flags.enabled, appForegroundRevision: flags.foreground,
    isAppInBackground: () => flags.background, onUnmounted: (fn: () => void) => { dispose = fn; },
  }, "APP-IOS");
  const probe = new Probe("/pages/message/message", "partner-conv-scroll-1");
  return { flags, read, record, probe, dispose };
}

function touch(y: number, identifier = 0, x = 73) {
  const point = { identifier, screenX: x, screenY: y };
  return { touches: [point], changedTouches: [point] };
}

it("即使没有滚动回调也保留纵拖途中原生禁用和结束恢复的证据", async () => {
  const { probe, read, record } = setup();
  probe.scroll(); // 首屏自动定位
  probe.start(touch(514), false);
  read.mockImplementationOnce((_id, done) => done("0_0_4_0_1710"));
  vi.advanceTimersByTime(397);
  probe.end(touch(121), false, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(record).toHaveBeenCalledWith("ios_scroll_gesture", "/pages/message/message",
    "foreground=1 direction=up cancel=0 elapsed_ms=397 locks=0_0 events=0 before=1_1_0_0_1710 during=0_0_4_0_1710 after=1_1_0_0_1710");
  probe.start(touch(300), false);
  probe.end(touch(600), false, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(record).toHaveBeenCalledTimes(1);
});

it("首个手势不受上一次前台限频影响，记录滚动回调和取消，不记录点击、横滑或异指", async () => {
  const { probe, flags, record } = setup();
  for (const e of [touch(501), touch(530, 0, 180), touch(150, 1)]) {
    probe.start(touch(500), false);
    probe.end(e, false, false);
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(record).not.toHaveBeenCalled();
  probe.start(touch(400), false);
  probe.scroll();
  probe.scroll();
  probe.end({ changedTouches: [] }, true, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(record.mock.calls[0][2]).toContain("direction=unknown cancel=1 elapsed_ms=0 locks=0_0 events=2");
  flags.foreground.value++;
  probe.start(touch(300), true);
  probe.end(touch(600), false, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(record.mock.calls[1][2]).toContain("direction=down cancel=0 elapsed_ms=0 locks=1_0 events=0");
});

it("关闭诊断、切到后台、开关换代及卸载均停止采集", async () => {
  const { probe, flags, read, record, dispose } = setup();
  flags.enabled = false;
  probe.start(touch(400), false);
  expect(read).not.toHaveBeenCalled();
  flags.enabled = true;
  for (const interrupt of [() => { flags.revision++; }, () => { flags.foreground.value++; },
    () => { flags.background = true; }, dispose]) {
    flags.background = false;
    probe.start(touch(400), false);
    interrupt();
    vi.advanceTimersByTime(300);
    probe.end(touch(100), false, false);
  }
  expect(read).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(0);
  expect(record).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("旧基座读取失败或数据异常时仍能安全记录事件计数", async () => {
  const { probe, read, record } = setup();
  read.mockImplementationOnce(() => { throw Error("private"); }).mockImplementation((_id, done) => done("not_allowed"));
  probe.start(touch(400), false);
  probe.end(touch(100), false, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(record.mock.calls[0][2]).toContain("before=unavailable during=short after=unavailable");
});

it("主线程晚归的快照按原手势配对，关闭诊断后不补写", async () => {
  const { probe, read, flags, record } = setup();
  let finish!: (state: string) => void;
  read.mockImplementationOnce((_id, done) => { finish = done; });
  probe.start(touch(300), false);
  probe.end(touch(100), false, false);
  vi.advanceTimersByTime(700);
  probe.start(touch(200), true);
  finish("0_0_0_9_900");
  await vi.advanceTimersByTimeAsync(0);
  expect(record.mock.calls[0][2]).toContain("locks=0_0 events=0 before=0_0_0_9_900");
  probe.end(touch(400), false, true);
  flags.revision++;
  await vi.advanceTimersByTimeAsync(0);
  expect(record).toHaveBeenCalledTimes(1);
});
