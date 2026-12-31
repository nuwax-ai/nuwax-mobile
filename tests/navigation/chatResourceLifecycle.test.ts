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
    ["onLoad", "onReady", "onShow", "onHide", "onUnload", "onBackPress", "onUnmounted", "onResize"]
      .map((name) => [name, (callback: (options?: unknown) => void) => { events[name] = callback; }]),
  );
  const ticks: (() => void)[] = [];
  const current = { value: null as { $callMethod: ReturnType<typeof vi.fn> } | null };
  const method = vi.fn();
  execute(script, {
    ...bindings,
    usePageSafeAreaTop: () => vi.fn(),
    ref: () => current,
    nextTick: (callback: () => void) => ticks.push(callback),
    clearAiContentHint() {},
    resetDockCallHint() {},
    applyDockCallHintFromOptions() {},
    ensureCloudAssistantCache: () => Promise.resolve(),
    applyAiContentHintFromRoute() {},
    registerVoteChatPage: () => () => {},
  });
  return {
    events,
    method,
    attach: () => { current.value = { $callMethod: method }; },
    flush: () => { ticks.splice(0).forEach((callback) => callback()); },
  };
}

afterEach(() => vi.useRealTimers());

it("鸿蒙聊天预载不创建未使用的弹窗容器，首次打开仍能显示和关闭", () => {
  const popup = readFileSync("components/uni-modal-popup/uni-modal-popup.uvue", "utf8");
  const setup = forPlatform(popup.split('<script setup lang="uts">')[1].split("</script>")[0], "APP-HARMONY")
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];/gm, "");
  function mount(inChat: boolean) {
    const emit = vi.fn();
    const expose = vi.fn();
    execute(setup + "\nexpose({ renderPageContainer, open, close })", {
      defineProps: () => ({}), withDefaults: (_: unknown, defaults: unknown) => defaults,
      ref: (value: unknown) => ({ value }), inject: (key: string) => inChat && key === "deferPageContainer",
      computed: vi.fn(), defineEmits: () => emit, ReliableTap: class { reset() {} },
      watch: vi.fn(), onUnmounted: vi.fn(), registerBackInterceptionGlobals: vi.fn(), defineExpose: vi.fn(), expose,
    });
    return { ...expose.mock.calls[0][0], emit };
  }
  const sheet = mount(true);
  expect(sheet.renderPageContainer.value).toBe(false);
  sheet.open();
  expect(sheet.renderPageContainer.value).toBe(true);
  expect(sheet.emit).toHaveBeenLastCalledWith("update-visible", true);
  sheet.close();
  expect(sheet.emit).toHaveBeenLastCalledWith("update-visible", false);
  expect(mount(false).renderPageContainer.value).toBe(true);
});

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
  const win = { windowHeight: 700 };
  const harmonyShellStyle = { value: "" };
  const pullChatActive = { value: prepared };
  const pullTaskActive = { value: false };
  const methods = ["showContent", "hideContent", "refreshVisibleLayout", "syncRestingStage", "screenHeight",
    "cancelUncommittedPull", "handleTaskPullStart", "handleTaskPullMove", "paintTaskPull", "resetTaskStage"];
  if (platform === "APP-HARMONY") methods.push("finishHarmonyStageCommit", "harmonyTransition", "hideHarmonyChatForTask", "restoreHarmonyChatAfterTask");
  else methods.push("translatePullShell", "clearShellTransform", "placeShellHome");
  if (platform !== "APP-HARMONY") methods.push("setStageHitTesting");
  const api = execute(`
    let safeArea = { value: null }, contentMounted = true, contentReady = true, stageAnimating = false;
    let pullIdleTimer = 0, chatPressureRecoveryTimer = 0, contentVisibilityRevision = 0, stageShellEl = node, stageChatEl = null;
    const stageTabBarEl = null, stageShellFadeEl = null, stagePullHintEl = null, stageScrimEl = null;
    let pullGestureActive = false, taskPulling = false, taskCloseActive = false, closeGestureActive = false, recordDragToken = 0;
    let taskArmed = false, taskReachedTrigger = false, taskHapticFired = false, harmonyChatHiddenForTask = false;
    const harmonyTabBarStyle = {}, harmonyChatStyle = {}, harmonyTaskStyle = {}, harmonyShellFadeStyle = {};
    const harmonyScrimStyle = {}, harmonyPullHintStyle = {}, pullStageTask = {}, pullHintReached = {};
    const PULL_TRIGGER_PX = 132, PULL_CHAT_BASE_SCALE = .7, SCRIM_DIM_OPACITY = .3, pullHintTopPx = 0, PULL_HINT_BACKGROUND_COLOR = "";
    ${methods.map((name) => body(source, name)).join("\n")}
    return { show: showContent, hide: hideContent, start: handleTaskPullStart, move: handleTaskPullMove,
      cancel: cancelUncommittedPull, pulling: () => taskPulling };
  `, {
    props,
    showCommercialTabs: { value: true },
    pullChatPrepared: { value: prepared },
    pullChatActive, pullTaskActive, pullTaskPrepared: { value: true }, activeIndex: { value: 2 },
    pullShellEl: { value: null }, pullShellFallback: { value: "" }, node: { style: { setProperty } }, harmonyShellStyle,
    partnerVoiceAlive: { value: false }, cancelPartnerVoiceDrag() {}, syncPageTop() {}, setNodeTransition() {},
    invalidateShellHome() {}, clearStageAnimationTimer() {}, resolveStageNodes() {}, setStageTransition() {},
    taskBackNode: () => null, pullHintProgress: () => 0, scheduleClearShellTransform() {},
    mainTabPageVisible: { value: false },
    mainTabActivePath: { value: "/pages/message/message" },
    nextTick: (callback: () => void) => ticks.push(callback),
    isAppInBackground: () => false,
    uni: { getElementById, getWindowInfo: () => win },
    syncMainTabEdition() {}, readMainTabSafeArea() {}, syncNativeTabBarState() {}, syncMainTabLocation() {},
    recordDiagnosticTabShow() {}, showPreparedChat() {}, promptLoginGuide() {}, peekLoginCheckPending: () => false,
    hidePreparedChat() {}, scheduleChatPressureRecovery() {}, setAndroidScrollInteractionEnabled: nativeScroll,
  });
  return { ...api, props, win, pullTaskActive, harmonyShellStyle, nativeScroll, getElementById, setProperty, flush: () => ticks.splice(0).forEach((callback) => callback()) };
}

const platforms = ["APP-IOS", "APP-ANDROID", "APP-HARMONY"];
it.each(platforms)("%s 隐藏或切换 Tab 会撤销发现页未提交的下拉并忽略迟到位移", platform => {
  const tab = tabStage(platform, false);
  tab.start();
  tab.move(84);
  expect(tab.pulling()).toBe(true);
  tab.props.visible = false;
  tab.hide();
  tab.start();
  tab.props.visible = true;
  tab.show();
  tab.flush();
  tab.move(120);
  expect(tab.pulling()).toBe(false);
  if (platform === "APP-HARMONY") expect(tab.harmonyShellStyle.value).toContain("transform: none; pointer-events: auto");
  else expect(tab.setProperty).toHaveBeenLastCalledWith("pointer-events", "auto");
  tab.start();
  tab.move(84);
  tab.cancel();
  expect(tab.pulling()).toBe(false);
});

