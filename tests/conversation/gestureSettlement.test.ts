import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformWithOxc } from "vite";
import { describe, expect, it, vi } from "vitest";

async function gestureModule() {
  const source = readFileSync("utils/horizontalGesture.uts", "utf8").replace(/^export /gm, "");
  const { code } = await transformWithOxc(source, "gesture.ts", { lang: "ts" });
  return runInNewContext(`${code}\n({ HorizontalGestureIntent, resolveHorizontalIntent, resolveDrawerOpen, drawerGestureSlop, isDrawerHorizontalSwipe, isDrawerCloseSwipe })`);
}

async function gesture() {
  const { HorizontalGestureIntent } = await gestureModule();
  const tracker = new HorizontalGestureIntent();
  tracker.begin(8);
  return tracker;
}

async function createPager() {
  const source = readFileSync("components/directional-pager/directional-pager.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split('</script>')[0]
    .replace(/import .* from .*;/g, '');
  const { code } = await transformWithOxc(source, "pager.ts", { lang: "ts" });
  const trackerSource = readFileSync("utils/horizontalTabSwipe.uts", "utf8").replace(/^export /gm, "");
  const trackerCode = (await transformWithOxc(trackerSource, "swipe.ts", { lang: "ts" })).code;
  const { HorizontalTabSwipeTracker } = runInNewContext(`${trackerCode}\n({ HorizontalTabSwipeTracker })`);
  const props = { current: 1, count: 3, enabled: true };
  const emit = vi.fn();
  const result = runInNewContext(`${code}\n({ handleTouchStart, handleTouchEnd, handleTouchCancel })`, {
    nextTick: (callback: () => void) => callback(), HorizontalTabSwipeTracker,
    defineProps: () => props, withDefaults: (value: unknown) => value, defineEmits: () => emit,
  });
  return { ...result, props, emit };
}
const startTouch = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }] });
const endTouch = (x: number, y: number) => ({ changedTouches: [{ clientX: x, clientY: y }] });

describe("受控分页方向", () => {
  it("横滑先准备目标页，再执行一次切换", async () => {
    const pager = await createPager();
    pager.handleTouchStart(startTouch(500, 500));
    pager.handleTouchEnd(endTouch(120, 520));
    expect(pager.emit.mock.calls).toEqual([["preview", 2], ["change", 2]]);
  });
  it("取消触摸不执行切换", async () => {
    const pager = await createPager();
    pager.handleTouchStart(startTouch(500, 500));
    pager.handleTouchCancel(endTouch(100, 500));
    pager.handleTouchEnd(endTouch(100, 500));
    expect(pager.emit).not.toHaveBeenCalled();
  });
});

async function getDirectionResolver() {
  return (await gestureModule()).resolveHorizontalIntent;
}

describe("按位移主轴判定手势方向", () => {
  it("纵向累计位移大于横向时交给列表滚动", async () => {
    const resolve = await getDirectionResolver();
    expect(resolve(2, 3)).toBe(-1);
    expect(resolve(-4, -5)).toBe(-1);
  });
  it("越过容差后纵向锁定，后续横向位移不改轴", async () => {
    const tracker = await gesture();
    expect(tracker.move(2, 10)).toBe(-1);
    expect(tracker.move(40, 12)).toBe(-1);
  });
  it("越过容差后横向锁定，交给原生分页跟手", async () => {
    const tracker = await gesture();
    expect(tracker.move(10, 2)).toBe(1);
    expect(tracker.move(12, 30)).toBe(1);
  });
});

describe("抽屉横滑与点按分流", () => {
  it("系统容差为 0 时可抬到下限，已有容差保持原值", async () => {
    const { drawerGestureSlop } = await gestureModule();
    expect(drawerGestureSlop(0, 8)).toBe(8);
    expect(drawerGestureSlop(12, 8)).toBe(12);
    expect(drawerGestureSlop(0, 0)).toBe(0);
  });
  it("位移未过容差或纵向更大时不算横滑", async () => {
    const { isDrawerHorizontalSwipe, isDrawerCloseSwipe } = await gestureModule();
    expect(isDrawerHorizontalSwipe(3, 1, 8)).toBe(false);
    expect(isDrawerHorizontalSwipe(-4, 10, 8)).toBe(false);
    expect(isDrawerCloseSwipe(-40, 6, 8)).toBe(true);
    expect(isDrawerCloseSwipe(40, 6, 8)).toBe(false);
  });
});

describe("原生滚动所有权", () => {
  it("分页仅在 IDLE 读取最终原生页码", async () => {
    const source = readFileSync("utils/androidNativePager.uts", "utf8");
    const start = source.indexOf("  override onPageScrollStateChanged");
    const method = source.slice(start, source.indexOf("\n  }", start) + 4)
      .replace("override onPageScrollStateChanged", "function onPageScrollStateChanged");
    const { code } = await transformWithOxc(method, "idle.ts", { lang: "ts" });
    const callback = runInNewContext(`${code}\nonPageScrollStateChanged`, { ViewPager2: { SCROLL_STATE_IDLE: 0 } });
    const settled = vi.fn();
    const current = vi.fn(() => 2);
    const observer = { pager: { getCurrentItem: current }, settled };
    callback.call(observer, 1);
    callback.call(observer, 2);
    expect(current).not.toHaveBeenCalled();
    callback.call(observer, 0);
    expect(settled).toHaveBeenCalledExactlyOnceWith(2);
  });

});
