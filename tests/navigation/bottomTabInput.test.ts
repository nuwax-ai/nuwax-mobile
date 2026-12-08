import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";

const message = "/pages/message/message";
const contacts = "/pages/union-record/union-record";
const discovery = "/pages/discover/discover";
const paths = [message, contacts, discovery, "/pages/mine/mine"];
const template = readFileSync("components/common-tab-bar/common-tab-bar.uvue", "utf8");
const script = template.split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^\s*import .*;\r?$/gm, "");
const compiled = transformSync(`${script}\n({ handleTabClick, handleTabTouchStart, handleTabTouchEnd, handleTabTouchCancel });`, { loader: "ts" }).code;

function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const active = { value: message };
  const visible = { value: true };
  const covered = { value: false };
  const appForegroundRevision = { value: 0 };
  let stageFree = true;
  let unmount = (): void => {};
  const watches: Array<() => void> = [];
  const selectMainTab = vi.fn((index: number) => { active.value = paths[index]; });
  const record = vi.fn();
  const retap = vi.fn();
  const api = runInNewContext(compiled, {
    Date, setTimeout, clearTimeout, mainTabActivePath: active,
    mainTabPageVisible: visible, mainTabBarCovered: covered, appForegroundRevision,
    computed: <T>(get: () => T) => ({ get value(): T { return get(); } }),
    watch: <T>(get: () => T, callback: (value: T) => void) => {
      let previous = get();
      watches.push(() => {
        const value = get();
        if (previous !== value) { previous = value; callback(value); }
      });
    },
    onUnmounted: (callback: () => void) => { unmount = callback; },
    defineProps: () => ({ canActivate: () => stageFree }),
    visibleMainTabPaths: () => paths,
    isAppInBackground: () => false,
    startDiagnosticTabResponse: () => Date.now(),
    finishDiagnosticTabResponse: record,
    dispatchMainTabRetap: retap,
    selectMainTab,
  });
  return {
    ...api, active, visible, selectMainTab, record, retap,
    flushWatchers: () => watches.forEach(run => run()),
    setStageFree: (value: boolean) => { stageFree = value; },
    unmount: () => unmount(),
  };
}

function touch(x: number, count = 1) {
  const point = { clientX: x, clientY: 0 };
  return { touches: Array.from({ length: count }, () => point), changedTouches: [point] };
}

afterEach(() => vi.useRealTimers());

it("coalesces a burst of alternating bottom-tab events and lands on the final target", () => {
  const tab = fixture();
  tab.handleTabClick(contacts);
  expect(tab.active.value).toBe(contacts);
  for (let n = 0; n < 15; n++) {
    vi.advanceTimersByTime(1);
    tab.handleTabClick(n % 2 == 0 ? message : contacts);
  }
  tab.handleTabClick(discovery);
  expect(tab.selectMainTab).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(65);
  expect(tab.selectMainTab.mock.calls).toEqual([[1], [2]]);
  expect(tab.active.value).toBe(discovery);
  expect(tab.record.mock.calls[1]).toEqual([10015, contacts, discovery, expect.any(Function), 10080, 1]);
});

it("cancels a pending switch when the active tab is requested again", () => {
  const tab = fixture();
  tab.handleTabClick(contacts);
  tab.handleTabClick(message);
  tab.handleTabClick(contacts);
  vi.runAllTimers();
  expect(tab.active.value).toBe(contacts);
  expect(tab.selectMainTab).toHaveBeenCalledTimes(1);
});

it("drops pending input after route changes, page hides, stage takes over or the tab bar unmounts", () => {
  for (const interrupt of [
    (tab: ReturnType<typeof fixture>) => { tab.active.value = discovery; },
    (tab: ReturnType<typeof fixture>) => { tab.visible.value = false; tab.flushWatchers(); tab.visible.value = true; },
    (tab: ReturnType<typeof fixture>) => tab.setStageFree(false),
    (tab: ReturnType<typeof fixture>) => tab.unmount(),
  ]) {
    const tab = fixture();
    tab.handleTabClick(contacts);
    tab.handleTabClick(message);
    interrupt(tab);
    vi.runAllTimers();
    expect(tab.selectMainTab).toHaveBeenCalledTimes(1);
  }
});

it("accepts touchend once and suppresses click after a drag or cancellation", () => {
  const tab = fixture();
  tab.handleTabTouchStart(contacts, touch(30));
  tab.handleTabTouchEnd(contacts, touch(31, 0));
  tab.handleTabClick(contacts);
  tab.handleTabTouchStart(message, touch(30));
  tab.handleTabTouchEnd(message, touch(75, 0));
  tab.handleTabClick(message);
  tab.handleTabTouchStart(discovery, touch(30));
  tab.handleTabTouchCancel(discovery);
  tab.handleTabClick(discovery);
  vi.runAllTimers();
  expect(tab.selectMainTab.mock.calls).toEqual([[1]]);
});

it("ignores replayed taps arriving a few milliseconds apart and preserves double-tap to locate unread", () => {
  const tab = fixture();
  tab.handleTabClick(message);
  vi.advanceTimersByTime(5);
  tab.handleTabClick(message);
  expect(tab.retap).not.toHaveBeenCalled();
  vi.advanceTimersByTime(125);
  tab.handleTabClick(message);
  expect(tab.retap).toHaveBeenCalledExactlyOnceWith(message);
  expect(tab.selectMainTab).not.toHaveBeenCalled();
});