it.each(platforms)("%s 仅恢复当前已提交层，隐藏期间改变高度后重新校准", platform => {
  vi.useFakeTimers();
  for (const chat of [true, false]) {
    const tab = tabStage(platform, chat);
    tab.pullTaskActive.value = !chat;
    tab.show();
    tab.props.visible = false;
    tab.hide();
    tab.flush();
    expect(tab.setProperty).not.toHaveBeenCalled();
    tab.win.windowHeight = 0;
    tab.props.visible = true;
    tab.show();
    tab.flush();
    expect(tab.setProperty).not.toHaveBeenCalled();
    expect(tab.harmonyShellStyle.value).toBe("");
    tab.win.windowHeight = 840;
    vi.advanceTimersByTime(150);
    if (platform === "APP-HARMONY") {
      expect(tab.getElementById).not.toHaveBeenCalled();
      expect(tab.harmonyShellStyle.value).toContain("translateY(840px); pointer-events: none");
    } else {
      expect(tab.setProperty).toHaveBeenCalledWith("transform", "translateY(840px)");
      expect(tab.setProperty).toHaveBeenCalledWith("pointer-events", "none");
    }
    if (chat) expect(tab.nativeScroll).toHaveBeenLastCalledWith("im-chat-body", true);
  }
});

it("ends each Harmony top pull once and drops canceled or horizontal gestures", () => {
  const emit = vi.fn();
  const source = forPlatform(conversationPane, "APP-HARMONY");
  const pane = execute(`
    const PULL_MAX_DISTANCE = 360, paneScrollTop = 0;
    let pullDragging = false, pullCandidate = false, pullStartAt = 0, pullDistance = 0;
    let pullStartX = 0, pullStartY = 0;
    ${["resetPullGesture", "emitPaneTouchMove", "handlePaneTouchStart", "handlePaneTouchMove",
      "handlePaneTouchEnd", "handlePaneTouchCancel"].map((name) => body(source, name)).join("\n")}
    return { start: handlePaneTouchStart, move: handlePaneTouchMove, end: handlePaneTouchEnd, cancel: handlePaneTouchCancel };
  `, { emit, props: { pullEntryEnabled: false, menuVisible: false, scrollLocked: false } });

  const touch = (screenX: number, screenY: number) => ({ touches: [{ screenX, screenY }], preventDefault() {} });
  pane.start(touch(100, 200));
  pane.move(touch(103, 199));
  pane.move(touch(100, 400));
  pane.end(touch(100, 400));
  pane.end(touch(100, 400));
  pane.start(touch(100, 200));
  pane.move(touch(180, 220));
  pane.end(touch(180, 220));
  pane.start(touch(100, 200));
  pane.move(touch(100, 270));
  pane.cancel(touch(100, 270));
  pane.end(touch(100, 270));
  expect(emit.mock.calls.filter(([event]) => event.startsWith("pull-gesture")).map(([event, distance]) => [event, distance])).toEqual([
    ["pull-gesture-start", undefined], ["pull-gesture-move", 200], ["pull-gesture-end", 200],
    ["pull-gesture-start", undefined], ["pull-gesture-move", 70], ["pull-gesture-cancel", undefined],
  ]);
});

it("keeps Harmony Discover top pulls on one gesture path through release and cancel", () => {
  const emit = vi.fn();
  const callDrawerMethod = vi.fn();
  const source = forPlatform(readFileSync("pages/discover/discover-content.uvue", "utf8"), "APP-HARMONY");
  const methods = ["resetPullGesture", "resetEdgeSwipeGesture", "releaseDiscoverHorizontal", "discoverEarlyHorizontal",
    "markDiscoverClickSuppressed", "clearDiscoverClickSuppressed", "discoverSwipeSlop",
    "claimDiscoverHorizontal", "onDiscoverEdgeTouchStart", "onDiscoverEdgeTouchMove", "onDiscoverEdgeTouchEnd",
    "onDiscoverEdgeTouchCancel", "handleDiscoverScroll", "handleDiscoverTouchStart", "handleDiscoverTouchMove",
    "handleDiscoverTouchEnd", "handleDiscoverTouchCancel"];
  const pane = execute(`
    const PULL_MAX_DISTANCE = 360, isLoggedIn = { value: true }, discoverHorizontalLock = { value: false };
    let discoverAxis = "", paneScrollTop = 0, pullStartX = 0, pullStartY = 0, pullStartAt = 0, pullDistance = 0;
    let pullDragging = false, pullCandidate = false, edgeSwipeTracking = false, edgeSwipeLocked = false;
    let edgeSwipeFired = false, edgeDrawerDragStarted = false, edgeSwipeStartX = 0, edgeSwipeStartY = 0;
    let discoverClickSuppressed = false;
    ${methods.map((name) => body(source, name)).join("\n")}
    return { start: handleDiscoverTouchStart, move: handleDiscoverTouchMove, end: handleDiscoverTouchEnd,
      cancel: handleDiscoverTouchCancel, scroll: handleDiscoverScroll };
  `, { emit, callDrawerMethod, hasOpenPopup: () => false, gestureTouchSlop: () => 0,
    drawerGestureSlop: (systemSlop: number, minimum: number) => systemSlop < minimum ? minimum : systemSlop,
    isDrawerHorizontalSwipe: (dx: number, dy: number, slop: number) => Math.abs(dx) > slop && Math.abs(dx) > Math.abs(dy) });
  const touch = (screenX: number, screenY: number) => {
    const point = { screenX, screenY, clientX: 0, clientY: 0 };
    return { touches: [point], changedTouches: [point], preventDefault() {}, stopPropagation() {} };
  };

  pane.start(touch(100, 200));
  pane.move(touch(100, 270));
  pane.move(touch(100, 390));
  pane.end(touch(100, 390));
  pane.end(touch(100, 390));
  pane.start(touch(100, 200));
  pane.move(touch(100, 280));
  pane.cancel(touch(100, 280));

  pane.scroll({ detail: { scrollTop: 35 } });
  pane.start(touch(100, 200));
  pane.move(touch(100, 370));
  pane.end(touch(100, 370));
  pane.scroll({ detail: { scrollTop: 0 } });
  pane.start(touch(100, 200));
  pane.move(touch(175, 205));
  pane.end(touch(175, 205));

  expect(emit.mock.calls.map(([event, distance]) => [event, distance])).toEqual([
    ["pull-gesture-start", undefined], ["pull-gesture-move", 70], ["pull-gesture-move", 190], ["pull-gesture-end", 190],
    ["pull-gesture-start", undefined], ["pull-gesture-move", 80], ["pull-gesture-cancel", undefined],
  ]);
  expect(callDrawerMethod).toHaveBeenCalledWith("beginOpenDrag", null, false);
  expect(callDrawerMethod).toHaveBeenLastCalledWith("endOpenDrag", false, true);
});

