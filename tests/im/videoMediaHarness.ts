import { loadUtsClass } from "./runtimeHarness";

export function loadVideoCovers(scope: Record<string, unknown>, platform: string) {
  const runtime = "pages/message/components/chat-view-runtime/";
  return loadUtsClass(runtime + "chat-video-cover.uts", "({ loadVideoCover, resolveVideoCoverSource })", {
    videoCoverCacheVariant: () => platform === "APP-HARMONY" ? "video-cover-v2" : "video-cover-v1",
    rememberLocalVideoMetadata: () => {}, peekLocalVideoDuration: () => 0, ...scope,
  }, platform);
}

export function loadVideoMedia(scope: Record<string, unknown>, platform: string) {
  const covers = loadVideoCovers(scope, platform);
  return loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ChatVideoRangeServer: class { close() {} releaseCover() {} }, ...scope, ...covers,
  }, platform);
}
