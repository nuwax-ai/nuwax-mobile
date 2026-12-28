import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync("pages/discover/discover-content.uvue", "utf8");

function body(text: string, name: string): string {
  const start = text.search(new RegExp(`^  (?:(?:private|async|function) )*${name}\\(`, "m"));
  if (start < 0) throw new Error(`Missing ${name}`);
  return text.slice(start, text.indexOf("\n  }", start) + 4);
}

function forPlatform(text: string, platform: string): string {
  const active = [true];
  return text.split("\n").filter((line) => {
    const directive = line.match(/^\s*\/\/\s*#(ifdef|ifndef|endif)\s*(.*)$/);
    if (directive == null) return active.at(-1);
    if (directive[1] === "endif") active.pop();
    else {
      const match = directive[2].split("||").some((flag) => ["APP", platform].includes(flag.trim()));
      active.push(Boolean(active.at(-1)) && (directive[1] === "ifdef" ? match : !match));
    }
    return false;
  }).join("\n");
}

function execute(codeSource: string, context: Record<string, unknown>) {
  const code = transformSync(codeSource, { loader: "ts" }).code;
  return new Function(...Object.keys(context), code)(...Object.values(context));
}

const touch = (screenX: number, screenY: number) => {
  const point = { screenX, screenY, clientX: screenX, clientY: screenY };
  return { touches: [point], changedTouches: [point], preventDefault() {}, stopPropagation() {} };
};

function createDiscover(platform: string) {
  const navigateTo = vi.fn();
  const callDrawerMethod = vi.fn();
  const platformSource = forPlatform(source, platform);
  const methods = [
    "markDiscoverClickSuppressed", "clearDiscoverClickSuppressed", "discoverClickBlocked", "discoverSwipeSlop",
    "edgeSwipeMinDx", "resetEdgeSwipeGesture", "releaseDiscoverHorizontal", "discoverEarlyHorizontal",
    "resetPullGesture", "claimDiscoverHorizontal", "handleDrawerOpen", "fireEdgeSwipeOpen",
    "onDiscoverEdgeTouchStart", "onDiscoverEdgeTouchMove", "onDiscoverEdgeTouchEnd", "onDiscoverEdgeTouchCancel",
    "openMeetings", "openCalendar", "openTasks", "openConnectors", "openApps",
  ];
  const api = execute(`
    const isLoggedIn = { value: true }, discoverHorizontalLock = { value: false };
    let discoverAxis = "", edgeSwipeTracking = false, edgeSwipeLocked = false;
    let edgeSwipeFired = false, edgeDrawerDragStarted = false, edgeSwipeStartX = 0, edgeSwipeStartY = 0;
    let discoverClickSuppressed = false, pullDragging = false, pullCandidate = false;
    let pullStartAt = 0, pullDistance = 0;
    ${methods.map((name) => body(platformSource, name)).join("\n")}
    return {
      start: onDiscoverEdgeTouchStart, move: onDiscoverEdgeTouchMove, end: onDiscoverEdgeTouchEnd,
      meetings: openMeetings, calendar: openCalendar, tasks: openTasks, connectors: openConnectors, apps: openApps,
      blocked: discoverClickBlocked,
    };
  `, {
    navigateTo, callDrawerMethod, emit: vi.fn(), hasOpenPopup: () => false, uni: {
      navigateTo, getWindowInfo: () => ({ windowWidth: 375 }),
    },
    goToLogin: vi.fn(), checkAuthAndShowPopup: vi.fn(),
    gestureTouchSlop: () => 0,
    drawerGestureSlop: (systemSlop: number, minimum: number) => systemSlop < minimum ? minimum : systemSlop,
    isDrawerHorizontalSwipe: (dx: number, dy: number, slop: number) => Math.abs(dx) > slop && Math.abs(dx) > Math.abs(dy),
  });
  return { api, navigateTo, callDrawerMethod };
}

describe("发现页右滑开抽屉后吞掉菜单点击", () => {
  it("鸿蒙上从会议行右滑开抽屉后，补发 click 不能进入会议页", () => {
    const { api, navigateTo, callDrawerMethod } = createDiscover("APP-HARMONY");
    api.start(touch(80, 220));
    api.move(touch(160, 224));
    api.end(touch(180, 226));
    expect(callDrawerMethod).toHaveBeenCalledWith("beginOpenDrag", null, false);
    api.meetings();
    api.calendar();
    api.tasks();
    api.connectors();
    api.apps();
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("鸿蒙 move 稀疏时仍按起终点开抽屉，并挡住日程跳转", () => {
    const { api, navigateTo, callDrawerMethod } = createDiscover("APP-HARMONY");
    api.start(touch(80, 220));
    api.end(touch(180, 226));
    expect(callDrawerMethod).toHaveBeenCalledWith("beginOpenDrag", null, false);
    expect(callDrawerMethod).toHaveBeenCalledWith("endOpenDrag", false, true);
    api.calendar();
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("正常点按仍进入日程，下一次按下后也恢复点击", () => {
    const { api, navigateTo } = createDiscover("APP-HARMONY");
    api.start(touch(80, 220));
    api.end(touch(82, 221));
    api.calendar();
    expect(navigateTo).toHaveBeenCalledWith({ url: "/pages/schedule/schedule" });

    navigateTo.mockClear();
    api.start(touch(80, 220));
    api.move(touch(160, 224));
    api.end(touch(180, 226));
    api.calendar();
    expect(navigateTo).not.toHaveBeenCalled();

    api.start(touch(90, 300));
    api.end(touch(91, 301));
    api.calendar();
    expect(navigateTo).toHaveBeenCalledWith({ url: "/pages/schedule/schedule" });
  });

  it("纵向滑动后的点击保持原样", () => {
    const { api, navigateTo } = createDiscover("APP-HARMONY");
    api.start(touch(80, 220));
    api.move(touch(82, 280));
    api.end(touch(83, 300));
    api.tasks();
    expect(navigateTo).toHaveBeenCalledWith({ url: "/pages/index/index" });
  });
});
