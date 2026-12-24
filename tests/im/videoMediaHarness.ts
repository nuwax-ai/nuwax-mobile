import { loadUtsClass } from "./runtimeHarness";

export function loadVideoCovers(scope: Record<string, unknown>, platform: string) {
  const runtime = "pages/message/components/chat-view-runtime/";
  return loadUtsClass(runtime + "chat-video-cover.uts", "({ loadVideoCover, resolveVideoCoverSource })", {
    videoCoverCacheVariant: () => platform === "APP-HARMONY" ? "video-cover-v2" : "video-cover-v1",
    rememberLocalVideoMetadata: () => {}, peekLocalVideoDuration: () => 0,
    peekLocalVideoAspect: () => 0, peekLocalVideoCover: () => "", ...scope,
  }, platform);
}

export function loadVideoMedia(scope: Record<string, unknown>, platform: string) {
  const covers = loadVideoCovers(scope, platform);
  // 微信式点按即全屏：给 chatVideoControl 的三个全屏函数一个最小可用状态机，
  // 单测无需跑 1.5s 看门狗；Android 原位布局守卫为纯桩。
  let fullscreen = false;
  return loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ChatVideoRangeServer: class { close() {} releaseCover() {} },
    beginChatVideoFullscreen: () => { fullscreen = true; },
    confirmChatVideoFullscreen: (value: boolean) => { fullscreen = value; },
    isChatVideoFullscreen: () => fullscreen,
    setChatVideoFullscreen: (value: boolean) => { fullscreen = value; },
    confirmAndroidChatVideoControls: () => {},
    prepareAndroidChatVideoInlineLayout: () => {},
    cancelAndroidChatVideoInlineLayout: () => {},
    keepAndroidChatVideoAwake: () => {}, releaseAndroidChatVideoAwake: () => {},
    attachChatVideoDismissGesture: () => true, detachChatVideoDismissGesture: () => {},
    // restoreVideoCover 内存 miss 时的持久索引探测（同步回填封面），默认无持久态。
    peekLocalVideoAspect: () => 0, peekLocalVideoCover: () => "", peekLocalVideoDuration: () => 0,
    ...scope, ...covers,
  }, platform);
}