it("opens the cloud assistant from the message pull and falls back when it is absent", () => {
  const source = forPlatform(messageList, "APP-ANDROID");
  const start = source.indexOf("  const pullCloudAssistant =");
  const targetSelection = source.slice(start, source.indexOf("  function buildAgentChatUrl", start));
  const defaultUrl = "/pages/message/chat?convId=default&convType=1&agentId=10&pullEntry=1";
  const cloud = { convId: "9123456789123456789", convType: 1, tag: "CloudAssistant",
    displayName: "云助理 & 工作", avatarUrl: "", peerAgentId: 0, peerUserId: "20" };
  const conversations = { value: [{ ...cloud, convType: 2 }, { ...cloud, tag: "CloudBot" }] };
  const emit = vi.fn();
  const pull = execute(`
    ${body(source, "buildCloudAssistantPullUrl")}
    ${targetSelection}
    const pullChatKey = { value: 0 };
    ${body(tabs, "chatUrlParam")}
    ${body(tabs, "makePullChatOptions")}
    return { start: handlePullGestureStart, options: makePullChatOptions };
  `, {
    conversations, emit, defaultPullChatUrl: { value: defaultUrl },
    computed: (get: () => unknown) => ({ get value() { return get(); } }),
    watch() {},
    displayConvName: (row: typeof cloud) => row.displayName,
  });

  pull.start();
  expect(emit.mock.calls).toEqual([["prepare-pull-chat", defaultUrl], ["pull-gesture-start", true]]);
  emit.mockClear();
  conversations.value.push(cloud);
  pull.start();
  const [prepare, startGesture] = emit.mock.calls;
  expect(prepare[0]).toBe("prepare-pull-chat");
  expect(pull.options(prepare[1])).toMatchObject({
    convId: cloud.convId, name: cloud.displayName, peerSubject: "2", peerTag: "CloudAssistant", peerId: "20",
  });
  expect(startGesture).toEqual(["pull-gesture-start", true]);
  emit.mockClear();
  conversations.value.pop();
  pull.start();
  expect(emit).toHaveBeenNthCalledWith(1, "prepare-pull-chat", defaultUrl);
});

it("鸿蒙合并会话刷新期间的短暂切换，下拉时立即使用最新目标", () => {
  vi.useFakeTimers();
  const source = forPlatform(messageList, "APP-HARMONY");
  const emit = vi.fn();
  const target = { value: "first" };
  const assistant = { convId: "third", lastMsgDigest: "当前智能体的消息" };
  let session = "user";
  const pull = execute(`
    let messagePageDisposed = false;
    let change;
    function watch(_target, fn) { change = fn; }
    ${source.slice(source.indexOf("  let pullTargetTimer"), source.indexOf("  function buildAgentChatUrl"))}
    return { change, start: handlePullGestureStart };
  `, { emit, pullChatTargetUrl: target, isAppInBackground: () => false,
    pullCloudAssistant: { value: assistant }, messagePageSession: session, getImSessionStamp: () => session });
  pull.change("first", "");
  expect(emit).toHaveBeenCalledWith("prepare-pull-chat", "first");
  emit.mockClear();
  target.value = "temporary";
  pull.change(target.value, "first");
  vi.advanceTimersByTime(100);
  target.value = "second";
  pull.change(target.value, "temporary");
  vi.advanceTimersByTime(250);
  expect(emit.mock.calls).toEqual([["prepare-pull-chat", "second"]]);
  emit.mockClear();
  target.value = "third";
  pull.change(target.value, "second");
  pull.start();
  vi.advanceTimersByTime(300);
  expect(emit.mock.calls).toEqual([["prepare-pull-chat", "third"], ["pull-gesture-start", true, assistant]]);
  emit.mockClear();
  session = "another";
  pull.start();
  expect(emit).not.toHaveBeenCalled();
});

