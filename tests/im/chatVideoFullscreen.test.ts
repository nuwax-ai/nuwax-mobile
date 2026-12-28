import { loadUtsClass, utsForPlatform } from "./runtimeHarness";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function harness(platform = "android", disabled = false) {
  const platformFlag = `APP-${platform.toUpperCase()}`;
  const player = { requestFullScreen: vi.fn(), exitFullScreen: vi.fn(), play: vi.fn(), pause: vi.fn(), seek: vi.fn() };
  const style: Record<string, unknown> = { disableSwipeBack: disabled };
  const page = {
    route: "pages/message/chat",
    getPageStyle: () => style,
    setPageStyle: vi.fn((value: object) => Object.assign(style, value)),
  };
  const scope: any = {
    ref: (value: unknown) => ({ value }),
    getCurrentPages: () => [page],
    uni: { getElementById: vi.fn(() => player), getWindowInfo: () => ({ windowHeight: 800 }), navigateTo: vi.fn(), navigateBack: vi.fn() },
  };
  const confirmedControlsState = ["ios", "harmony"].includes(platform) ? ",confirmedChatVideoControlsPlayerId,fullscreenChatVideoHiddenBarPlayerId" : "";
  const control = loadUtsClass("utils/chatVideoControl.uts", `({
    beginChatVideoFullscreen,confirmChatVideoFullscreen,setChatVideoFullscreen,isChatVideoFullscreen,
    exitChatVideoFullscreenOnBack,startChatVideoBackSwipe,finishChatVideoBackSwipe${confirmedControlsState}
  })`, scope, platformFlag);
  Object.assign(scope, control, {
    fullscreenRequestPending: false, barDisposed: false,
    props: { playerId: "chatVideoPlayer-42" },
    playerElement: () => player,
    traceChatVideo: vi.fn(),
    prepareAndroidChatVideoInlineLayout: vi.fn(),
    cancelAndroidChatVideoInlineLayout: vi.fn(),
    nextTick: () => Promise.resolve(),
  });
  const bar = readFileSync("components/chat-video-bar/chat-video-bar.uvue", "utf8");
  const toggleBody = bar.slice(bar.indexOf("  async function toggleFullscreen("), bar.indexOf("  function clampedRatio("));
  const platformToggle = utsForPlatform(toggleBody, platformFlag);
  const toggle = new Function("scope", `with(scope){${transformSync(platformToggle, { loader: "ts" }).code};return toggleFullscreen;}`)(scope);
  const Session = loadUtsClass("pages/message/components/chat-view-runtime/chat-session.uts", "ChatSession", {
    ...control,
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    getImSessionStamp: () => "test-account",
  }, platformFlag);
  const session = new Session({
    composer: { expanded: { value: false }, closeEmojiPanel: () => false },
    gestures: { closePullEntryDialog: () => false },
  });
  const handleBack = session.onPageBackPress.bind(session);
  const chat = readFileSync("pages/message/chat.uvue", "utf8");
  const backStart = chat.indexOf("  onBackPress(");
  const backBody = chat.slice(backStart, chat.indexOf("\n  });", backStart) + 6);
  let back: (options: { from: string }) => boolean = () => { throw new Error("onBackPress not registered"); };
  new Function("scope", `with(scope){${transformSync(backBody, { loader: "ts" }).code}}`)({
    recordMessageNavigation: vi.fn(),
    onBackPress: (callback: (options: { from: string }) => boolean) => {
      if (callback.length != 1) throw new Error("onBackPress requires an OnBackPressOptions parameter");
      back = callback;
    }, ...control, chatRef: { value: { $callMethod: (_method: string, options: unknown) => handleBack(options) } },
  });
  return { scope, control, toggle, back: () => back({ from: "backbutton" }), player, page, style };
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("native chat video fullscreen", () => {
  it.each(["android", "ios", "harmony"])("%s reuses the inline player and starts it without opening a new page", async platform => {
    const h = harness(platform);
    await h.toggle();
    if (platform == "android") vi.advanceTimersByTime(180);
    expect(h.player.requestFullScreen).toHaveBeenCalledExactlyOnceWith({ direction: 0 });
    expect(h.player.play).toHaveBeenCalledOnce();
    if (platform == "android") {
      expect(h.scope.prepareAndroidChatVideoInlineLayout).toHaveBeenCalledExactlyOnceWith("chatVideoPlayer-42", h.player);
      expect(h.scope.prepareAndroidChatVideoInlineLayout.mock.invocationCallOrder[0]).toBeLessThan(h.player.requestFullScreen.mock.invocationCallOrder[0]);
    } else {
      expect(h.scope.prepareAndroidChatVideoInlineLayout).not.toHaveBeenCalled();
    }
    expect(h.player.seek).not.toHaveBeenCalled();
    expect(h.player.pause).not.toHaveBeenCalled();
    expect(h.scope.uni.navigateTo).not.toHaveBeenCalled();
    expect(h.scope.uni.navigateBack).not.toHaveBeenCalled();
  });

  it("restores iOS gestures if the native fullscreen request fails", async () => {
    const h = harness("ios");
    h.player.requestFullScreen.mockImplementation(() => { throw new Error("request failed"); });
    await h.toggle();
    vi.advanceTimersByTime(180);
    expect(h.scope.fullscreenRequestPending).toBe(false);
    expect(h.control.isChatVideoFullscreen()).toBe(false);
    expect(h.style.disableSwipeBack).toBe(false);
  });

});

describe("back gestures stay on the chat page while fullscreen", () => {
  it.each(["ios", "harmony"])("%s exits on a vertical swipe and keeps the control area usable", platform => {
    const h = harness(platform);
    h.control.beginChatVideoFullscreen("chatVideoPlayer-42");
    h.control.confirmChatVideoFullscreen(true, "chatVideoPlayer-42");
    const start = (x: number, y: number) => h.control.startChatVideoBackSwipe({ touches: [{ clientX: x, clientY: y }] });
    const end = (x: number, y: number) => h.control.finishChatVideoBackSwipe({ type: "touchend", changedTouches: [{ clientX: x, clientY: y }] });
    start(300, 700); end(300, 790);
    start(300, 200); end(450, 300);
    expect(h.player.exitFullScreen).not.toHaveBeenCalled();
    start(300, 200); end(310, 310);
    expect(h.player.exitFullScreen).toHaveBeenCalledOnce();
  });
  it.each(["android", "ios"])("%s consumes back only until native fullscreen exits", platform => {
    const h = harness(platform);
    expect(h.back()).toBe(false);
    h.control.beginChatVideoFullscreen("chatVideoPlayer-42");
    h.control.confirmChatVideoFullscreen(true, "chatVideoPlayer-42");
    expect(h.back()).toBe(true);
    expect(h.scope.uni.getElementById).toHaveBeenCalledWith("chatVideoPlayer-42");
    expect(h.player.exitFullScreen).toHaveBeenCalledOnce();
    expect(h.control.isChatVideoFullscreen()).toBe(true);
    expect(h.player.pause).not.toHaveBeenCalled();
    expect(h.player.seek).not.toHaveBeenCalled();
    expect(h.scope.uni.navigateBack).not.toHaveBeenCalled();
    h.control.confirmChatVideoFullscreen(false, "chatVideoPlayer-42");
    expect(h.back()).toBe(false);
  });

  it("restores the previous iOS page swipe setting after native exit", () => {
    const h = harness("ios");
    h.control.beginChatVideoFullscreen("chatVideoPlayer-42");
    expect(h.style.disableSwipeBack).toBe(true);
    h.control.confirmChatVideoFullscreen(true, "chatVideoPlayer-42");
    h.back();
    expect(h.style.disableSwipeBack).toBe(true);
    h.control.confirmChatVideoFullscreen(false, "chatVideoPlayer-42");
    expect(h.style.disableSwipeBack).toBe(false);
  });

  it.each(["ios", "harmony"])("%s exits the fullscreen container before the player", platform => {
    const h = harness(platform);
    const exit = vi.fn();
    Object.assign(h.page, { fullscreenElement: {}, exitFullscreen: exit });
    h.control.beginChatVideoFullscreen("chatVideoPlayer-42");
    h.control.confirmChatVideoFullscreen(true, "chatVideoPlayer-42");
    expect(h.control.exitChatVideoFullscreenOnBack()).toBe(true);
    expect(exit).toHaveBeenCalledExactlyOnceWith(null);
    expect(h.player.exitFullScreen).not.toHaveBeenCalled();
  });

});

describe.each(["ios", "harmony"])("%s chat video control visibility", platform => {
  it("does not expose system controls on the thumbnail before native fullscreen confirms", async () => {
    const h = harness(platform);
    await h.toggle();
    expect(h.control.confirmedChatVideoControlsPlayerId.value).toBe("");
    expect(h.control.fullscreenChatVideoHiddenBarPlayerId.value).toBe("chatVideoPlayer-42");
    h.control.confirmChatVideoFullscreen(true, "chatVideoPlayer-42");
    expect(h.control.confirmedChatVideoControlsPlayerId.value).toBe("chatVideoPlayer-42");
    expect(h.control.fullscreenChatVideoHiddenBarPlayerId.value).toBe("chatVideoPlayer-42");
    h.back();
    // 自绘条要等原生退出完成，不能按下返回就先露出来。
    expect(h.control.fullscreenChatVideoHiddenBarPlayerId.value).toBe("chatVideoPlayer-42");
    h.control.confirmChatVideoFullscreen(false, "chatVideoPlayer-42");
    expect(h.control.confirmedChatVideoControlsPlayerId.value).toBe("");
    expect(h.control.fullscreenChatVideoHiddenBarPlayerId.value).toBe("");
  });

  it.each(["failure", "timeout", "page-hide"])("restores the inline bar after %s", async reason => {
    const h = harness(platform);
    if (reason == "failure") h.player.requestFullScreen.mockImplementation(() => { throw new Error("failed"); });
    await h.toggle();
    if (reason == "timeout") vi.advanceTimersByTime(1500);
    if (reason == "page-hide") h.control.setChatVideoFullscreen(false);
    expect(h.control.confirmedChatVideoControlsPlayerId.value).toBe("");
    expect(h.control.fullscreenChatVideoHiddenBarPlayerId.value).toBe("");
    expect(h.style.disableSwipeBack).toBe(false);
  });

});

function videoBar(platform: string, fullscreenOverlay: boolean) {
  const source = readFileSync("components/chat-video-bar/chat-video-bar.uvue", "utf8");
  const script = source.split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^\s*import [\s\S]*?from "[^"]+";/gm, "");
  const ref = (value: unknown) => ({ value });
  const control = loadUtsClass("utils/chatVideoControl.uts",
    "({ chatVideoCurrentRef, chatVideoDurationRef, chatVideoPlayingRef, formatVideoClock, updateChatVideoProgress })", { ref }, platform);
  control.updateChatVideoProgress("video", 12, 120);
  const emit = vi.fn(), seek = vi.fn();
  let notify = (_active: boolean) => {};
  let dispose = () => {};
  const track = { getBoundingClientRect: () => ({ left: 15, width: 100 }) };
  const api = new Function("scope", `with(scope) {
    ${transformSync(utsForPlatform(script, platform), {loader:"ts"}).code}
    return { togglePlay, handleSurfaceTap, controlsVisible, handleTrackTouch, handleTrackTouchEnd, cancelTrackTouch, curText };
  }`)({
    ...control, ref, computed: (fn: Function) => ({ get value() { return fn(); } }),
    defineProps: () => ({ playerId: "video", fullscreenOverlay }), defineEmits: () => emit,
    onUnmounted: (fn: () => void) => { dispose = fn; },
    watch: (_ref: unknown, fn: typeof notify) => { notify = fn; },
    uni: { getElementById: (id: string) => id === "video" ? { seek } : track },
  });
  const drag = (clientX: number) => api.handleTrackTouch({ touches: [{ clientX }] });
  const play = (active: boolean) => { control.chatVideoPlayingRef("video").value = active; notify(active); };
  return { api, emit, seek, drag, play, dispose };
}

