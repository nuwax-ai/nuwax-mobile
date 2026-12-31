import { loadUtsClass } from "./runtimeHarness";

export function loadVideoCovers(scope: Record<string, unknown>, platform: string) {
  return loadUtsClass("pages/message/components/chat-view-runtime/chat-video-cover.uts", "({ loadVideoCover, resolveVideoCoverSource })", {
    videoCoverCacheVariant: (legacy = false) => !legacy ? "video-cover-v3-800" : platform === "APP-HARMONY" ? "video-cover-v2" : "video-cover-v1",
    rememberLocalVideoMetadata: () => {}, peekLocalVideoDuration: () => 0,
    peekLocalVideoAspect: () => 0, peekLocalVideoCover: () => "", ...scope,
  }, platform);
}

export function loadVideoMedia(scope: Record<string, unknown>, platform: string) {
  const covers = loadVideoCovers(scope, platform);
  // 仅测封面和资源时提供最小播放状态，交互测试注入真实的 chatVideoControl。
  let fullscreen = false;
  return loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ChatVideoRangeServer: class { close() {} releaseCover() {} },
    openChatVideoOverlay: () => { fullscreen = true; },
    confirmChatVideoFullscreen: (value: boolean) => { fullscreen = value; },
    isChatVideoFullscreen: () => fullscreen,
    keepAndroidChatVideoAwake: () => {}, releaseAndroidChatVideoAwake: () => {},
    // restoreVideoCover 内存 miss 时的持久索引探测（同步回填封面），默认无持久态。
    peekLocalVideoAspect: () => 0, peekLocalVideoCover: () => "", peekLocalVideoDuration: () => 0,
    ...scope, ...covers,
  }, platform);
}