it("鸿蒙目标缺失时松手后节流重试，恢复后和切账号后不再发起请求", () => {
  vi.useFakeTimers();
  const source = forPlatform(messageList, "APP-HARMONY");
  const refresh = vi.fn();
  const target = { value: "" };
  let session = "a";
  const end = execute(`
    ${source.slice(source.indexOf("  let pullTargetTimer"), source.indexOf("  function cancelPullTargetTimer"))}
    ${body(source, "handlePullGestureEnd")}
    return handlePullGestureEnd;
  `, {
    emit() {}, messagePageDisposed: false, messagePageVisible: { value: true }, isAppInBackground: () => false,
    messagePageSession: session, getImSessionStamp: () => session, prefetchInFlight: false,
    pullChatTargetUrl: target, refreshPullEntryAgent: refresh,
  });
  end(360, 500);
  end(360, 500);
  expect(refresh).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(5000);
  end(360, 500);
  expect(refresh).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(5000);
  target.value = "recovered";
  end(360, 500);
  target.value = "";
  session = "b";
  end(360, 500);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("鸿蒙切后台不派发预载聊天目标，回前台只派发最新目标", () => {
  vi.useFakeTimers();
  const source = forPlatform(messageList, "APP-HARMONY");
  const emit = vi.fn();
  const target = { value: "first" };
  let background = false;
  const watchers: ((...args: any[]) => void)[] = [];
  execute(`
    let messagePageDisposed = false;
    function watch(_target, fn) { watchers.push(fn); }
    ${source.slice(source.indexOf("  let pullTargetTimer"), source.indexOf("  function rememberPrefetchedConversation"))}
  `, { emit, pullChatTargetUrl: target, isAppInBackground: () => background, watchers });
  const change = watchers[0];
  const onBackground = watchers[1];
  const onForeground = watchers[2];
  change("first", "");
  expect(emit).toHaveBeenCalledWith("prepare-pull-chat", "first");
  emit.mockClear();
  background = true;
  target.value = "peer-1";
  onBackground();
  change("peer-1", "first");
  vi.advanceTimersByTime(250);
  expect(emit).not.toHaveBeenCalled();
  target.value = "peer-2";
  change("peer-2", "peer-1");
  vi.advanceTimersByTime(250);
  expect(emit).not.toHaveBeenCalled();
  background = false;
  onForeground();
  expect(emit.mock.calls).toEqual([["prepare-pull-chat", "peer-2"]]);
  emit.mockClear();
  target.value = "peer-3";
  change("peer-3", "peer-2");
  onBackground();
  vi.advanceTimersByTime(300);
  expect(emit).not.toHaveBeenCalled();
  background = false;
  onForeground();
  expect(emit.mock.calls).toEqual([["prepare-pull-chat", "peer-3"]]);
});

it("鸿蒙后台推迟准备，回前台即使离屏节点未释放也只同步最新预览目标", () => {
  vi.useFakeTimers();
  const source = forPlatform(tabs, "APP-HARMONY");
  const initialize = vi.fn();
  const unload = vi.fn();
  const update = vi.fn();
  let background = true;
  let pendingReleases = false;
  const api = execute(`
    const harmonyPullCanOpenChat = true;
    const pullChatRef = { value: null }, pullChatReady = false;
    let pullChatSession = "", pullChatUrl = "", pullChatOptions = null, pullChatShown = false, stageChatEl = null;
    const stageAnimating = false, pullGestureActive = false, closeGestureActive = false;
    let backgroundDeferredPullChatUrl = "", resumePrepareGuardUntil = 0;
    const RESUME_PREPARE_GUARD_MS = 3000;
    const pullChatPrepared = { value: false }, pullChatActive = { value: false }, pullChatKey = { value: 0 };
    ${["chatUrlParam", "makePullChatOptions", "pullTargetChange", "tracePullTarget", "mountPullChat", "preparePullChatWithGuard", "preparePullChat",
      "applyBackgroundDeferredPullChat"].map((name) => body(source, name)).join("\n")}
    return { preparePullChat, apply: applyBackgroundDeferredPullChat,
      setGuard: (until: number) => { resumePrepareGuardUntil = until; },
      deferred: () => backgroundDeferredPullChatUrl, target: () => pullChatUrl };
  `, {
    props: { visible: true }, isAppInBackground: () => background, appBackgroundRevision: { value: 1 },
    hasPendingDetachedDomReleases: () => pendingReleases,
    nextTick: (callback: () => void) => callback(),
    getImSessionStamp: () => "account", initPreparedChat: initialize, unloadPreparedChat: unload, update,
    recordDiagnosticMeasurements() {}, samplePullChatPrepare() {}, samplePullChatReuse() {},
    applyDockCallHintFromOptions() {},
  });
  const url = "/pages/message/chat?convId=42&pullType=1&agentId=10&peerId=20&pullEntry=1";
  api.preparePullChat(url);
  expect(initialize).not.toHaveBeenCalled();
  expect(api.deferred()).toBe(url);
  background = false;
  api.setGuard(Date.now() + 3000);
  api.preparePullChat(url);
  expect(initialize).not.toHaveBeenCalled();
  expect(api.apply(false)).toBe(false);
  expect(api.apply(true)).toBe(true);
  // 起手只准备预览，未松手确认时不挂载。
  expect(initialize).not.toHaveBeenCalled();
  expect(api.deferred()).toBe("");

  vi.advanceTimersByTime(3100);
  pendingReleases = true;
  api.preparePullChat(url + "&v=1");
  api.preparePullChat(url + "&v=2");
  expect(api.target()).toBe(url + "&v=2");
  expect(initialize).not.toHaveBeenCalled();
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 预载云助理刷新时回退到同一默认智能体不重建，真实身份改变仍替换", platform => {
  const source = forPlatform(tabs, platform);
  const target = "/pages/message/chat?convId=42&convType=1&peerSubject=2&agentId=10&peerId=20&pullEntry=1";
  const change = execute(`
    const pullChatPrepared = { value: true };
    ${body(source, "chatUrlParam")}
    ${body(source, "pullTargetChange")}
    return pullTargetChange;
  `, { pullChatUrl: target + "&peerTag=CloudAssistant&avatar=icon" });
  expect(change(target)).toBe("same");
  const partial = target.replace("&agentId=10", "") + "&peerTag=CloudAssistant";
  expect(change(partial)).toBe("same");
  expect(change(partial.replace("peerId=20", "peerId=21"))).toBe("peer");
  expect(change(partial.replace("&peerId=20", ""))).toBe("peer");
  expect(change(partial.replace("CloudAssistant", "CloudBot"))).toBe("peer");
  expect(change(target.replace("peerId=20", "peerId=21"))).toBe("peer");
  expect(change(target.replace("agentId=10", "agentId=11"))).toBe("peer");
  expect(change(target + "&peerTag=CloudBot")).toBe("peer");
  expect(change(target.replace("convId=42", "convId=43"))).toBe("conversation");
});

it.each(["APP-ANDROID", "APP-IOS"])("%s reuses the prepared chat when the message list returns to the same target", platform => {
  const source = forPlatform(tabs, platform);
  const initialize = vi.fn();
  const unload = vi.fn();
  const update = vi.fn();
  let promptSelection = 0;
  execute(`
    const harmonyPullCanOpenChat = true;
    const pullChatRef = {value: { $callMethod: update }}, pullChatReady = true;
    let pullChatSession = "", pullChatUrl = "", pullChatOptions = null, pullChatShown = false, stageChatEl = null;
    let backgroundDeferredPullChatUrl = "", resumePrepareGuardUntil = 0;
    const RESUME_PREPARE_GUARD_MS = 3000;
    const stageAnimating = false, pullGestureActive = false, closeGestureActive = false;
    const pullChatPrepared = { value: false }, pullChatActive = { value: false }, pullChatKey = { value: 0 };
    ${body(messageList, "buildAgentChatUrl")}
    ${["chatUrlParam", "makePullChatOptions", "pullTargetChange", "tracePullTarget", "mountPullChat", "preparePullChatWithGuard", "preparePullChat"].map((name) => body(source, name)).join("\n")}
    preparePullChat(buildAgentChatUrl(10, "same-chat", 1, "Agent", "20"));
    preparePullChat(buildAgentChatUrl(10, "same-chat", 1, "Agent", "20"));
    preparePullChat(buildAgentChatUrl(10, "same-chat", 1, "New name", "20") + "&avatar=changed");
    preparePullChat(buildAgentChatUrl(10, "another-chat", 1, "Agent", "20"));
    preparePullChat(buildAgentChatUrl(10, "another-chat", 1, "Agent", "21"));
  `, {
    update,
    isAppInBackground: () => false,
    appBackgroundRevision: { value: 0 },
    hasPendingDetachedDomReleases: () => false,
    guidePromptQuery: () => `&guidePrompt=prompt-${++promptSelection}`,
    nextTick: (callback: () => void) => callback(),
    getImSessionStamp: () => "account", initPreparedChat: initialize,
    unloadPreparedChat: unload,
    recordDiagnosticMeasurements() {},
    samplePullChatPrepare() {},
    applyDockCallHintFromOptions() {},
    samplePullChatReuse() {},
  });
  expect(initialize.mock.calls).toEqual([[1, 0], [2, 0], [3, 0]]);
  expect(unload).toHaveBeenCalledTimes(2);
  expect(update.mock.calls).toEqual([["syncPullPresentation", "New name", "changed"]]);
});


it("鸿蒙下拉等首帧时已经滑动，首帧完成后只等剩余动画", () => {
  vi.useFakeTimers();
  const shell = { value: "" };
  const stage = execute(`
    const PULL_COMMIT_DURATION_MS = 340, harmonyChatHiddenForTask = false;
    let pullSlideEndsAt = 0;
    const harmonyShellFadeStyle = {}, harmonyChatStyle = {}, harmonyTabBarStyle = {}, harmonyPullHintStyle = {};
    const pullHintTopPx = 0, PULL_HINT_BACKGROUND_COLOR = "";
    ${body(tabs,"harmonyTransition")}
    ${body(forPlatform(tabs,"APP-HARMONY"),"startPullSlide")}
    ${body(tabs,"remainingPullSlide")}
    return { begin: startPullSlide, remaining: remainingPullSlide };
  `, { harmonyShellStyle: shell, uni: { getWindowInfo: () => ({ windowHeight: 800 }) } });
  stage.begin();
  expect(shell.value).toContain("translateY(800px)");
  vi.advanceTimersByTime(210);
  expect(stage.remaining()).toBe(130);
  stage.begin();
  vi.advanceTimersByTime(600);
  expect(stage.remaining()).toBe(0);
  expect(stage.remaining()).toBe(0);
});

it.each([
  { platform: "APP-ANDROID", distance: 210, velocity: 0 },
  { platform: "APP-IOS", distance: 210, velocity: 0 },
  { platform: "APP-HARMONY", distance: 210, velocity: 0 },
  { platform: "APP-HARMONY", distance: 155, velocity: 1600 },
  { platform: "APP-HARMONY", distance: 210, velocity: 0, resumed: true },
  { platform: "APP-HARMONY", distance: 360, velocity: 287, stalled: true },
])(
  "opens once on $platform after a $distance px pull (resumed=$resumed)", ({ platform, distance, velocity, resumed, stalled }) => {
    vi.useFakeTimers();
    const ticks: Array<() => void> = [];
    const flush = () => ticks.splice(0).forEach((fn) => fn());
    const call = vi.fn();
    const commit = vi.fn();
    const paint = vi.fn();
    const mount = vi.fn();
    const slide = vi.fn();
    const previewUrl = { value: "" };
    const previewRows = { value: [] };
    const fallback = { value: "" };
    const shellNode = { style: { setProperty: (_: string, value: string) => paint(value) } };
    const currentShell = { value: shellNode as typeof shellNode | null };
    let account = "first";
    const source = forPlatform(tabs, platform);
    const renders: Array<() => void> = [];
    const release = stalled ? loadUtsClass("utils/harmonyDomRelease.uts",
      "({ enqueueNativeRelease, hasPendingDetachedDomReleases })",
      { canRecordLocalDiagnosticLogs: () => false }, platform) : null;
    const methods = ["clearStageNodes", "resolveStageNodes", "resetPullStage",
      "discardPreparedChat", "preparePullChatWithGuard", "preparePullChat", "mountPullChat", "pullTargetChange", "tracePullTarget", "chatUrlParam",
      "isPreparedChatCurrent", "initPreparedChat", "showPreparedChat", "handlePullGestureStart",
      "handlePullGestureMove", "applyPullFrame", "handlePullGestureEnd", "handlePullGestureCancel",
      "applyBackgroundDeferredPullChat"];
    if (platform === "APP-HARMONY") methods.push("cancelPullIdleRelease", "finishHarmonyPullFeedback", "clearHarmonyPullSettleTimer",
      "waitForHarmonyPullEntry", "handlePullEntrySettled", "scheduleHarmonyPullMount");
    else methods.push("translatePullShell", "clearShellTransform");
    const stage = execute(`
      let pullChatSession = "", pullChatUrl = "", pullChatOptions = null, stageChatEl = null, pullChatShown = false;
      let pullChatReady = false, pullFrameDistance = 0, pullCommitPending = false;
      let backgroundDeferredPullChatUrl = "", resumePrepareGuardUntil = 0;
      const RESUME_PREPARE_GUARD_MS = 3000;
      const harmonyPullChatSettled = { value: false };
      let pullIdleTimer = 0, harmonyPullSettleTimer = 0, pullSlideEndsAt = 0;
      let pullChatLayoutPending = false, pullChatLayoutTimer = 0, pullChatInitTimer = 0;
      let stageAnimating = false, pullGestureActive = false, closeGestureActive = false;
      let pullArmed = false, pullReachedTrigger = false, pullHapticFired = false, harmonyPullCanOpenChat = true, harmonyDeferredPullChatUrl = "";
      const contentMounted = true, pullChatKey = { value: 0 }, pullHintReached = { value: false };
      const pullChatPrepared = { value: false }, pullChatActive = { value: false }, activeIndex = { value: 0 };
      const pullChatRef = { value: null }, PULL_TRIGGER_PX = 182, PULL_FAST_MIN_PX = 142, PULL_FAST_VELOCITY = 900;
      let stageShellEl = null, stageTaskEl = null;
      let stageShellFadeEl = null, stageScrimEl = null, stagePullHintEl = null, stageTabBarEl = null;
      const pullTaskPrepared = { value: false }, pullTaskActive = { value: false }, taskPulling = false;
      let stageAnimationTimer = 0;
      const STAGE_DURATION_MS = 200;
      function unloadPreparedChat() { pullChatReady = false; harmonyPullChatSettled.value = false; pullChatRef.value = null; }
      ${methods.map((name) => body(source, name)).join("\n")}
      if (resumed) resumePrepareGuardUntil = Date.now() + RESUME_PREPARE_GUARD_MS;
      return { preparePullChat, start: handlePullGestureStart, move: handlePullGestureMove,
        settled: typeof handlePullEntrySettled === "function" ? handlePullEntrySettled : null, pullChatKey,
        end: handlePullGestureEnd, cancel: handlePullGestureCancel, reset: resetPullStage, pullChatRef, pullChatPrepared };
    `, {
      resumed, getImSessionStamp: () => account, appBackgroundRevision: { value: resumed ? 1 : 0 },
      props: { visible: true }, showCommercialTabs: { value: true }, isAppInBackground: () => false,
      hasPendingDetachedDomReleases: () => release?.hasPendingDetachedDomReleases() ?? false,
      nextTick: (fn: () => void) => ticks.push(fn),
      makePullChatOptions: () => ({ convId: "42" }), samplePullChatPrepare: mount, recordDiagnosticMeasurements() {},
      applyDockCallHintFromOptions() {},
      samplePullChatReuse() {},
      pullPreviewUrl: previewUrl, pullPreviewEl: { value: null }, pullShellEl: currentShell,
      pullPreviewRows: previewRows, pullChatPreview: (convId: string) => [convId],
      pullDiagnostics: { start() {}, move() {}, record() {}, reject() {} }, pullShellFallback: fallback, uni: { getElementById: () => null },
      invalidateShellHome() {}, placeShellHome() {}, clearStageAnimationTimer() {}, setStageTransition() {},
      setStageHitTesting() {}, setAndroidScrollInteractionEnabled() {}, hidePreparedChat() {}, resetHarmonyStageStyles() {},
      firePullHaptic() {}, commitPullStage: commit, startPullSlide: slide, paint,
      applyHarmonyPullFrame: (distance: number) => paint(`translateY(${distance}px)`),
    });
    const url = "/pages/message/chat?convId=42&pullEntry=1";
    if (stalled) {
      const dispose = vi.fn();
      const document = { waitNativeRender: (fn: () => void) => renders.push(fn) };
      const row = { page: { document }, isConnected: false, children: [], parentNode: null, dispose };
      release.enqueueNativeRelease(row, "chat-window-origin", [row]);
      renders.shift()!(); // 旧页面的第二个渲染回调一直未返回。
      const pull = () => {
        stage.preparePullChat(url);
        stage.start(true);
        stage.move(distance);
        expect(previewUrl.value).toBe(url);
        expect(mount).not.toHaveBeenCalled();
        stage.end(distance, velocity);
        vi.advanceTimersByTime(16);
        expect(mount).not.toHaveBeenCalled();
      };
      // 连续取消不能留下挂载定时器，也不能提前释放旧页面节点。
      for (let i = 0; i < 35; i++) {
        pull();
        stage.reset(false);
        vi.advanceTimersByTime(100);
      }
      pull();
      stage.preparePullChat(url + "&peerId=other");
      vi.advanceTimersByTime(100);
      expect(mount).not.toHaveBeenCalled();
      pull();
      account = "other";
      vi.advanceTimersByTime(100);
      expect(mount).not.toHaveBeenCalled();
      account = "first";
      pull();
      vi.advanceTimersByTime(48);
      expect(mount).toHaveBeenCalledOnce();
      expect(dispose).not.toHaveBeenCalled();
      expect(release.hasPendingDetachedDomReleases()).toBe(true);
      stage.pullChatRef.value = { $callMethod: call };
      flush();
      stage.settled(stage.pullChatKey.value);
      expect(commit).toHaveBeenCalledOnce();
      renders.shift()!();
      expect(dispose).toHaveBeenCalledOnce();
      expect(release.hasPendingDetachedDomReleases()).toBe(false);
      vi.advanceTimersByTime(3000);
      expect(mount).toHaveBeenCalledOnce();
      expect(commit).toHaveBeenCalledOnce();
      return;
    }
    if (resumed) {
      // PLA-AL10 在恢复 726ms 和 2107ms 各换了一次目标，第三次特意跨过保护期。
      vi.advanceTimersByTime(726);
      stage.preparePullChat(url + "&peerId=1");
      vi.advanceTimersByTime(1381);
      stage.preparePullChat(url + "&peerId=2");
      stage.start();
      stage.move(12);
      stage.end(12, 0);
      vi.advanceTimersByTime(1200);
      stage.preparePullChat(url);
      stage.start();
      stage.move(distance);
      expect(previewUrl.value).toBe(url);
      stage.preparePullChat(url + "&peerId=3");
      stage.end(distance, velocity);
      vi.advanceTimersByTime(200);
      expect(mount).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      stage.start();
      stage.move(distance);
      expect(previewUrl.value).toBe(url + "&peerId=3");
      expect(mount).not.toHaveBeenCalled();
      stage.end(distance, velocity);
      expect(slide).toHaveBeenCalledOnce();
      expect(mount).not.toHaveBeenCalled();
      vi.advanceTimersByTime(16);
      expect(mount).toHaveBeenCalledOnce();
      stage.pullChatRef.value = { $callMethod: call };
      flush();
      expect(commit).not.toHaveBeenCalled();
      stage.settled(stage.pullChatKey.value);
      expect(commit).toHaveBeenCalledOnce();
      return;
    }
    if (platform === "APP-HARMONY") {
      // The backend target may arrive while the list is already following a pull.
      stage.start(false);
      stage.move(210);
      stage.preparePullChat(url);
      stage.end(210, 0);
      expect(mount).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      expect(mount).not.toHaveBeenCalled();

      // 冷启动：列表、预取、列表依次返回，同一会话缺少不同的身份字段。
      const assistant = url + "&peerSubject=2&peerId=20&peerTag=CloudAssistant";
      const agent = url + "&peerSubject=2&peerId=20&agentId=10";
      for (const target of [assistant, agent, assistant]) {
        stage.preparePullChat(target);
        vi.advanceTimersByTime(700);
      }
      stage.start();
      stage.move(12);
      expect(previewRows.value).toEqual(["42"]);
      stage.end(12, 0);
      vi.advanceTimersByTime(200);
      expect(previewRows.value).toEqual([]);
      expect(mount).not.toHaveBeenCalled();
      stage.start();
      stage.move(distance);
      expect(previewUrl.value).toBe(assistant);
      expect(slide).not.toHaveBeenCalled();
      stage.end(distance, velocity);
      stage.reset(false);
      vi.advanceTimersByTime(32);
      expect(mount).not.toHaveBeenCalled();
      slide.mockClear();
      stage.start();
      stage.move(distance);
      stage.end(distance, velocity);
      expect(slide).toHaveBeenCalledOnce();
      expect(mount).not.toHaveBeenCalled();
      vi.advanceTimersByTime(16);
      expect(mount).toHaveBeenCalledOnce();
      const generation = stage.pullChatKey.value;
      stage.pullChatRef.value = { $callMethod: call };
      flush();
      expect(slide).toHaveBeenCalledOnce();
      stage.settled(generation - 1);
      expect(previewRows.value).toEqual(["42"]);
      expect(commit).not.toHaveBeenCalled();
      stage.settled(generation);
      stage.settled(generation);
      expect(commit).toHaveBeenCalledOnce();
      expect(previewUrl.value).toBe("");
      expect(previewRows.value).toEqual([]);

      // 退出到下次起手 125ms。长按跨越释放截止时间，取消时不开前台生命周期。
      stage.reset(false);
      vi.advanceTimersByTime(125);
      const shows = () => call.mock.calls.filter(([method]) => method === "onPageShow").length;
      const initialShows = shows();
      stage.start();
      stage.move(distance);
      vi.advanceTimersByTime(1500);
      expect(stage.pullChatPrepared.value).toBe(true);
      stage.cancel();
      vi.advanceTimersByTime(325);
      expect(shows()).toBe(initialShows);
      stage.start();
      stage.move(distance);
      stage.end(distance, velocity);
      expect(stage.pullChatKey.value).toBe(generation);
      expect(mount).toHaveBeenCalledOnce();
      expect(commit).toHaveBeenCalledTimes(2);

      // 空闲后释放。后续重新挂载时旧回调不能提交新会话。
      stage.reset(false);
      vi.advanceTimersByTime(1200);
      expect(stage.pullChatPrepared.value).toBe(false);
      slide.mockClear();
      commit.mockClear();
      stage.preparePullChat(agent);
      stage.start();
      stage.move(distance);
      stage.end(distance, velocity);
      expect(slide).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(16);
      expect(mount).toHaveBeenCalledTimes(2);
      stage.pullChatRef.value = { $callMethod: call };
      flush();
      stage.settled(generation);
      expect(commit).not.toHaveBeenCalled();
      stage.settled(stage.pullChatKey.value);
      expect(commit).toHaveBeenCalledOnce();
      expect(call.mock.calls.filter(([method]) => method === "initFromOptions")).toHaveLength(2);
      stage.reset(false);
      account = "other";
      stage.start();
      expect(stage.pullChatPrepared.value).toBe(false);
      expect(previewRows.value).toEqual([]);
      return;
    }
    stage.preparePullChat(url);
    stage.pullChatRef.value = { $callMethod: call };
    flush();
    const generation = stage.pullChatKey.value;
    expect(call.mock.calls.map(([method]) => method)).toEqual(["initFromOptions", "onPageReady"]);

    currentShell.value = null;
    stage.start();
    stage.move(70);
    expect(fallback.value).toContain("translateY(70px)");
    stage.cancel();
    vi.advanceTimersByTime(200);
    expect(stage.pullChatPrepared.value).toBe(true);
    expect(commit).not.toHaveBeenCalled();

    currentShell.value = shellNode;
    stage.start();
    stage.move(distance);
    expect(paint).toHaveBeenCalledWith("translateY(" + distance + "px)");
    expect(call.mock.calls.some(([method]) => method === "onPageShow")).toBe(false);
    expect(previewUrl.value).toBe("");
    stage.end(distance, velocity);
    expect(slide).toHaveBeenCalledOnce();
    expect(slide.mock.invocationCallOrder[0]).toBeLessThan(commit.mock.invocationCallOrder[0]);
    expect(commit).toHaveBeenCalledOnce();

    stage.reset(false);
    stage.preparePullChat(url);
    expect(stage.pullChatKey.value).toBe(generation);
    expect(mount).toHaveBeenCalledOnce();
    account = "other";
    stage.start();
    expect(stage.pullChatPrepared.value).toBe(false);
  },
);

it("keeps message scans out of repeated chat scroll position probes", () => {
  const probe = body(timeline, "checkJumpLatest");
  const apply = body(timeline, "applyChatBottomDistance");
  expect(probe).toContain("this.applyChatBottomDistance(");
  expect(apply).toContain("markNewMsgTipSeen()");
  expect(apply).toContain("refreshNewMsgTipCount()");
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
  expect(chatMessageRow).toContain('<chat-staged-spinner v-if="chatMediaRevision >= 0 && (automaticImagesAllowed || msg.local) && msg.imageLoading && chat.media.harmonyImgOn.value" :size="22" />');
  expect(chatMessageRow).toContain('<chat-staged-spinner v-if="chatMediaRevision >= 0 && (automaticImagesAllowed || msg.local) && att.imageLoading && chat.media.harmonyImgOn.value" :size="22" />');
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
    AndroidChatBodyTouchLock: { setLocked: vi.fn(), stopFling: () => false },
  }, "APP-ANDROID");
  const gestures = new Gestures({
    timeline: { shouldPullHistoryFromTop: () => true, handleLoadOlder: load },
    messageActions: { inlineSelectMessageId: { value: "" } },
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
  const setBodyTouchLocked = vi.fn();
  const stopBodyFling = vi.fn(() => false);
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    ref: (value: unknown) => ({ value }),
    resetChatSwipeClickGuard: vi.fn(),
    startChatVideoBackSwipe: vi.fn(),
    finishChatVideoBackSwipe: vi.fn(),
    markChatSwipeClickSwallowed: vi.fn(),
    AndroidChatBodyTouchLock: { setLocked: setBodyTouchLocked, stopFling: stopBodyFling },
    chatMoreDrawerShown: { value: false },
    uni: { hideKeyboard: vi.fn() },
  }, "APP-ANDROID");
  const gestures = new Gestures({
    timeline: { entryFollowLatest: false, shouldPullHistoryFromTop: () => false, handleLoadOlder: vi.fn() },
    messageActions: { inlineSelectMessageId: { value: "" } },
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
  return { gestures, calls, setBodyTouchLocked, stopBodyFling };
}

const finger = (x: number, y: number, id: number) => ({ identifier: id, screenX: x, screenY: y, clientX: x, clientY: y });

it("ignores two-finger taps on the chat body so the drawer cannot open from finger swap", () => {
  const { gestures, calls } = loadChatGestures();
  const right = finger(300, 400, 1);
  const left = finger(200, 400, 0);
  gestures.handleBodyTouchStart({ touches: [right] });
  gestures.handlePageTouchStart({ touches: [right, left] });
  gestures.handlePageTouchMove({ touches: [right, left] });
  gestures.handlePageTouchEnd({ touches: [right], changedTouches: [left] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [right] });
  expect(calls).toEqual([]);
});

it("cancels an in-progress drawer drag when a second finger lands", () => {
  const { gestures, calls } = loadChatGestures();
  const first = finger(300, 400, 1);
  gestures.handleBodyTouchStart({ touches: [first] });
  gestures.handlePageTouchMove({ touches: [finger(260, 402, 1)], preventDefault() {} });
  expect(calls.map((call) => call.name)).toEqual(["beginOpenDrag", "updateOpenDrag"]);
  gestures.handlePageTouchStart({ touches: [finger(260, 402, 1), finger(120, 402, 0)] });
  expect(calls.at(-1)).toEqual({ name: "endOpenDrag", args: [true] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(120, 402, 0)] });
  expect(calls.some((call) => call.name === "open")).toBe(false);
});

it("still follows a single-finger left swipe after a two-finger tap ends", () => {
  const { gestures, calls } = loadChatGestures();
  gestures.handleBodyTouchStart({ touches: [finger(300, 400, 1)] });
  gestures.handlePageTouchStart({ touches: [finger(300, 400, 1), finger(200, 400, 0)] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(200, 400, 0)] });
  gestures.handleBodyTouchStart({ touches: [finger(300, 400, 1)] });
  gestures.handlePageTouchMove({ touches: [finger(250, 402, 1)], preventDefault() {} });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(250, 402, 1)] });
  expect(calls.map((call) => call.name)).toEqual(["beginOpenDrag", "updateOpenDrag", "updateOpenDrag", "endOpenDrag"]);
});