it.each(["APP-ANDROID", "APP-HARMONY"])("reveals fullscreen controls without pausing, defers hiding during seek and keeps pause controls on %s", platform => {
  const { api, emit, play, drag, dispose } = videoBar(platform, true);
  expect(api.controlsVisible.value).toBe(false);
  play(true);
  expect(api.controlsVisible.value).toBe(false);
  api.handleSurfaceTap();
  expect(api.controlsVisible.value).toBe(true);
  expect(emit).not.toHaveBeenCalled();
  drag(65);
  vi.advanceTimersByTime(4000);
  expect(api.controlsVisible.value).toBe(true);
  api.handleTrackTouchEnd();
  vi.advanceTimersByTime(3000);
  expect(api.controlsVisible.value).toBe(false);
  play(false);
  vi.advanceTimersByTime(4000);
  expect(api.controlsVisible.value).toBe(true);
  play(true);
  expect(api.controlsVisible.value).toBe(false);
  api.handleSurfaceTap();
  dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["APP-ANDROID", "APP-HARMONY"])("isolates scrub preview, cancel and release from play toggles on %s", platform => {
  const { api, seek, emit, drag } = videoBar(platform, false);
  drag(65);
  expect(api.curText.value).toBe("01:00");
  api.togglePlay();
  api.cancelTrackTouch();
  expect(api.curText.value).toBe("00:12");
  expect(seek).not.toHaveBeenCalled();
  drag(30);
  drag(90);
  api.handleTrackTouchEnd();
  expect(seek).toHaveBeenCalledExactlyOnceWith(90);
  expect(emit).not.toHaveBeenCalled();
  api.togglePlay();
  expect(emit).toHaveBeenCalledExactlyOnceWith("toggle");
});
