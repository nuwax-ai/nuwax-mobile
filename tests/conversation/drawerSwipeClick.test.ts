import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformWithOxc } from "vite";
import { describe, expect, it, vi } from "vitest";

const drawer = readFileSync("components/project-task-drawer/project-task-drawer.uvue", "utf8");
const tasks = readFileSync("components/conversation-history-list/conversation-history-list.uvue", "utf8");
const gestureSource = readFileSync("utils/horizontalGesture.uts", "utf8").replace(/^export /gm, "");

async function loadGesture() {
  const { code } = await transformWithOxc(gestureSource, "gesture.ts", { lang: "ts" });
  return runInNewContext(`${code}\n({ HorizontalGestureIntent, drawerGestureSlop, isDrawerCloseSwipe, isDrawerHorizontalSwipe })`);
}

async function bind(source: string, names: string[], state: Record<string, any>) {
  const functions = names.map(name => {
    const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
    if (start < 0) throw new Error(`Missing function: ${name}`);
    return source.slice(start, source.indexOf("\n  }", start) + 4);
  });
  const { code } = await transformWithOxc(functions.join("\n"), "drawer-swipe.ts", { lang: "ts" });
  return runInNewContext(`${code}\n({${names.join(",")}})`, state);
}

const startTouch = (x: number, y: number) => ({
  touches: [{ screenX: x, screenY: y }],
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});
const moveTouch = (x: number, y: number) => startTouch(x, y);
const endTouch = (x: number, y: number) => ({
  changedTouches: [{ screenX: x, screenY: y }],
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});

async function createDrawerSwipe() {
  const gesture = await loadGesture();
  const state: Record<string, any> = {
    ...gesture,
    gestureTouchSlop: () => 0,
    drawerVisible: { value: true },
    drawerDragging: { value: false },
    drawerClickSuppressed: { value: false },
    drawerSwipeIntent: new gesture.HorizontalGestureIntent(),
    drawerSwipeTracking: false,
    drawerSwipeLocked: false,
    drawerSwipeStartX: 0,
    drawerSwipeStartY: 0,
    drawerAnimationTimer: null,
    drawerLastOffset: 0,
    drawerLastTime: 0,
    drawerVelocity: 0,
    allowSilentRefresh: { value: true },
    finishDrawerDrag: vi.fn(),
    updateDrawerOffset: vi.fn(),
    emit: vi.fn(),
    scheduleDismissAfterNavigation: vi.fn(),
    findProjectGroup: vi.fn(),
  };
  const api = await bind(drawer, [
    "markDrawerClickSuppressed",
    "clearDrawerClickSuppressed",
    "shouldIgnoreDrawerClick",
    "drawerCloseSwipeSlop",
    "resetDrawerSwipe",
    "onDrawerSwipeTouchStart",
    "onDrawerSwipeTouchMove",
    "onDrawerSwipeTouchEnd",
    "onDrawerSwipeTouchCancel",
    "relayConversationClick",
    "handleProjectChildClick",
    "handleMaskClick",
  ], state);
  return { state, api };
}

describe("抽屉左滑后吞掉补发点击", () => {
  it("点按抖动不锁方向，也不吞随后的点击", async () => {
    const { state, api } = await createDrawerSwipe();
    api.onDrawerSwipeTouchStart(startTouch(120, 200));
    api.onDrawerSwipeTouchMove(moveTouch(123, 201));
    api.onDrawerSwipeTouchEnd(endTouch(123, 201));
    expect(state.drawerSwipeLocked).toBe(false);
    expect(state.drawerClickSuppressed.value).toBe(false);
    expect(state.finishDrawerDrag).not.toHaveBeenCalled();
    expect(api.shouldIgnoreDrawerClick()).toBe(false);
  });

  it("纵向滚动后不把这次触摸当成横滑点击", async () => {
    const { state, api } = await createDrawerSwipe();
    api.onDrawerSwipeTouchStart(startTouch(120, 200));
    api.onDrawerSwipeTouchMove(moveTouch(122, 240));
    api.onDrawerSwipeTouchEnd(endTouch(122, 260));
    expect(state.finishDrawerDrag).not.toHaveBeenCalled();
    expect(state.drawerClickSuppressed.value).toBe(false);
  });

  it("左滑锁定后吞掉补发 click，下一次按下恢复", async () => {
    const { state, api } = await createDrawerSwipe();
    api.onDrawerSwipeTouchStart(startTouch(180, 200));
    api.onDrawerSwipeTouchMove(moveTouch(140, 202));
    api.onDrawerSwipeTouchEnd(endTouch(90, 204));
    expect(state.finishDrawerDrag).toHaveBeenCalledWith(false, true);
    expect(state.drawerClickSuppressed.value).toBe(true);
    api.relayConversationClick({ id: 1 });
    expect(state.emit).not.toHaveBeenCalled();
    state.drawerDragging.value = false;
    state.drawerSwipeTracking = false;
    api.onDrawerSwipeTouchStart(startTouch(180, 200));
    expect(state.drawerClickSuppressed.value).toBe(false);
    api.relayConversationClick({ id: 1 });
    expect(state.emit).toHaveBeenCalledTimes(1);
  });

  it("move 稀疏时仍按起终点收起，并挡住项目子会话跳转", async () => {
    const { state, api } = await createDrawerSwipe();
    api.onDrawerSwipeTouchStart(startTouch(200, 180));
    api.onDrawerSwipeTouchEnd(endTouch(80, 184));
    expect(state.finishDrawerDrag).toHaveBeenCalledWith(false, true);
    expect(state.drawerClickSuppressed.value).toBe(true);
    api.handleProjectChildClick("g1", 9);
    expect(state.findProjectGroup).not.toHaveBeenCalled();
  });

  it("拖动中任务行点击不向外抛会话", async () => {
    const emit = vi.fn();
    const api = await bind(tasks, ["taskRowClickBlocked", "handleTaskClick"], {
      props: { drawerDragging: true, drawerClickSuppressed: false },
      emit,
    });
    api.handleTaskClick({ id: 3 });
    expect(emit).not.toHaveBeenCalled();
  });

  it("吞击窗口内任务行点击不向外抛会话", async () => {
    const emit = vi.fn();
    const api = await bind(tasks, ["taskRowClickBlocked", "handleTaskClick"], {
      props: { drawerDragging: false, drawerClickSuppressed: true },
      emit,
    });
    api.handleTaskClick({ id: 3 });
    expect(emit).not.toHaveBeenCalled();
  });

  it("遮罩关闭仍只看原来的时间窗", async () => {
    const close = vi.fn();
    const api = await bind(drawer, ["handleMaskClick"], {
      drawerSuppressClickUntil: 0,
      drawerOpeningDrag: false,
      drawerClickSuppressed: { value: true },
      drawerDragging: { value: true },
      close,
      Date,
    });
    api.handleMaskClick();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