it("only opens the drawer from a left swipe that starts in the chat body", () => {
  const root = loadChatGestures();
  root.gestures.handlePageTouchStart({ touches: [finger(300, 400, 1)] });
  root.gestures.handlePageTouchMove({ touches: [finger(250, 402, 1)], preventDefault() {} });
  root.gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(250, 402, 1)] });
  expect(root.calls).toEqual([]);

  const body = loadChatGestures();
  body.gestures.handleBodyTouchStart({ touches: [finger(300, 400, 1)] });
  body.gestures.handlePageTouchMove({ touches: [finger(250, 402, 1)], preventDefault() {} });
  body.gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(250, 402, 1)] });
  expect(body.calls.map((call) => call.name)).toEqual(["beginOpenDrag", "updateOpenDrag", "updateOpenDrag", "endOpenDrag"]);
});

it("Android 左滑拉出抽屉跟手期间阻止消息列表滚动，纵向滚动不受影响", () => {
  const { gestures, calls } = loadChatGestures();
  const preventDefault = vi.fn();
  gestures.handleBodyTouchStart({ touches: [finger(300, 400, 1)] });
  gestures.handlePageTouchMove({ touches: [finger(260, 402, 1)], preventDefault });
  expect(calls.map((call) => call.name)).toEqual(["beginOpenDrag", "updateOpenDrag"]);
  expect(preventDefault).toHaveBeenCalledTimes(1);

  const vertical = loadChatGestures();
  const verticalPrevent = vi.fn();
  vertical.gestures.handleBodyTouchStart({ touches: [finger(300, 400, 1)] });
  vertical.gestures.handlePageTouchMove({ touches: [finger(298, 340, 1)], preventDefault: verticalPrevent });
  expect(verticalPrevent).not.toHaveBeenCalled();
  expect(vertical.calls).toEqual([]);
});

