import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import { utsForPlatform } from "./runtimeHarness";

const contactPaneSource = readFileSync("pages/message/components/contact-list-pane.uvue", "utf8");
const convPaneSource = readFileSync("pages/message/components/conv-list-pane.uvue", "utf8");
const unionSource = readFileSync("pages/union-record/union-record-content.uvue", "utf8");
const messageSource = readFileSync("pages/message/message-content.uvue", "utf8");

function extractFunction(source: string, name: string): string {
  const start = source.indexOf(`  function ${name}(`);
  if (start < 0) throw new Error(`Missing function ${name}`);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

function extractHook(source: string, name: string): string {
  const marker = `  ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing hook ${name}`);
  return source.slice(start, source.indexOf("\n  });", start) + 6);
}

function extractBlock(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  if (start < 0) throw new Error(`Missing block start: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  if (end < 0) throw new Error(`Missing block end: ${endMarker}`);
  return source.slice(start, end);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("tab switch performance optimizations", () => {
  it("contact-list-pane skips forced window rebuild and bounding rect measurement when already measured", () => {
    const emit = vi.fn();
    const stopImListMomentum = vi.fn();
    const ticks: Array<() => void> = [];
    const getBoundingClientRect = vi.fn((top: number) => ({ top, height: 640 }));
    let showHandler = () => {};
    let hideHandler = () => {};
    let windowMatches = true;
    const initialWindow = { matches: () => windowMatches };
    const nextWindow = { matches: () => windowMatches };
    const code = transformSync(
      extractFunction(contactPaneSource, "emitVisibleContacts") +
        extractFunction(contactPaneSource, "updateContactWindow") +
        extractFunction(contactPaneSource, "measureContactWindow") +
        extractHook(contactPaneSource, "onTabPageShow") +
        extractHook(contactPaneSource, "onTabPageHide"),
      { loader: "ts" },
    ).code;

    const api = new Function(
      "emit",
      "stopImListMomentum",
      "nextTick",
      "uni",
      "onTabPageShow",
      "onTabPageHide",
      `
      let tabVisible = false;
      let contactRowsOffset = 180;
      let contactViewportHeight = 640;
      let contactScrollTop = 0;
      let lastNativeScrollTop = 42;
      const paneElement = { value: { id: "pane" } };
      const paneWindow = { value: { matches: () => false } };
      const visibleIn = { value: [] };
      const visibleOut = { value: [] };
      const visibleEntries = { value: [{ letter: "", contact: { userId: "u1" } }] };
      let current = null;
      const currentPaneWindow = () => current;
      ${code}
      return {
        setWindows(initial, next) { paneWindow.value = initial; current = next; },
        setOffset(v) { contactRowsOffset = v; },
        offset: () => contactRowsOffset,
      };
      `,
    )(
      emit,
      stopImListMomentum,
      (cb: () => void) => ticks.push(cb),
      {
        getElementById: (id: string) => {
          if (id === "partner-contact-scroll") return { getBoundingClientRect: () => getBoundingClientRect(0) };
          if (id === "contact-window-rows") return { getBoundingClientRect: () => getBoundingClientRect(180) };
          return null;
        },
      },
      (cb: () => void) => { showHandler = cb; },
      (cb: () => void) => { hideHandler = cb; },
    );

    api.setWindows(initialWindow, nextWindow);
    showHandler();
    expect(emit).not.toHaveBeenCalled();
    expect(ticks).toHaveLength(0);
    expect(getBoundingClientRect).not.toHaveBeenCalled();

    hideHandler();
    expect(stopImListMomentum).toHaveBeenCalledExactlyOnceWith({ id: "pane" }, 42);

    windowMatches = false;
    api.setOffset(-1);
    showHandler();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(ticks).toHaveLength(1);
    ticks.shift()!();
    expect(getBoundingClientRect).toHaveBeenCalledTimes(2);
    expect(api.offset()).toBe(180);
  });

  it("union-record resolveIconInto skips dirtying contactAvatarDirty when value is unchanged", async () => {
    const markIconBackfill = vi.fn();
    const resolvedIconCache = new Map<string, string>();
    const cachedImAvatar = vi.fn(() => "/local/avatar.png");
    const resolveDisplayImageUrl = vi.fn(async () => "/remote/avatar.png");
    const source = utsForPlatform(unionSource, "APP-ANDROID");
    const code = transformSync(
      extractFunction(source, "iconResolveFallbackIsFailure") +
        extractFunction(source, "resolveIconInto") +
        extractFunction(source, "resolveContactRowsIcons"),
      { loader: "ts" },
    ).code;

    const api = new Function(
      "resolvedIconCache",
      "cachedImAvatar",
      "resolveDisplayImageUrl",
      "markIconBackfill",
      `
      const failedIconUrls = new Set();
      const iconLoadRetryCounts = new Map();
      const messagePageDisposed = false;
      const messagePageSession = "s";
      const getImSessionStamp = () => "s";
      const CONTACT_AVATAR_DISPLAY_PX = 38;
      const IMAGE_AVATAR_WIDTH = 192;
      const imageWidthVariant = (url) => url;
      const isAuthProtectedFileUrl = () => false;
      const isRemoteSvgUrl = () => false;
      const releaseDisplayImageUrl = () => {};
      const scheduleIconResolveRetry = () => {};
      ${code}
      return { resolveIconInto, resolveContactRowsIcons };
      `,
    )(resolvedIconCache, cachedImAvatar, resolveDisplayImageUrl, markIconBackfill);

    const row = { avatarUrl: "/u/1", avatarDisplay: "/cached/1.png" };
    resolvedIconCache.set("/u/1", "/cached/1.png");
    api.resolveIconInto(row.avatarUrl, (resolved: string) => {
      if (row.avatarDisplay === resolved) return false;
      row.avatarDisplay = resolved;
      return true;
    }, true);
    expect(markIconBackfill).not.toHaveBeenCalled();

    const freshRow = { avatarUrl: "/u/1", avatarDisplay: "" };
    api.resolveContactRowsIcons([freshRow]);
    expect(freshRow.avatarDisplay).toBe("/cached/1.png");
    expect(markIconBackfill).toHaveBeenCalledExactlyOnceWith(true);

    markIconBackfill.mockClear();
    const localRow = { avatarUrl: "/u/2", avatarDisplay: "/local/avatar.png" };
    api.resolveIconInto(localRow.avatarUrl, (resolved: string) => {
      if (localRow.avatarDisplay === resolved) return false;
      localRow.avatarDisplay = resolved;
      return true;
    }, true);
    expect(markIconBackfill).not.toHaveBeenCalled();

    cachedImAvatar.mockReturnValue("");
    const asyncRow = { avatarUrl: "/u/3", avatarDisplay: "/remote/avatar.png" };
    api.resolveIconInto(asyncRow.avatarUrl, (resolved: string) => {
      if (asyncRow.avatarDisplay === resolved) return false;
      asyncRow.avatarDisplay = resolved;
      return true;
    }, true);
    await Promise.resolve();
    expect(markIconBackfill).not.toHaveBeenCalled();
  });

  it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY", "H5"])(
    "keeps avatar active across tab switches and pauses only on app background (%s)",
    (platform) => {
      let bg = false;
      const bgRev = { value: 0 };
      const fgRev = { value: 0 };
      const evalComputed = (source: string, marker: string, endMarker: string) => {
        const block = extractBlock(utsForPlatform(source, platform), marker, endMarker);
        const code = transformSync(block, { loader: "ts" }).code;
        return new Function(
          "computed",
          "appBackgroundRevision",
          "appForegroundRevision",
          "isAppInBackground",
          `${code}; return typeof contactAvatarActive !== "undefined" ? contactAvatarActive : avatarRowsActive;`,
        )((fn: () => boolean) => ({ get value() { return fn(); } }), bgRev, fgRev, () => bg);
      };

      const unionActive = evalComputed(unionSource, "  const contactAvatarActive =", "  let messagePageDisposed");
      const convActive = evalComputed(convPaneSource, "  const avatarRowsActive =", "  function avatarInWindow(");
      expect(unionActive.value).toBe(true);
      expect(convActive.value).toBe(true);
      expect(convPaneSource).toContain(':avatar-active="avatarRowsActive && avatarInWindow(');
      expect(unionSource).toContain(':avatar-active="contactAvatarActive"');

      bg = true;
      bgRev.value = 1;
      expect(unionActive.value).toBe(false);
      expect(convActive.value).toBe(platform === "H5");

      bg = false;
      fgRev.value = 1;
      expect(unionActive.value).toBe(true);
      expect(convActive.value).toBe(true);
    },
  );

  it("union-record defers non-first-frame onShow work, cancels on hide/unload, and drops draft rebuild", () => {
    vi.useFakeTimers();
    let showHandler = () => {};
    let hideHandler = () => {};
    let unloadHandler = () => {};
    const calls = {
      syncTabBar: vi.fn(),
      isTenantFeatureExplicitlyEnabled: vi.fn(() => true),
      resolveVisibleContactIcons: vi.fn(),
      loadSpaces: vi.fn(),
      loadPaBotTotal: vi.fn(),
      setCurrentPageNavigationBarTitle: vi.fn(),
      scheduleTabImUnreadBadge: vi.fn(),
      applyPendingConvReadMark: vi.fn(),
      scheduleIconTableRefresh: vi.fn(),
      scheduleShowRefresh: vi.fn(),
      reorderConvRows: vi.fn(),
    };
    const code = transformSync(
      extractBlock(unionSource, "  const SHOW_DEFERRED_TASK_MS =", "  function scheduleShowRefresh(") +
        extractHook(unionSource, "onUnload") +
        extractHook(unionSource, "onHide") +
        "  let hasShownOnce = true;\n" +
        extractHook(unionSource, "onShow"),
      { loader: "ts" },
    ).code;

    const state = new Function(
      "calls",
      "onShow",
      "onHide",
      "onUnload",
      `
      const isContactSurface = true;
      const messagePageVisible = { value: false };
      const paEnabled = { value: false };
      const workGateBlocked = { value: false };
      const workGatePending = { value: false };
      const conversations = { value: [] };
      let messagePageDisposed = false;
      let convRevision = 0;
      let convRefreshTimer = 0;
      let iconTableRefreshTimer = 0;
      let contactIconResolveTimer = 0;
      let showRefreshTimer = 0;
      let locateAnchorTimer = 0;
      let pageTouchActive = false;
      let pageTouchIdleTimer = 0;
      let pageTouchHardTimer = 0;
      let iconBackfillDirty = false;
      let contactAvatarDirty = false;
      let spacesEntryOpened = true;
      let botPageOpened = true;
      const conversationNavigation = { cancel() {} };
      const listDiagnostics = { dispose() {}, stopScroll() {} };
      const eventBus = { off() {} };
      const EVENT_TYPE = {};
      const IM_SESSION_CLEARED = "c";
      const IM_CONV_READ_LOCAL = "r";
      const closeRowMenu = () => {};
      const cancelRowLongPress = () => {};
      const clearMessageUiResources = () => {};
      const addDrawerVisible = { value: false };
      const isAppInBackground = () => false;
      const isWorkCommercialBlockedSync = () => false;
      const syncNativeTabBarState = calls.syncTabBar;
      const isTenantFeatureExplicitlyEnabled = calls.isTenantFeatureExplicitlyEnabled;
      const resolveVisibleContactIcons = calls.resolveVisibleContactIcons;
      const loadSpaces = calls.loadSpaces;
      const loadPaBotTotal = calls.loadPaBotTotal;
      const setCurrentPageNavigationBarTitle = calls.setCurrentPageNavigationBarTitle;
      const scheduleTabImUnreadBadge = calls.scheduleTabImUnreadBadge;
      const applyPendingConvReadMark = calls.applyPendingConvReadMark;
      const scheduleIconTableRefresh = calls.scheduleIconTableRefresh;
      const scheduleShowRefresh = calls.scheduleShowRefresh;
      const reorderConvRows = calls.reorderConvRows;
      const onImSessionCleared = () => {};
      const onLocalConvRead = () => {};
      const onImMessagesSynced = () => {};
      const onImMessageReceived = () => {};
      const onImMessageRevoked = () => {};
      const onImMessageReaction = () => {};
      const onImConvUnread = () => {};
      const onImConvUpdated = () => {};
      const onImContactUpdated = () => {};
      ${code}
      return {
        messagePageVisible,
        setDirty(v) { contactAvatarDirty = v; },
        setSpacesOpened(v) { spacesEntryOpened = v; },
        setBotOpened(v) { botPageOpened = v; },
      };
      `,
    )(
      calls,
      (cb: () => void) => { showHandler = cb; },
      (cb: () => void) => { hideHandler = cb; },
      (cb: () => void) => { unloadHandler = cb; },
    );

    // Rapid switch in and out cancels all deferred work.
    showHandler();
    expect(state.messagePageVisible.value).toBe(true);
    expect(calls.resolveVisibleContactIcons).not.toHaveBeenCalled();
    expect(calls.scheduleTabImUnreadBadge).not.toHaveBeenCalled();
    expect(calls.setCurrentPageNavigationBarTitle).not.toHaveBeenCalled();
    expect(calls.isTenantFeatureExplicitlyEnabled).not.toHaveBeenCalled();
    expect(calls.scheduleIconTableRefresh).not.toHaveBeenCalled();
    expect(calls.reorderConvRows).not.toHaveBeenCalled();
    hideHandler();
    vi.advanceTimersByTime(500);
    expect(calls.resolveVisibleContactIcons).not.toHaveBeenCalled();
    expect(calls.scheduleTabImUnreadBadge).not.toHaveBeenCalled();
    expect(calls.loadSpaces).not.toHaveBeenCalled();
    expect(calls.loadPaBotTotal).not.toHaveBeenCalled();

    // Settling runs deferred work once, and triggers icon refresh only when dirty.
    state.setDirty(true);
    showHandler();
    expect(calls.scheduleIconTableRefresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120);
    expect(calls.isTenantFeatureExplicitlyEnabled).toHaveBeenCalledTimes(1);
    expect(calls.resolveVisibleContactIcons).toHaveBeenCalledTimes(1);
    expect(calls.scheduleTabImUnreadBadge).toHaveBeenCalledTimes(1);
    expect(calls.setCurrentPageNavigationBarTitle).toHaveBeenCalledTimes(1);
    expect(calls.loadSpaces).toHaveBeenCalledTimes(1);
    expect(calls.loadPaBotTotal).toHaveBeenCalledTimes(2);
    expect(calls.applyPendingConvReadMark).toHaveBeenCalledTimes(1);

    // Unload also cancels pending deferred tasks.
    calls.resolveVisibleContactIcons.mockClear();
    showHandler();
    unloadHandler();
    vi.advanceTimersByTime(500);
    expect(calls.resolveVisibleContactIcons).not.toHaveBeenCalled();
  });

  it("message-content keeps chat-return updates sync while deferring tab-switch tasks and preserving debts", () => {
    vi.useFakeTimers();
    let showHandler = () => {};
    let hideHandler = () => {};
    let unloadHandler = () => {};
    let draftVersion = 1;
    let nameRevision = 1;
    const calls = {
      applyPendingConvReadMark: vi.fn(),
      reorderConvRows: vi.fn((rows) => rows),
      mergeDraftConversationRows: vi.fn((rows) => rows),
      cloneConvRows: vi.fn((rows) => rows.slice()),
      assignConvFallbacks: vi.fn(),
      setCurrentPageNavigationBarTitle: vi.fn(),
      scheduleTabImUnreadBadge: vi.fn(),
      refreshPullEntryAgent: vi.fn(),
      loadContactNames: vi.fn(),
      refreshConvImmediately: vi.fn(),
      retryCooledConversationAvatars: vi.fn(),
      scheduleCurrentConvRowsIcons: vi.fn(),
      scheduleDirtyConvIconRows: vi.fn(),
      scheduleIconTableRefresh: vi.fn(),
      scheduleShowRefresh: vi.fn(),
      checkPartnerAppUpdate: vi.fn(),
    };
    const code = transformSync(
      extractBlock(messageSource, "  const SHOW_DEFERRED_TASK_MS =", "  /** 草稿版本快照") +
        extractHook(messageSource, "onUnload") +
        extractHook(messageSource, "onHide") +
        "  let hasShownOnce = false;\n  let localMediaRevision = 1;\n" +
        extractHook(messageSource, "onShow"),
      { loader: "ts" },
    ).code;

    const state = new Function(
      "calls",
      "getDraftVersion",
      "getNameRevision",
      "onShow",
      "onHide",
      "onUnload",
      `
      const messagePageVisible = { value: true };
      const conversations = { value: [{ convId: "c1" }] };
      let messagePageDisposed = false;
      let convRevision = 1;
      let convRefreshOwed = true;
      let personalAgentContactRefreshOwed = true;
      let draftsVersionAtHide = 1;
      let convNameRevisionAtHide = 1;
      let convRefreshTimer = 0;
      let iconTableRefreshTimer = 0;
      let convIconRowRefreshTimer = 0;
      let showRefreshTimer = 0;
      let draftRowRefreshTimer = 0;
      let locateAnchorTimer = 0;
      let voiceDragToken = 0;
      let voiceDragClaimed = false;
      let voiceDragEndedAt = 0;
      let pageTouchStartAt = 0;
      let pageTouchSwallowed = false;
      let pageTouchResetTimer = 0;
      let pageTouchActive = false;
      let pageTouchIdleTimer = 0;
      let pageTouchHardTimer = 0;
      let conversationTapTrace = "t";
      let listDisplayKey = "2026-11-30-zh";
      const conversationNavigation = { cancel() {} };
      const listDiagnostics = { dispose() {}, stopScroll() {} };
      const eventBus = { off() {} };
      const uni = { $off() {} };
      const EVENT_TYPE = {};
      const IM_SESSION_CLEARED = "c";
      const IM_CONV_READ_LOCAL = "r";
      const CHAT_DRAFTS_CHANGED = "d";
      const PERSONAL_AGENT_UPDATED_EVENT = "p";
      const closeRowMenu = () => {};
      const cancelRowLongPress = () => {};
      const clearMessageUiResources = () => {};
      const cancelConvAvatarWindow = () => {};
      const cancelPullTargetTimer = () => {};
      const addDrawerVisible = { value: false };
      const isAppInBackground = () => false;
      const syncNativeTabBarState = () => {};
      const getLocalMediaCacheRevision = () => 1;
      const conversationDisplayKey = () => "2026-11-30-zh";
      const chatDraftsVersion = () => getDraftVersion();
      const contactNameCacheRevision = () => getNameRevision();
      const applyPendingConvReadMark = calls.applyPendingConvReadMark;
      const reorderConvRows = calls.reorderConvRows;
      const mergeDraftConversationRows = calls.mergeDraftConversationRows;
      const cloneConvRows = calls.cloneConvRows;
      const assignConvFallbacks = calls.assignConvFallbacks;
      const setCurrentPageNavigationBarTitle = calls.setCurrentPageNavigationBarTitle;
      const scheduleTabImUnreadBadge = calls.scheduleTabImUnreadBadge;
      const refreshPullEntryAgent = calls.refreshPullEntryAgent;
      const loadContactNames = calls.loadContactNames;
      const refreshConvImmediately = calls.refreshConvImmediately;
      const retryCooledConversationAvatars = calls.retryCooledConversationAvatars;
      const scheduleCurrentConvRowsIcons = calls.scheduleCurrentConvRowsIcons;
      const scheduleDirtyConvIconRows = calls.scheduleDirtyConvIconRows;
      const scheduleIconTableRefresh = calls.scheduleIconTableRefresh;
      const scheduleShowRefresh = calls.scheduleShowRefresh;
      const checkPartnerAppUpdate = calls.checkPartnerAppUpdate;
      const onImSessionCleared = () => {};
      const onLocalConvRead = () => {};
      const onChatDraftsChanged = () => {};
      const onImMessageSent = () => {};
      const onImMessagesSynced = () => {};
      const onImMessageReceived = () => {};
      const onImMessageRevoked = () => {};
      const onImMessageReaction = () => {};
      const onImConvUnread = () => {};
      const onImConvUpdated = () => {};
      const onImContactUpdated = () => {};
      const onPersonalAgentUpdated = () => {};
      ${code}
      return {
        debts: () => ({ convRefreshOwed, personalAgentContactRefreshOwed }),
      };
      `,
    )(
      calls,
      () => draftVersion,
      () => nameRevision,
      (cb: () => void) => { showHandler = cb; },
      (cb: () => void) => { hideHandler = cb; },
      (cb: () => void) => { unloadHandler = cb; },
    );

    // First show defers non-first-frame work and skips cooled-avatar retry.
    showHandler();
    expect(calls.applyPendingConvReadMark).toHaveBeenCalledTimes(1);
    expect(calls.refreshPullEntryAgent).not.toHaveBeenCalled();
    expect(calls.loadContactNames).not.toHaveBeenCalled();
    expect(calls.refreshConvImmediately).not.toHaveBeenCalled();
    expect(calls.scheduleCurrentConvRowsIcons).not.toHaveBeenCalled();
    expect(calls.scheduleTabImUnreadBadge).not.toHaveBeenCalled();
    expect(calls.checkPartnerAppUpdate).toHaveBeenCalledTimes(1);

    // Rapid hide cancels timer without dropping pending WS/contact debts.
    hideHandler();
    vi.advanceTimersByTime(500);
    expect(calls.refreshConvImmediately).not.toHaveBeenCalled();
    expect(calls.loadContactNames).not.toHaveBeenCalled();
    expect(state.debts()).toEqual({ convRefreshOwed: true, personalAgentContactRefreshOwed: true });

    // Returning from chat with a draft change applies read mark + draft reorder immediately.
    draftVersion = 2;
    showHandler();
    expect(calls.applyPendingConvReadMark).toHaveBeenCalledTimes(2);
    expect(calls.reorderConvRows).toHaveBeenCalledTimes(1);
    expect(calls.refreshPullEntryAgent).not.toHaveBeenCalled();

    // Settling runs deferred work and consumes debts.
    vi.advanceTimersByTime(120);
    expect(calls.setCurrentPageNavigationBarTitle).toHaveBeenCalledTimes(1);
    expect(calls.scheduleTabImUnreadBadge).toHaveBeenCalledTimes(1);
    expect(calls.refreshPullEntryAgent).toHaveBeenCalledTimes(1);
    expect(calls.loadContactNames).toHaveBeenCalledExactlyOnceWith(true);
    expect(calls.refreshConvImmediately).toHaveBeenCalledTimes(1);
    expect(calls.retryCooledConversationAvatars).toHaveBeenCalledTimes(1);
    expect(calls.scheduleCurrentConvRowsIcons).toHaveBeenCalledTimes(1);

    // Remark/name change without draft change clones rows immediately.
    hideHandler();
    nameRevision = 2;
    calls.cloneConvRows.mockClear();
    showHandler();
    expect(calls.cloneConvRows).toHaveBeenCalledTimes(1);
    unloadHandler();
    calls.refreshPullEntryAgent.mockClear();
    vi.advanceTimersByTime(500);
    expect(calls.refreshPullEntryAgent).not.toHaveBeenCalled();
  });
});
