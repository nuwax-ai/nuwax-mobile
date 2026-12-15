import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

const shell = readFileSync("pages/message/chat.uvue", "utf8");
const tabs = readFileSync("components/main-tab-content/main-tab-content.uvue", "utf8");
const chat = readFileSync("pages/message/components/chat-view.uvue", "utf8");
const chatMessageList = readFileSync("pages/message/components/chat-message-list.uvue", "utf8");
const chatMessageRow = readFileSync("pages/message/components/chat-message-row.uvue", "utf8");
const timeline = readFileSync("pages/message/components/chat-view-runtime/chat-timeline.uts", "utf8");
const messageList = readFileSync("pages/message/message-content.uvue", "utf8");
const conversationPane = readFileSync("pages/message/components/conv-list-pane.uvue", "utf8");

function body(source: string, name: string): string {
  const start = source.search(new RegExp(`^  (?:(?:private|async|function) )*${name}\\(`, "m"));
  if (start < 0) throw new Error(`Missing ${name}`);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

function forPlatform(source: string, platform: string): string {
  const active = [true];
  return source.split("\n").filter((line) => {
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

function execute(source: string, context: Record<string, unknown>) {
  const code = transformSync(source, { loader: "ts" }).code;
  return new Function(...Object.keys(context), code)(...Object.values(context));
}

function chatPage() {
  const script = shell.split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^\s*import .*;\r?$/gm, "");
  const events: Record<string, (options?: unknown) => void> = {};
  const bindings = Object.fromEntries(
    ["onLoad", "onReady", "onShow", "onHide", "onUnload", "onBackPress", "onUnmounted"]
      .map((name) => [name, (callback: (options?: unknown) => void) => { events[name] = callback; }]),
  );
  const ticks: (() => void)[] = [];
  const current = { value: null as { $callMethod: ReturnType<typeof vi.fn> } | null };
  const method = vi.fn();
  execute(script, {
    ...bindings,
    ref: () => current,
    nextTick: (callback: () => void) => ticks.push(callback),
    clearAiContentHint() {},
    applyAiContentHintFromRoute() {},
  });
  return {
    events,
    method,
    attach: () => { current.value = { $callMethod: method }; },
    flush: () => { ticks.splice(0).forEach((callback) => callback()); },
  };
}

afterEach(() => vi.useRealTimers());

it("does not initialize after a fast back when the child ref has not mounted", () => {
  vi.useFakeTimers();
  const page = chatPage();
  page.events.onLoad({ convId: "42" });
  page.events.onReady();
  page.events.onShow();
  page.flush();
  expect(vi.getTimerCount()).toBe(1);
  page.events.onUnload();
  page.attach();
  vi.runAllTimers();
  page.flush();
  expect(page.method).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

function tabStage(platform: string, prepared: boolean) {
  const props = { visible: true };
  const ticks: (() => void)[] = [];
  const setProperty = vi.fn();
  const getElementById = vi.fn(() => ({ style: { setProperty } }));
  const nativeScroll = vi.fn();
  const source = forPlatform(tabs.split('<script setup lang="uts">')[1], platform);
  const methods = ["showContent", "hideContent"];
  if (platform !== "APP-HARMONY") methods.push("setStageHitTesting");
  const api = execute(`
    let safeArea = { value: null }, contentMounted = true, contentReady = true, stageAnimating = false;
    let contentVisibilityRevision = 0, stageShellEl = null, stageChatEl = null;
    ${methods.map((name) => body(source, name)).join("\n")}
    return { show: showContent, hide: hideContent };
  `, {
    props,
    showCommercialTabs: { value: true },
    pullChatPrepared: { value: prepared },
    pullChatActive: { value: true },
    mainTabPageVisible: { value: false },
    mainTabActivePath: { value: "/pages/message/message" },
    nextTick: (callback: () => void) => ticks.push(callback),
    isAppInBackground: () => false,
    uni: { getElementById },
    syncMainTabEdition() {}, readMainTabSafeArea() {}, syncNativeTabBarState() {}, syncMainTabLocation() {},
    recordDiagnosticTabShow() {}, showPreparedChat() {}, promptLoginGuide() {}, peekLoginCheckPending: () => false,
    hidePreparedChat() {}, schedulePullChatRecovery() {}, setAndroidScrollInteractionEnabled: nativeScroll,
  });
  return { ...api, props, nativeScroll, getElementById, setProperty, flush: () => ticks.splice(0).forEach((callback) => callback()) };
}

it("restores a prepared Harmony chat with no DOM lookup", () => {
  const tab = tabStage("APP-HARMONY", true);
  tab.show();
  tab.flush();
  expect(tab.getElementById).not.toHaveBeenCalled();
});

it("restores preloading only after the message list stays visible, and cancels on leaving", () => {
  vi.useFakeTimers();
  const props = { visible: true };
  const recover = vi.fn(() => true);
  const prepare = vi.fn();
  const stage = execute(`
    let contentMounted = true, pullChatRecoveryTimer = 0, stageAnimating = false;
    let pullGestureActive = false, closeGestureActive = false, pullChatUrl = "/chat?pullEntry=1";
    ${["canRecoverPullChat", "schedulePullChatRecovery"].map((name) => body(tabs, name)).join("\n")}
    return { schedule: schedulePullChatRecovery };
  `, {
    props, isAppInBackground: () => false, showCommercialTabs: { value: true },
    mainTabActivePath: { value: "/pages/message/message" }, pullChatActive: { value: false },
    pullTaskActive: { value: false }, chatWarmupBlocked: { value: true },
    canRecoverChatWarmupOnMessageList: () => true, recoverChatWarmupOnMessageList: recover,
    preparePullChat: prepare,
  });
  stage.schedule();
  vi.advanceTimersByTime(7999);
  expect(prepare).not.toHaveBeenCalled();
  props.visible = false;
  vi.advanceTimersByTime(1);
  expect(recover).not.toHaveBeenCalled();
  props.visible = true;
  stage.schedule();
  vi.advanceTimersByTime(8000);
  expect(recover).toHaveBeenCalledOnce();
  expect(prepare).toHaveBeenCalledExactlyOnceWith("/chat?pullEntry=1");
});

it("compensates native rebound and forwards the next Harmony pull exactly once", () => {
  vi.useFakeTimers();
  const emit = vi.fn();
  const pane = execute(`
    const PULL_MAX_DISTANCE = 360, HARMONY_PULL_SETTLE_MS = 300, paneScrollTop = 0;
    let harmonyPullActive = false, harmonyPullReleased = false, harmonyPullSettleTimer = 0;
    let pullDragging = false, pullCandidate = false, pullStartAt = 0, pullDistance = 0;
    const harmonyPullSettling = { value: false }, harmonyPullPaneStyle = { value: "" };
    ${["compensateHarmonyNativePull", "resetHarmonyPullGesture", "settleHarmonyPullGesture", "finishHarmonyPullGesture",
      "handleHarmonyPulling", "handleHarmonyPullRestore"].map((name) => body(conversationPane, name)).join("\n")}
    return { begin: () => { pullCandidate = true; },
      pulling: handleHarmonyPulling, finish: finishHarmonyPullGesture, restore: handleHarmonyPullRestore,
      style: harmonyPullPaneStyle };
  `, { emit, props: { pullEntryEnabled: true, menuVisible: false, scrollLocked: false } });

  pane.begin();
  pane.pulling({ detail: { dy: 200 } });
  pane.finish();
  pane.pulling({ detail: { dy: 35 } });
  expect(pane.style.value).toBe("top: -35px;");
  pane.restore();
  expect(pane.style.value).toBe("top: 0px;");

  pane.begin();
  pane.pulling({ detail: { dy: 70 } });
  pane.finish();
  vi.runAllTimers();
  pane.pulling({ detail: { dy: 25 } });
  expect(emit.mock.calls.map(([event, distance]) => [event, distance])).toEqual([
    ["pull-gesture-start", undefined], ["pull-gesture-move", 200], ["pull-gesture-end", 200],
    ["pull-gesture-start", undefined], ["pull-gesture-move", 70], ["pull-gesture-end", 70],
  ]);
  expect(pane.style.value).toBe("top: 0px;");
});

it("reuses the prepared chat when the message list returns to the same target", () => {
  const initialize = vi.fn();
  const unload = vi.fn();
  let promptSelection = 0;
  execute(`
    let pullChatUrl = "", pullChatOptions = null, pullChatShown = false, stageChatEl = null;
    const stageAnimating = false, pullGestureActive = false, closeGestureActive = false;
    const pullChatPrepared = { value: false }, pullChatActive = { value: false }, pullChatKey = { value: 0 };
    ${body(messageList, "buildAgentChatUrl")}
    ${["chatUrlParam", "makePullChatOptions", "mountPullChat", "preparePullChat"].map((name) => body(tabs, name)).join("\n")}
    preparePullChat(buildAgentChatUrl(10, "same-chat", 1, "Agent", "20"));
    preparePullChat(buildAgentChatUrl(10, "same-chat", 1, "Agent", "20"));
    preparePullChat(buildAgentChatUrl(10, "another-chat", 1, "Agent", "20"));
  `, {
    guidePromptQuery: () => `&guidePrompt=prompt-${++promptSelection}`,
    nextTick: (callback: () => void) => callback(),
    initPreparedChat: initialize,
    unloadPreparedChat: unload,
    chatWarmupBlocked: { value: false },
    samplePullChatPrepare() {},
    samplePullChatReuse() {},
  });
  expect(initialize.mock.calls).toEqual([[1, 0], [2, 0]]);
  expect(unload).toHaveBeenCalledTimes(1);
});

it.each([
  { platform: "APP-ANDROID", distance: 210, velocity: 0 },
  { platform: "APP-IOS", distance: 210, velocity: 0 },
  { platform: "APP-HARMONY", distance: 210, velocity: 0 },
  { platform: "APP-HARMONY", distance: 155, velocity: 1600 },
])(
  "opens exactly once after a $distance px pull with warmup blocked on $platform", ({ platform, distance, velocity }) => {
    vi.useFakeTimers();
    const ticks: Array<() => void> = [];
    const flush = () => ticks.splice(0).forEach((fn) => fn());
    const call = vi.fn();
    const commit = vi.fn();
    const paint = vi.fn();
    const blocked = { value: true };
    const mount = vi.fn();
    const previewUrl = { value: "" };
    const source = forPlatform(tabs, platform);
    const methods = ["discardPreparedChat", "releasePausedPullChat", "preparePullChat", "mountPullChat",
      "isPreparedChatCurrent", "initPreparedChat", "showPreparedChat", "handlePullGestureStart",
      "handlePullGestureMove", "applyPullFrame", "handlePullGestureEnd", "handlePullGestureCancel"];
    const stage = execute(`
      let pullChatUrl = "", pullChatOptions = null, stageChatEl = null, pullChatShown = false;
      let pullChatReady = false, pullFrameDistance = 0, pullCommitPending = false;
      let pullChatLayoutPending = false, pullChatLayoutTimer = 0, pullChatInitTimer = 0;
      let stageAnimating = false, pullGestureActive = false, closeGestureActive = false;
      let pullArmed = false, pullReachedTrigger = false, pullHapticFired = false;
      const contentMounted = true, pullChatKey = { value: 0 }, pullHintReached = { value: false };
      const pullChatPrepared = { value: true }, pullChatActive = { value: false }, activeIndex = { value: 0 };
      const pullChatRef = { value: null }, PULL_TRIGGER_PX = 182, PULL_FAST_MIN_PX = 142, PULL_FAST_VELOCITY = 900;
      const stageShellEl = { style: { setProperty: (_, value) => paint(value) } };
      const stageShellFadeEl = null, stageScrimEl = null, stagePullHintEl = null, stageTabBarEl = null;
      function resetPullStage() {
        pullGestureActive = false;
        pullCommitPending = false;
        releasePausedPullChat();
      }
      function unloadPreparedChat() { pullChatReady = false; pullChatRef.value = null; }
      ${methods.map((name) => body(source, name)).join("\n")}
      return { releasePausedPullChat, preparePullChat, pullChatActive, start: handlePullGestureStart, move: handlePullGestureMove,
        end: handlePullGestureEnd, cancel: handlePullGestureCancel, pullChatRef, pullChatPrepared };
    `, {
      props: { visible: true }, showCommercialTabs: { value: true }, isAppInBackground: () => false,
      nextTick: (fn: () => void) => ticks.push(fn), chatWarmupBlocked: blocked,
      makePullChatOptions: () => ({ convId: "42" }), samplePullChatPrepare: mount,
      harmonyPullPreviewUrl: previewUrl,
      invalidateShellHome() {}, clearStageAnimationTimer() {}, resolveStageNodes() {}, setStageTransition() {},
      firePullHaptic() {}, commitPullStage: commit, paint,
      applyHarmonyPullFrame: (distance: number) => paint(`translateY(${distance}px)`),
    });
    stage.pullChatActive.value = true;
    stage.releasePausedPullChat();
    expect(stage.pullChatPrepared.value).toBe(true);
    stage.pullChatActive.value = false;
    stage.releasePausedPullChat();
    const url = "/pages/message/chat?convId=42&pullEntry=1";
    stage.preparePullChat(url);
    expect(stage.pullChatPrepared.value).toBe(false);
    stage.start();
    stage.move(70);
    expect(paint).toHaveBeenLastCalledWith("translateY(70px)");
    stage.cancel();
    expect(stage.pullChatPrepared.value).toBe(false);

    stage.start();
    stage.move(210);
    stage.end(155, 1600);
    expect(stage.pullChatPrepared.value).toBe(false);
    expect(commit).not.toHaveBeenCalled();

    if (platform === "APP-HARMONY") {
      // 模拟反复短下拉。每次都让出渲染周期，取消不能触发任何一次完整挂载。
      for (let i = 0; i < 13; i++) {
        stage.start();
        stage.move(70);
        flush();
        stage.end(70, 0);
      }
      expect(mount).not.toHaveBeenCalled();
      expect(previewUrl.value).toBe(url);
      expect(vi.getTimerCount()).toBe(0);
      // 预览期间目标被替换，不得打开与预览不符的会话。
      stage.start();
      stage.move(210);
      stage.preparePullChat("/pages/message/chat?convId=43&pullEntry=1");
      stage.end(210, 0);
      expect(mount).not.toHaveBeenCalled();
    } else {
      expect(mount).toHaveBeenCalledTimes(2);
    }
    mount.mockClear();

    // 上一次取消的 nextTick 和新手势一起到达，仅初始化新实例。
    stage.start();
    stage.move(distance);
    stage.end(distance, velocity);
    stage.end(distance, velocity);
    expect(mount).toHaveBeenCalledOnce();
    flush();
    expect(commit).not.toHaveBeenCalled();
    stage.pullChatRef.value = { $callMethod: call };
    vi.advanceTimersByTime(16);
    expect(call.mock.calls.map(([method]) => method)).toEqual(["initFromOptions", "onPageReady", "onPageShow"]);
    expect(paint).toHaveBeenLastCalledWith(`translateY(${distance}px)`);
    expect(commit).toHaveBeenCalledOnce();
    expect(blocked.value).toBe(true);
  },
);

it("keeps message scans out of repeated chat scroll position probes", () => {
  const probe = body(timeline, "checkJumpLatest");
  expect(probe).toContain("markNewMsgTipSeen()");
  expect(probe).toContain("refreshNewMsgTipCount()");
  expect(body(timeline, "maxSeq")).toContain("return this.latestMessageSeq.value");
  expect(body(timeline, "refreshNewMsgTipCount")).toContain("newMsgTipCount = this.unreadTipCount.value");
  expect(body(timeline, "maxSeq")).not.toContain("messages.value");
  expect(body(timeline, "refreshNewMsgTipCount")).not.toContain("messages.value");
});

it("updates measured chat height without rebuilding the message index", () => {
  const measure = body(timeline, "measureChatWindow");
  expect(measure).toContain("chatRowOffsets.setHeight(entry.index, height)");
  expect(measure).not.toContain("syncChatWindowRows");
  expect(measure).not.toContain("messages.value");
});

it("keeps image loading animation ticks out of the chat page render", () => {
  expect(chat).toContain('<chat-message-list :runtime="chat" />');
  expect(chatMessageList).toContain("<chat-message-row");
  // d3863575c 起 spinner 只在本页自身加载态（imageLoading）下挂，且带 chatMediaRevision 门控
  expect(chatMessageRow).toContain('<chat-staged-spinner v-if="chatMediaRevision >= 0 && (automaticImagesAllowed || msg.local) && msg.imageLoading" :size="22" />');
  expect(chatMessageRow).toContain('<chat-staged-spinner v-if="chatMediaRevision >= 0 && (automaticImagesAllowed || msg.local) && att.imageLoading" :size="22" />');
  expect(chatMessageRow).not.toContain("imgSpinDeg");
  expect(chat).not.toContain("imgSpinDeg");
});

it("cancels the active voice drag when a long-press message menu opens", () => {
  const openMenu = body(messageList, "openRowMenu");
  expect(openMenu).toContain("endPartnerVoiceDrag(-1, -1, voiceDragToken)");
  expect(openMenu).toContain("voiceDragToken = 0");
  expect(openMenu.indexOf("endPartnerVoiceDrag(-1, -1, voiceDragToken)")).toBeLessThan(openMenu.indexOf("measureRow"));
});

it("loads an older page after one downward pull starting at the message boundary", () => {
  const load = vi.fn();
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    ref: (value: unknown) => ({ value }),
    resetChatSwipeClickGuard: vi.fn(),
    startChatVideoBackSwipe: vi.fn(),
  }, "APP-ANDROID");
  const gestures = new Gestures({
    timeline: { shouldPullHistoryFromTop: () => true, handleLoadOlder: load },
    keyboard: { dismissInputLift() {} },
  });
  gestures.handlePageTouchEnd = vi.fn();
  gestures.handleBodyTouchStart({ touches: [{ screenX: 20, screenY: 70 }] });
  const event = { changedTouches: [{ screenX: 20, screenY: 120 }] };
  gestures.handleBodyTouchEnd(event);
  gestures.handleBodyTouchEnd(event);
  expect(load).toHaveBeenCalledTimes(1);
});

function loadChatGestures() {
  const calls: { name: string; args: unknown[] }[] = [];
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    ref: (value: unknown) => ({ value }),
    resetChatSwipeClickGuard: vi.fn(),
    startChatVideoBackSwipe: vi.fn(),
    finishChatVideoBackSwipe: vi.fn(),
    markChatSwipeClickSwallowed: vi.fn(),
    chatMoreDrawerShown: { value: false },
    uni: { hideKeyboard: vi.fn() },
  }, "APP-ANDROID");
  const gestures = new Gestures({
    timeline: { entryFollowLatest: false, shouldPullHistoryFromTop: () => false, handleLoadOlder: vi.fn() },
    keyboard: { dismissInputLift() {} },
    emitSwipeStart: vi.fn(),
    emitSwipeMove: vi.fn(),
    emitSwipeEnd: vi.fn(),
    emitSwipeCancel: vi.fn(),
    emitClose: vi.fn(),
  });
  gestures.moreDrawerRef.value = {
    $callMethod: (name: string, ...args: unknown[]) => calls.push({ name, args }),
  };
  return { gestures, calls };
}

const finger = (x: number, y: number, id: number) => ({ identifier: id, screenX: x, screenY: y, clientX: x, clientY: y });

it("ignores two-finger taps on the chat body so the drawer cannot open from finger swap", () => {
  const { gestures, calls } = loadChatGestures();
  const right = finger(300, 400, 1);
  const left = finger(200, 400, 0);
  gestures.handlePageTouchStart({ touches: [right] });
  gestures.handlePageTouchStart({ touches: [right, left] });
  gestures.handlePageTouchMove({ touches: [right, left] });
  gestures.handlePageTouchEnd({ touches: [right], changedTouches: [left] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [right] });
  expect(calls).toEqual([]);
});

it("cancels an in-progress drawer drag when a second finger lands", () => {
  const { gestures, calls } = loadChatGestures();
  const first = finger(300, 400, 1);
  gestures.handlePageTouchStart({ touches: [first] });
  gestures.handlePageTouchMove({ touches: [finger(260, 402, 1)] });
  expect(calls.map((call) => call.name)).toEqual(["beginOpenDrag", "updateOpenDrag"]);
  gestures.handlePageTouchStart({ touches: [finger(260, 402, 1), finger(120, 402, 0)] });
  expect(calls.at(-1)).toEqual({ name: "endOpenDrag", args: [true] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(120, 402, 0)] });
  expect(calls.some((call) => call.name === "open")).toBe(false);
});