it("Android 消息主体起手锁住列表原生触摸拦截并中止惯性滚动，纵向意图或抬手放开", () => {
  const horizontal = loadChatGestures();
  horizontal.gestures.handleBodyTouchStart({ touches: [finger(300, 400, 1)] });
  expect(horizontal.stopBodyFling).toHaveBeenCalledTimes(1);
  expect(horizontal.setBodyTouchLocked.mock.calls).toEqual([[true]]);
  horizontal.gestures.handlePageTouchMove({ touches: [finger(260, 402, 1)], preventDefault() {} });
  expect(horizontal.setBodyTouchLocked.mock.calls).toEqual([[true]]);
  horizontal.gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(260, 402, 1)] });
  expect(horizontal.setBodyTouchLocked).toHaveBeenLastCalledWith(false);

  const vertical = loadChatGestures();
  vertical.gestures.handleBodyTouchStart({ touches: [finger(300, 400, 1)] });
  vertical.gestures.handlePageTouchMove({ touches: [finger(298, 340, 1)], preventDefault() {} });
  expect(vertical.setBodyTouchLocked).toHaveBeenLastCalledWith(false);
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
  gestures.handlePageTouchMove({ touches: [finger(250, 402, 1)], preventDefault() {} });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(250, 402, 1)] });
  gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(45, 402, 0)] });
  expect(calls.some((call) => call.name === "open" || call.name === "close")).toBe(false);
});

