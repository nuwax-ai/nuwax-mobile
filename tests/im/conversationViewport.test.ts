import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { CONV_AVATAR_MARGIN, fixedImRowWindow } from "@/utils/im/rowWindow.uts";
import { loadUtsClass, utsForPlatform } from "./runtimeHarness";

const source = readFileSync("pages/message/components/conv-list-pane.uvue", "utf8");
afterEach(() => vi.useRealTimers());

function fixture(platform: string, enabled = true) {
  vi.useFakeTimers();
  const emit = vi.fn(), record = vi.fn();
  let mounted = () => {}, unmount = () => {};
  const props = { instanceId: "1798208373503-525", pageActive: true, scrollAnchor: "", conversations: Array(50) };
  const scope = {
    uni: { getWindowInfo: () => ({ windowHeight: 810, windowWidth: 390 }) },
    canRecordLocalDiagnosticLogs: () => enabled, recordDiagnosticMeasurements: record,
    appForegroundRevision: { value: 56 }, isAppInBackground: () => false,
    View: class {}, Rect: class { height() { return 660; } },
  };
  const viewport = loadUtsClass("pages/message/components/conversation-viewport.uts",
    "({measureConversationViewport, recordConversationViewport})", scope, platform);
  const context = {
    ...scope, ...viewport, props, emit, MESSAGE_SHELL_OWNER: "owner", inject: () => 4,
    ref: (value: unknown) => ({ value }), watch: () => {},
    onMounted: (cb: () => void) => { mounted = cb; },
    onUnmounted: (cb: () => void) => { unmount = cb; },
    scrollGesture: { scroll: vi.fn() }, CONV_AVATAR_MARGIN, convRowHeight: 68, avatarFirst: { value: 40 }, avatarRows: { value: 11 }, sampleWindow: vi.fn(),
    conversationWindow: (count: number, top: number) => fixedImRowWindow(count, 68, 810, top),
  };
  const code = utsForPlatform(source, platform);
  const active = code.slice(code.indexOf("  function avatarInWindow("), code.indexOf("  function conversationWindow("));
  const update = code.slice(code.indexOf("  function updateRowWindow("), code.indexOf("  const requestedScrollTop"));
  const monitor = code.slice(code.indexOf("  const fillViewport ="), code.indexOf("  function dampPullDistance("));
  const scroll = code.slice(code.indexOf("  function handlePaneScroll("), code.indexOf("  function handlePaneTouchStart("));
  const script = transformSync(scroll + active + update + monitor.split("  // Android scroll-view")[0], { loader: "ts" }).code;
  const model = new Function(...Object.keys(context), `
    let paneScrollTop = 2720;
    const rowWindow = ref(conversationWindow(50, paneScrollTop));
    ${script}
    return {avatarFirst, avatarInWindow, handlePaneScroll, updateRowWindow, paneElement, paneBody, rowWindow, fillViewport, queueViewportCheck};
  `)(...Object.values(context));
  let offset = 0, height = 660;
  const pane = {
    getBoundingClientRect: () => ({ width: 390, height, top: 90, bottom: 90 + height, left: 0, right: 390 }),
    get scrollTop() {
      if (platform == "APP-HARMONY") throw Error("unsupported");
      return offset;
    },
    getAndroidView: () => ({
      getLayoutParams: () => ({ height: 1880 }), getHeight: () => 1880, getWidth: () => 1080, getScrollY: () => 0,
      getParent: () => Object.assign(new scope.View(), { getWidth: () => 1080, getHeight: () => 0 }),
      getGlobalVisibleRect: () => false, isAttachedToWindow: () => true, isShown: () => true,
    }),
  };
  model.paneElement.value = pane;
  model.paneBody.value = { getBoundingClientRect: () => ({ top: 90 - offset, height: 3400 }) };
  mounted();
  return { emit, record, model, props, unmount, move: (n: number) => { offset = n; }, resize: (n: number) => { height = n; } };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 仅在连续两次确认渲染窗口落在屏外时切回实际可见行", platform => {
  const f = fixture(platform);
  vi.advanceTimersByTime(350);
  expect(f.emit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(f.emit).toHaveBeenCalledExactlyOnceWith("window-restored", 0);
  expect(f.model.rowWindow.value.start).toBe(0);
  expect(f.record.mock.calls.at(-1)?.[2]).toContain("stage=after_restore owner=4 list_instance=1798208373503-525 foreground=56 state=ok");
  for (const [, , fields] of f.record.mock.calls) expect(fields).toMatch(/^[a-z0-9_.=/ -]{1,360}$/);
  if (platform == "APP-ANDROID") expect(f.record.mock.calls[1][2]).toMatch(/native=parent_zero .*parent_h=0 clip_h=0/);
  else expect(f.record.mock.calls[1][2]).not.toContain("native_h");
  expect(vi.getTimerCount()).toBe(0);
});

