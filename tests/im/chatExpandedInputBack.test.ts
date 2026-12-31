import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const runtimeDir = "pages/message/components/chat-view-runtime";

function setup(platform: string) {
  const hideKeyboard = vi.fn();
  let imeHeight: number | null = 0;
  const scope = {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    uni: { hideKeyboard },
  };
  const Composer = loadUtsClass(`${runtimeDir}/chat-composer.uts`, "ChatComposer", {
    ...scope,
    ImQuickCreateRange: class {},
    readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 0,
    readDefaultIMAgentUserId: () => "",
  }, platform);
  const Keyboard = loadUtsClass(`${runtimeDir}/chat-keyboard.uts`, "ChatKeyboard", {
    ...scope,
    getSafeAreaBottom: () => 0,
    Build: { VERSION: { SDK_INT: 34 } },
    UTSAndroid: {
      getUniActivity: () => ({
        getWindow: () => ({ getDecorView: () => ({
          getRootWindowInsets: () => imeHeight == null ? null : { getInsets: () => ({ bottom: imeHeight }) },
        }) }),
      }),
      devicePX2px: (height: number) => height,
    },
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 16),
    cancelAnimationFrame: clearTimeout,
  }, platform);
  const view = {
    keyboard: null as InstanceType<typeof Keyboard>,
    composer: null as InstanceType<typeof Composer>,
    messageActions: { multiSelectMode: { value: false }, loadRecentEmojis: vi.fn() },
  };
  const keyboard = view.keyboard = new Keyboard(view);
  const composer = view.composer = new Composer(view);
  composer.expanded.value = true;
  composer.expandPanel.value = "font";
  composer.expandInputFocused.value = true;
  composer.inputText.value = "未发送的草稿";
  return { composer, keyboard, hideKeyboard, scope, setImeHeight: (height: number | null) => { imeHeight = height; } };
}

it.each(["APP-ANDROID", "APP-HARMONY"])("%s 系统返回先收起展开输入框并保留草稿", platform => {
  const { composer, hideKeyboard, scope } = setup(platform);
  const Session = loadUtsClass(`${runtimeDir}/chat-session.uts`, "ChatSession", {
    ...scope,
    getImSessionStamp: () => "account",
    exitChatVideoFullscreenOnBack: () => false,
  }, platform);
  const closePullEntryDialog = vi.fn(() => false);
  const session = new Session({ composer, gestures: { closePullEntryDialog } });

  expect(session.onPageBackPress({ from: "backbutton" })).toBe(true);
  expect(composer.expanded.value).toBe(false);
  expect(composer.expandPanel.value).toBe("");
  expect(composer.expandInputFocused.value).toBe(false);
  expect(composer.inputText.value).toBe("未发送的草稿");
  expect(hideKeyboard).toHaveBeenCalledOnce();
  expect(closePullEntryDialog).not.toHaveBeenCalled();
  expect(session.onPageBackPress({ from: "backbutton" })).toBe(false);
  expect(closePullEntryDialog).toHaveBeenCalledExactlyOnceWith("system-back");
});

it("iOS 全屏视频或下拉层消费返回时保留测量，真正退栈时才暂停", () => {
  const { composer, scope } = setup("APP-IOS");
  const Session = loadUtsClass(`${runtimeDir}/chat-session.uts`, "ChatSession", {
    ...scope,
    getImSessionStamp: () => "account",
    exitChatVideoFullscreenOnBack: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
  }, "APP-IOS");
  const closePullEntryDialog = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const pauseChatWindowForBack = vi.fn();
  const session = new Session({ composer, gestures: { closePullEntryDialog }, timeline: { pauseChatWindowForBack } });
  session.pageVisible = true;
  const back = () => session.onPageBackPress({ from: "navigateBack" });
  expect(back()).toBe(true);
  expect(back()).toBe(true);
  expect(pauseChatWindowForBack).not.toHaveBeenCalled();
  expect(back()).toBe(false);
  expect(pauseChatWindowForBack).toHaveBeenCalledOnce();
});

it.each(["APP-ANDROID", "APP-HARMONY"])("%s 系统返回先收起输入坞表情面板", platform => {
  const { composer, scope } = setup(platform);
  composer.expanded.value = false;
  composer.panelMode.value = "emoji";
  const Session = loadUtsClass("pages/message/components/chat-view-runtime/chat-session.uts", "ChatSession", {
    ...scope,
    getImSessionStamp: () => "account",
    exitChatVideoFullscreenOnBack: () => false,
  }, platform);
  const closePullEntryDialog = vi.fn(() => false);
  const session = new Session({ composer, gestures: { closePullEntryDialog } });

  expect(session.onPageBackPress({ from: "navigateBack" })).toBe(false);
  expect(composer.panelMode.value).toBe("emoji");
  closePullEntryDialog.mockClear();
  expect(session.onPageBackPress({ from: "backbutton" })).toBe(true);
  expect(composer.panelMode.value).toBe("");
  expect(composer.inputText.value).toBe("未发送的草稿");
  expect(closePullEntryDialog).not.toHaveBeenCalled();
  expect(session.onPageBackPress({ from: "backbutton" })).toBe(false);
  expect(closePullEntryDialog).toHaveBeenCalledExactlyOnceWith("system-back");
});