it.each(platforms)("%s 浮窗取消后隐藏，蒙层纵滑保留浮窗，点击或右滑后彻底隐藏", platform => {
  vi.useFakeTimers();
  const source = forPlatform(readFileSync("components/chat-more-drawer/chat-more-drawer.uvue", "utf8"), platform);
  const drawer = execute(source.slice(source.indexOf("  const rendered = ref"), source.indexOf("  function handleAction(")) + `
    return { beginOpenDrag, updateOpenDrag, endOpenDrag, dismiss, open, handleSwipeStart, handleSwipeMove, handleSwipeEnd, layerActive, maskOpacity, panelOffsetPx };
  `, {
    ref: (value: unknown) => ({ value }), computed: (get: () => unknown) => ({ get value() { return get(); } }),
    setChatMoreDrawerShown: vi.fn(), resetChatSwipeClickGuard: vi.fn(),
    uni: { getWindowInfo: () => ({ windowWidth: 390 }) },
  });
  drawer.beginOpenDrag();
  drawer.updateOpenDrag(30);
  drawer.updateOpenDrag(0);
  expect(Number(drawer.maskOpacity.value)).toBe(0);
  expect(drawer.layerActive.value).toBe(true);
  drawer.endOpenDrag(true);
  expect(drawer.layerActive.value).toBe(false);
  expect(drawer.panelOffsetPx.value).toBe(156);
  vi.runAllTimers();
  expect(drawer.layerActive.value).toBe(false);
  drawer.open();
  vi.runAllTimers();
  expect(drawer.maskOpacity.value).toBe("1");
  expect(drawer.layerActive.value).toBe(true);

  const start = finger(100, 200, 1);
  const vertical = finger(105, 285, 1);
  drawer.handleSwipeStart({ touches: [start] });
  drawer.handleSwipeMove({ touches: [vertical], preventDefault() {} });
  drawer.handleSwipeEnd({ changedTouches: [vertical] }, true, false);
  vi.runAllTimers();
  expect(drawer.layerActive.value).toBe(true);

  drawer.handleSwipeStart({ touches: [start] });
  drawer.handleSwipeEnd({ changedTouches: [start] }, true, false);
  vi.runAllTimers();
  expect(drawer.layerActive.value).toBe(false);

  drawer.open();
  vi.runAllTimers();
  drawer.handleSwipeStart({ touches: [start] });
  const right = finger(180, 220, 1);
  drawer.handleSwipeMove({ touches: [right], preventDefault() {} });
  drawer.handleSwipeEnd({ changedTouches: [right] }, true, false);
  vi.runAllTimers();
  expect(drawer.layerActive.value).toBe(false);
  expect(drawer.panelOffsetPx.value).toBe(156);
});