it("布局未就绪、滚动位置变化和页面卸载都不会误重置窗口", () => {
  const f = fixture("APP-IOS");
  f.resize(0);
  vi.advanceTimersByTime(650);
  expect(f.record.mock.calls.at(-1)?.[2]).toContain("state=zero");
  expect(f.model.fillViewport.value).toBe(false);
  f.resize(660);
  f.model.queueViewportCheck("resume");
  vi.advanceTimersByTime(350);
  f.move(408);
  vi.advanceTimersByTime(250);
  f.model.queueViewportCheck("resume");
  vi.advanceTimersByTime(350);
  f.unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(f.emit).not.toHaveBeenCalled();
});

it("仅在父视口可见且列表持续零高时切换布局一次，随后验证恢复结果", () => {
  const f = fixture("APP-IOS");
  f.move(2720);
  f.model.paneElement.value.parentElement = {
    getBoundingClientRect: () => ({ top: 90, bottom: 750, left: 0, right: 390, width: 390 }),
  };
  f.resize(0);
  vi.advanceTimersByTime(350);
  expect(f.model.fillViewport.value).toBe(false);
  vi.advanceTimersByTime(250);
  expect(f.model.fillViewport.value).toBe(true);
  f.resize(660);
  vi.runAllTimers();
  expect(f.record.mock.calls.at(-1)?.[2]).toMatch(/stage=after_fill .*state=ok/);
  expect(f.emit).not.toHaveBeenCalled();
});

it("关闭诊断不影响恢复，正常回页保留原阅读位置", () => {
  const f = fixture("APP-HARMONY", false);
  f.move(2720);
  vi.runAllTimers();
  expect(f.emit).not.toHaveBeenCalled();
  f.move(0);
  f.model.queueViewportCheck("foreground");
  vi.runAllTimers();
  expect(f.emit).toHaveBeenCalledExactlyOnceWith("window-restored", 0);
  expect(f.record).not.toHaveBeenCalled();
});

it("主壳交接只记录栈形态和实例序号，页面参数不入日志", () => {
  const record = vi.fn();
  const log = loadUtsClass("utils/diagnostics/messageNavigation.uts", "recordMessageNavigation", {
    canRecordLocalDiagnosticLogs: () => true, recordDiagnosticMeasurements: record,
    getCurrentPages: () => [{route:"pages/tab-shell/tab-shell"}, {route:"private?token=test"}, {route:"/pages/tab-shell/tab-shell"}],
    appForegroundRevision: { value: 56 },
  }, "APP-IOS");
  log("show", 4);
  expect(record).toHaveBeenCalledExactlyOnceWith("message_navigation", "", "stage=show owner=4 foreground=56 depth=3 shells=2 top=shell");
});

it.each(["APP-ANDROID", "APP-HARMONY", "APP-IOS"])("%s 正反向快滑不漏可见头像，跳转仍恢复到准确行", platform => {
  const { model, props, unmount, emit } = fixture(platform);
  props.conversations = Array(1000);
  const anchors = new Set<number>();
  const steps = Array.from({ length: 100 }, (_, i) => i);
  for (const first of [...steps, ...steps.slice().reverse(), 980, 501, 500, 37, 0]) {
    model.handlePaneScroll({ detail: { scrollTop: first * 68 + 32 } });
    expect(emit).toHaveBeenLastCalledWith("scroll", first);
    if (first < 100) anchors.add(model.avatarFirst.value);
    expect(model.avatarInWindow(first) && model.avatarInWindow(first + 10)).toBe(true);
    expect(model.avatarInWindow(first - 4) || model.avatarInWindow(first + 14)).toBe(false);
  }
  expect(anchors.size).toBeLessThanOrEqual(25);
  model.updateRowWindow(37 * 68);
  expect(model.avatarFirst.value).toBe(37);
  unmount();
});