it("still follows a single-finger left swipe after a two-finger tap ends", () => {
  const { gestures, calls } = loadChatGestures();
  gestures.handlePageTouchStart({ touches: [finger(300, 400, 1)] });
  gestures.handlePageTouchStart({ touches: [finger(300, 400, 1), finger(200, 400, 0)] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(200, 400, 0)] });
  gestures.handlePageTouchStart({ touches: [finger(300, 400, 1)] });
  gestures.handlePageTouchMove({ touches: [finger(250, 402, 1)] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(250, 402, 1)] });
  expect(calls.map((call) => call.name)).toEqual(["beginOpenDrag", "updateOpenDrag", "updateOpenDrag", "endOpenDrag"]);
});

it("ignores split multi-touch events from Android where each finger arrives in its own touches array", () => {
  const { gestures, calls } = loadChatGestures();
  const right = finger(299.17, 459.77, 1);
  const left = finger(45.28, 512.6, 0);
  gestures.handlePageTouchStart({ touches: [right], changedTouches: [right] });
  gestures.handlePageTouchStart({ touches: [left], changedTouches: [left] });
  gestures.handlePageTouchMove({ touches: [left], changedTouches: [left] });
  gestures.handlePageTouchMove({ touches: [right], changedTouches: [right] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [left] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [right] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [right] });
  expect(calls).toEqual([]);
});

it("ignores a duplicate end event after a completed swipe", () => {
  const { gestures, calls } = loadChatGestures();
  gestures.handlePageTouchStart({ touches: [finger(300, 400, 1)] });
  gestures.handlePageTouchMove({ touches: [finger(250, 402, 1)] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(250, 402, 1)] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(45, 402, 0)] });
  expect(calls.some((call) => call.name === "open" || call.name === "close")).toBe(false);
});