it("iOS 仅列表收到取消事件时结束抽屉跟手，下一次单指仍可翻页", () => {
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    chatMoreDrawerShown: { value: false },
    ref: (value: unknown) => ({ value }), resetChatSwipeClickGuard: vi.fn(), startChatVideoBackSwipe: vi.fn(),
    finishChatVideoBackSwipe: vi.fn(), markChatSwipeClickSwallowed: vi.fn(), uni: { hideKeyboard: vi.fn() }, AndroidChatBodyTouchLock: { setLocked: vi.fn(), stopFling: () => false },
  }, "APP-IOS");
  const load = vi.fn(), drawer = vi.fn();
  const g = new Gestures({
    timeline: { shouldPullHistoryFromTop: () => true, handleLoadOlder: load },
    messageActions: { inlineSelectMessageId: { value: "" } },
    keyboard: { dismissInputLift() {} },
  });
  g.moreDrawerRef.value = { $callMethod: drawer };
  const first = finger(200, 300, 1);
  g.handleBodyTouchStart({ touches: [first] });
  g.handlePageTouchMove({ touches: [finger(170, 300, 1)], preventDefault() {} });
  g.handlePageTouchCancel({ touches: [], changedTouches: [first] }, true);
  expect(drawer).toHaveBeenLastCalledWith("endOpenDrag", true);
  g.handlePageTouchEnd({ touches: [], changedTouches: [finger(110, 300, 1)] });
  expect(drawer).toHaveBeenLastCalledWith("endOpenDrag", true);
  g.resetPageGestures();
  g.handleBodyTouchEnd({ touches: [], changedTouches: [finger(200, 370, 1)] });
  expect(load).not.toHaveBeenCalled();
  g.handleBodyTouchStart({ touches: [finger(200, 300, 2)] });
  g.handleBodyTouchEnd({ touches: [], changedTouches: [finger(200, 370, 2)] });
  expect(load).toHaveBeenCalledExactlyOnceWith(true);
});