it("Android 返回手势被输入法消费时，在确认键盘归零后收起面板", () => {
  vi.useFakeTimers();
  try {
    const { composer, keyboard, setImeHeight } = setup("APP-ANDROID");
    setImeHeight(300);
    keyboard.startAndroidImePolling();
    vi.advanceTimersByTime(16);
    expect(keyboard.keyboardHeight.value).toBe(300);

    setImeHeight(null);
    vi.advanceTimersByTime(16);
    expect(composer.expanded.value).toBe(true);
    expect(keyboard.keyboardHeight.value).toBe(300);

    setImeHeight(0);
    vi.advanceTimersByTime(100);
    expect(keyboard.keyboardHeight.value).toBe(0);
    expect(composer.expanded.value).toBe(false);
    expect(composer.inputText.value).toBe("未发送的草稿");
  } finally {
    vi.useRealTimers();
  }
});

it("Android 切换展开面板内的表情时保留面板，即使键盘归零时表情已收起", () => {
  vi.useFakeTimers();
  try {
    const { composer, keyboard, setImeHeight } = setup("APP-ANDROID");
    setImeHeight(300);
    keyboard.startAndroidImePolling();
    vi.advanceTimersByTime(16);

    composer.toggleExpandEmoji();
    expect(composer.expandPanel.value).toBe("emoji");
    composer.toggleExpandEmoji();
    setImeHeight(0);
    vi.advanceTimersByTime(16);
    expect(keyboard.keyboardHeight.value).toBe(0);
    expect(composer.expanded.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("iOS 由会话组件处理展开期间的左缘右滑，收起后恢复页面侧滑", () => {
  vi.useFakeTimers();
  try {
    const { composer, keyboard, hideKeyboard, scope } = setup("APP-IOS");
    keyboard.applyKeyboardHeight(320, "event");
    keyboard.scheduleIosKbApply(80);
    vi.advanceTimersByTime(70);
    keyboard.scheduleIosKbApply(250);
    expect(keyboard.liftPx.value).toBe(320);
    const style = { disableSwipeBack: false };
    const page = {
      getPageStyle: () => style,
      setPageStyle: (next: Partial<typeof style>) => Object.assign(style, next),
    };
    const Gestures = loadUtsClass(`${runtimeDir}/chat-gestures.uts`, "ChatGestures", {
      ...scope,
      getCurrentPages: () => [page],
      startChatVideoBackSwipe: vi.fn(),
      finishChatVideoBackSwipe: vi.fn(),
      resetChatSwipeClickGuard: vi.fn(),
      markChatSwipeClickSwallowed: vi.fn(),
    }, "APP-IOS");
    const emitClose = vi.fn();
    const gestures = new Gestures({ timeline: {}, composer, emitClose, messageActions: { inlineSelectMessageId: { value: "" } } });
    const finger = (screenX: number, screenY: number) => ({ identifier: 1, screenX, screenY });
    const start = (x: number, y: number) => gestures.handlePageTouchStart({ touches: [finger(x, y)] });
    const end = (x: number, y: number) => gestures.handlePageTouchEnd({ touches: [], changedTouches: [finger(x, y)] });

    gestures.syncComposerSwipeBack(true);
    expect(style.disableSwipeBack).toBe(true);
    start(120, 200);
    end(220, 205);
    expect(composer.expanded.value).toBe(true);
    start(5, 200);
    gestures.handlePageTouchCancel({ touches: [], changedTouches: [finger(5, 200)] }, false);
    end(105, 205);
    expect(composer.expanded.value).toBe(true);
    start(5, 200);
    end(105, 205);
    expect(composer.expanded.value).toBe(false);
    expect(composer.inputText.value).toBe("未发送的草稿");
    expect(keyboard.liftPx.value).toBe(0);
    expect(hideKeyboard).toHaveBeenCalledOnce();
    expect(emitClose).not.toHaveBeenCalled();
    keyboard.scheduleIosKbApply(60);
    vi.advanceTimersByTime(600);
    expect(keyboard.liftPx.value).toBe(0);
    gestures.syncComposerSwipeBack(false);
    expect(style.disableSwipeBack).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("iOS 消息区左缘返回在手势完成时收起表情面板", () => {
  vi.useFakeTimers();
  try {
    const { composer, keyboard, scope } = setup("APP-IOS");
    composer.expanded.value = false;
    composer.panelMode.value = "emoji";
    const style = { disableSwipeBack: false };
    const page = {
      getPageStyle: () => style,
      setPageStyle: (next: Partial<typeof style>) => Object.assign(style, next),
    };
    const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
      ...scope,
      getCurrentPages: () => [page],
      startChatVideoBackSwipe: vi.fn(),
      finishChatVideoBackSwipe: vi.fn(),
      resetChatSwipeClickGuard: vi.fn(),
      markChatSwipeClickSwallowed: vi.fn(),
    }, "APP-IOS");
    const gestures = new Gestures({ timeline: { shouldPullHistoryFromTop: () => false }, composer, keyboard, messageActions: { inlineSelectMessageId: { value: "" } } });
    const finger = (screenX: number) => ({ identifier: 1, screenX, screenY: 200 });
    gestures.syncComposerSwipeBack(true);

    gestures.handleBodyTouchStart({ touches: [finger(5)] });
    expect(composer.panelMode.value).toBe("emoji");
    expect(style.disableSwipeBack).toBe(true);
    gestures.handleBodyTouchEnd({ touches: [], changedTouches: [finger(105)] });
    expect(composer.panelMode.value).toBe("");
    expect(composer.inputText.value).toBe("未发送的草稿");
  } finally {
    vi.useRealTimers();
  }
});
