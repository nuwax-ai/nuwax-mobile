import { setImmediate as flushPromises } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { loadVideoMedia } from "./videoMediaHarness";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";
import { videoAspectRatio, videoBoxStyle, videoPosterStyle, videoPreviewUrl } from "../../pages/message/components/chat-view-model/video-layout.uts";

const { ImMsgRow, ImMsgAtt } = loadUtsClass("pages/message/components/chat-view-model/message-types.uts", "({ ImMsgRow, ImMsgAtt })", {}, "APP-HARMONY");
const decode = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "decodeMessageRecord", {
  ImMsgRow, ImMsgAtt, videoAspectRatio, videoPreviewUrl, classifyKind: () => "video",
  applyChatRichText: () => {}, parseAgentStatusDetail: () => [], aggregateAgentStatus: () => ({ has: false }),
}, "APP-HARMONY");

it("uses dimensions from the selected video, file or first inline attachment", () => {
  const wide = { duration: "62", url: "/wide.mp4", width: "1920", height: 1080, mime: "video/mp4" };
  const tall = { duration: 9, url: "/tall.mp4", width: 1080, height: 1920, mime: "video/mp4" };
  for (const msgType of ["video", "file"]) {
    const row = decode({ msgType, body: wide }, [], () => "");
    expect(row.videoDuration).toBe(62);
    expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "200px", height: "112.5px" });
  }
  const row = decode({ msgType: "rich_text", body: { attachments: [tall, wide] } }, [], () => "");
  expect(row.videoUrl).toBe(tall.url);
  expect(row.videoDuration).toBe(9);
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "180px", height: "320px" });
  expect(videoBoxStyle(row.videoAspect, true).width).toBe("150px");
  expect(videoBoxStyle(videoAspectRatio(0, Infinity), true)).toEqual({ width: "150px", height: "112.5px" });
});

function cachedVideo(platform: string, cachedDuration = 12.5, indexed = false) {
  const row = decode({ msgType: "video", body: { url: "/old.mp4" } }, [], () => "");
  const cached = "unifile://usr/nuwax-media/old.jpg";
  const peek = vi.fn(() => 0);
  const remember = vi.fn();
  const extract = vi.fn((_src, done, metadataOnly) => done(metadataOnly ? "" : "/tmp/extracted.jpg", 12.5));
  const remove = vi.fn();
  const read = vi.fn();
  const resolve = vi.fn(async (_url, _type, _conv, _fetch) => cached);
  const ref = (value: unknown) => ({ value });
  const preserveVideoBottom = vi.fn();
  const Media = loadVideoMedia({
    preserveVideoBottom,
    peekLocalVideoCover: () => indexed ? cached : "",
    buildVideoCover: extract, deleteVideoCover: remove, ref, videoAspectRatio, peekLocalVideoAspect: peek, rememberLocalVideoMetadata: remember, peekLocalVideoDuration: () => cachedDuration, uni: { getImageInfo: read }, resolveLocalMediaFile: resolve,
    getImSessionStamp: () => "session", ChatAudioPlayback: class {}, ChatThumbnailCache: class { size() { return 0; } },
    IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
  }, platform);
  const scrolling = ref(false);
  const media = new Media({
    presentation: { isMine: () => false },
    session: { convId: ref("g"), isGroupLike: ref(true), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { canPinVideoBottom: () => !scrolling.value, messages: ref([row]), chatRowIndices: new Map(), chatRenderWindow: ref({ start: 0, end: 1 }), chatScrolling: scrolling,
      chatRenderProtected: ref(false), historyDiagnostics: { listInstance: "test" } },
  });
  media.scheduleChatMediaRefresh = vi.fn();
  return { media, row, cached, read, resolve, scrolling, peek, remember, extract, remove, preserveVideoBottom };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("replaces an unknown box with the cached cover ratio on %s", async (platform) => {
  const { media, row, cached, read, resolve, scrolling, remember, preserveVideoBottom } = cachedVideo(platform);
  row.msgId = "old";
  media.restoreCachedChatWindowRow(row);
  const initial = videoBoxStyle(row.videoAspect, false);
  media.refreshVideoCovers();
  await flushPromises();
  expect(read).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledWith(row.videoUrl, "video", "g", expect.any(Function), platform === "APP-HARMONY" ? "video-cover-v2" : "video-cover-v1");
  expect(read.mock.calls[0][0].src).toBe(cached);
  expect(row.videoCoverUrl).toBe("");
  read.mock.calls[0][0].success({ width: 180, height: 320 });
  await flushPromises();
  expect(row.videoCoverUrl).toBe(cached);
  expect(initial).toEqual({ width: "200px", height: "150px" });
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "180px", height: "320px" });
  expect(remember).toHaveBeenCalledWith(row.videoUrl, "g", cached, 9 / 16, 12.5);
  expect(row.videoDuration).toBe(12.5);
  expect(preserveVideoBottom).toHaveBeenCalledTimes(platform === "APP-IOS" ? 1 : 0);
  media.releaseChatWindowRow(row);
  const replacement = Object.assign(new ImMsgRow(), { msgId: row.msgId, videoUrl: row.videoUrl });
  scrolling.value = true;
  media.restoreCachedChatWindowRow(replacement);
  expect(replacement.videoCoverUrl).toBe(cached);
  expect(videoBoxStyle(replacement.videoAspect, false)).toEqual({ width: "180px", height: "320px" });
  const another = Object.assign(new ImMsgRow(), { msgId: "another", videoUrl: row.videoUrl });
  media.restoreCachedChatWindowRow(another);
  expect([another.videoCoverUrl, another.videoAspect]).toEqual([cached, 9 / 16]);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("updates a new video's unknown ratio after scrolling stops on %s", async (platform) => {
  const { media, row, read, scrolling, cached } = cachedVideo(platform);
  row.msgId = "new";
  media.restoreCachedChatWindowRow(row);
  media.refreshVideoCovers();
  await flushPromises();
  expect(read).toHaveBeenCalledTimes(1);
  scrolling.value = true;
  read.mock.calls[0][0].success({ width: 1920, height: 1080 });
  await flushPromises();
  expect(media.videoCovers.get(row.videoUrl)?.path).toBe(cached);
  expect(row.videoCoverUrl).toBe("");
  expect(row.videoAspect).toBe(0);
  scrolling.value = false;
  media.refreshVideoCovers();
  expect(row.videoCoverUrl).toBe(cached);
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "200px", height: "112.5px" });
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("replaces the temporary box on first portrait cover, matching recycling and re-entry on %s", async platform => {
  const { media, row, read, cached, remember, peek } = cachedVideo(platform);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, peekLocalVideoAspect: peek, createListDiagnosticPerformance: () => ({}),
  }, platform);
  const timeline = new Timeline({ ...media.view, media, presentation: { isMine: () => false, dividerTimeOf: () => "" } });
  timeline.messages.value = [row];
  timeline.chatRenderWindow.value = { start: 0, end: 1 };
  media.view.timeline = timeline;
  row.msgId = "reading";
  timeline.entryUserTouched = true;
  timeline.entryFollowLatest = false;
  timeline.chatRowIndices.set(row.msgId, 0);
  media.restoreCachedChatWindowRow(row);
  const initialHeight = timeline.estimateChatRowHeight(row, 0);
  expect(initialHeight).toBe(150 + 18 + 23);
  expect(row.videoCoverUrl).toBe("");
  media.refreshVideoCovers();
  await flushPromises();
  read.mock.calls[0][0].success({ width: 894, height: 1920 });
  await flushPromises();
  expect([row.videoCoverUrl, row.videoDuration]).toEqual([cached, 12.5]);
  expect(remember).toHaveBeenCalledWith(row.videoUrl, "g", cached, 894 / 1920, 12.5);
  const box = videoBoxStyle(row.videoAspect, false);
  const poster = videoPosterStyle(row.videoAspect, row.videoCoverAspect);
  expect(poster).toEqual({ width: "149px", height: "320px" });
  const height = timeline.estimateChatRowHeight(row, 0);
  expect(height).toBe(320 + 18 + 23);
  peek.mockReturnValue(894 / 1920);
  media.releaseChatWindowRow(row);
  timeline.chatScrolling.value = true;
  const remount = Object.assign(new ImMsgRow(), { msgId: row.msgId, msgType: row.msgType, videoUrl: row.videoUrl });
  expect(timeline.estimateChatRowHeight(remount, 0)).toBe(height);
  media.restoreCachedChatWindowRow(remount);
  expect(videoPosterStyle(remount.videoAspect, remount.videoCoverAspect)).toEqual(poster);
  expect(timeline.estimateChatRowHeight(remount, 0)).toBe(height);
  expect(videoBoxStyle(remount.videoAspect, false)).toEqual(box);
  expect(remount.videoCoverUrl).toBe(cached);
  const next = cachedVideo(platform, 12.5, true);
  next.peek.mockReturnValue(894 / 1920);
  next.row.msgId = row.msgId;
  next.media.restoreCachedChatWindowRow(next.row);
  expect(videoBoxStyle(next.row.videoAspect, false)).toEqual(box);
  expect(videoPosterStyle(next.row.videoAspect, next.row.videoCoverAspect)).toEqual(poster);
});

it("uses a legacy cover's decoded dimensions once and caches them without requesting another frame", () => {
  const { media, row, cached, extract, remember } = cachedVideo("APP-ANDROID", 3, true);
  row.msgId = "legacy";
  media.view.timeline.chatRowIndices.set(row.msgId, 0);
  media.restoreCachedChatWindowRow(row);
  const loaded = { detail: { width: 149, height: 320 } };
  media.handleVideoCoverLoaded(row, loaded, "/stale.jpg");
  media.handleVideoCoverLoaded(row, { detail: { width: 0, height: 0 } }, cached);
  expect(media.scheduleChatMediaRefresh).not.toHaveBeenCalled();
  media.handleVideoCoverLoaded(row, loaded, cached);
  media.handleVideoCoverLoaded(row, loaded, cached);
  expect(videoPosterStyle(row.videoAspect, row.videoCoverAspect)).toEqual({ width: "149px", height: "320px" });
  expect(remember).toHaveBeenCalledExactlyOnceWith(row.videoUrl, "g", cached, 149 / 320, expect.any(Number));
  expect(media.scheduleChatMediaRefresh).toHaveBeenCalledOnce();
  expect(extract).not.toHaveBeenCalled();
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("defers a decoded preview during scrolling, then keeps the first valid frame on %s", async platform => {
  const { media, row, scrolling, remember, read, cached } = cachedVideo(platform);
  row.msgId = "preview";
  row.videoPreviewUrl = videoPreviewUrl("/9j/AAABBBCC/9k=");
  const timeline = media.view.timeline;
  timeline.chatRowIndices.set(row.msgId, 0);
  timeline.entryUserTouched = true;
  timeline.entryFollowLatest = false;
  timeline.keepVideoReadingPosition = vi.fn();
  media.restoreCachedChatWindowRow(row);
  scrolling.value = true;
  media.handleVideoCoverLoaded(row, { detail: { width: 149, height: 320 } }, row.videoPreviewUrl);
  expect(row.videoAspect).toBe(0);
  expect(remember).not.toHaveBeenCalled();
  scrolling.value = false;
  media.refreshVideoCovers();
  expect(row.videoAspect).toBe(149 / 320);
  await flushPromises();
  read.mock.calls[0][0].success({ width: 141, height: 300 });
  await flushPromises();
  expect(row.videoCoverUrl).toBe(cached);
  expect(row.videoAspect).toBe(149 / 320);
  expect(row.videoCoverAspect).toBe(0.47);
  expect(remember).toHaveBeenCalledExactlyOnceWith(row.videoUrl, "g", cached, 0.47, 12.5);
});

it("does not replace a known history layout when the poster has different dimensions", () => {
  const { media, row } = cachedVideo("APP-HARMONY");
  row.msgId = "sized";
  row.videoAspect = 9 / 16;
  media.view.timeline.entryUserTouched = true;
  media.view.timeline.entryFollowLatest = false;
  media.restoreCachedChatWindowRow(row);
  media.videoCovers.set(row.videoUrl, { path: "/cached.jpg", aspect: 16 / 9, duration: 7, poster: "" });
  media.refreshVideoCovers();
  expect(row.videoAspect).toBe(9 / 16);
  expect(row.videoCoverAspect).toBe(16 / 9);
});

it("keeps landscape posters within the existing frame and leaves room for controls on narrow covers", () => {
  expect(videoPosterStyle(16 / 9, 16 / 9)).toEqual(videoBoxStyle(16 / 9, false));
  expect(videoPosterStyle(0, 16 / 9)).toEqual(videoBoxStyle(0, false));
  expect(videoPosterStyle(0, 0.1)).toEqual({ width: "64px", height: "150px" });
});

it("keeps the sender's established bubble size when the cached cover has a different ratio", async () => {
  const { media, row, read, cached } = cachedVideo("APP-ANDROID");
  row.videoLocalSource = "/cache/upload.mp4";
  row.videoAspect = 9 / 16;
  read.mockImplementation(({ success }) => success({ width: 320, height: 180 }));
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(cached);
  expect(row.videoAspect).toBe(9 / 16);
});

it("keeps the message aspect when probing the JPEG fails", async () => {
  const { media, row, read, cached } = cachedVideo("APP-HARMONY");
  row.videoAspect = 16 / 9;
  read.mockImplementation(({ fail }) => fail());
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(cached);
  expect(row.videoAspect).toBe(16 / 9);
});

it("uses the known ratio while loading and switches to the actual cover ratio", async () => {
  const { media, row, read, peek, cached } = cachedVideo("APP-HARMONY");
  peek.mockImplementation((_url, _conv, path) => path ? 0 : 9 / 16);
  media.restoreCachedChatWindowRow(row);
  const initial = videoBoxStyle(row.videoAspect, false);
  expect(initial).toEqual({ width: "180px", height: "320px" });
  read.mockImplementation(({ success }) => success({ width: 320, height: 180 }));
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(cached);
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "200px", height: "112.5px" });
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("reuses a persisted ratio for the same cached cover on %s", async (platform) => {
  const { media, row, read, peek, cached } = cachedVideo(platform);
  peek.mockReturnValue(16 / 9);
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(cached);
  expect(row.videoAspect).toBe(16 / 9);
  expect(read).not.toHaveBeenCalled();
});

it.each([true, false])("uses the sender's local media without a network cover request (valid poster: %s)", async (valid) => {
  const { row, media, read, resolve, extract, remove, cached } = cachedVideo("APP-ANDROID");
  const poster = "/tmp/selected.jpg";
  row.videoLocalSource = "/cache/upload.mp4";
  row.videoCoverUrl = poster;
  row.videoDuration = 8;
  read.mockImplementation(({ src, success, fail }) =>
    src === poster && !valid ? fail() : success({ width: 320, height: 180 }));
  resolve.mockImplementation(async (_url, _type, _conv, fetch) => {
    const path = await fetch();
    return path === (valid ? poster : "/tmp/extracted.jpg") ? cached : "";
  });
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(valid ? poster : cached);
  expect(extract).toHaveBeenCalledTimes(valid ? 0 : 1);
  if (!valid) expect(extract).toHaveBeenCalledWith(row.videoLocalSource, expect.any(Function), false);
  expect(remove).not.toHaveBeenCalledWith(poster);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("keeps the same sender poster through upload, indexed echo and re-entry on %s", async platform => {
  const { row, media, read, cached, resolve } = cachedVideo(platform, 12.5, true);
  const poster = "/tmp/selected.jpg";
  const remote = row.videoUrl;
  row.local = true;
  row.videoUrl = row.videoLocalSource = "/cache/upload.mp4";
  row.videoCoverUrl = poster;
  row.videoAspect = 9 / 16;
  read.mockImplementation(({ success }) => success({ width: 180, height: 320 }));
  resolve.mockImplementation(async (_url, _type, _conv, fetch) => {
    if (_url === remote) return cached;
    await fetch();
    return "/cache/first-copy.jpg";
  });
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(poster);
  row.local = false;
  row.videoUrl = remote;
  media.restoreCachedChatWindowRow(row);
  expect(row.videoCoverUrl).toBe(poster);
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(poster);
  expect(row.videoAspect).toBe(9 / 16);
  media.releaseChatWindowRow(row);
  media.restoreCachedChatWindowRow(row);
  expect(row.videoCoverUrl).toBe(cached);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("uses the first local portrait size before and after sender confirmation on %s", platform => {
  const { row, media, remember, cached } = cachedVideo(platform);
  const remote = row.videoUrl;
  const poster = "/cache/album_video_poster_v2_123_0.jpg";
  Object.assign(row, { msgId: "local-7", local: true, videoUrl: "/cache/portrait.mp4",
    videoLocalSource: "/cache/portrait.mp4", videoCoverUrl: poster });
  const timeline = media.view.timeline;
  timeline.chatRowIndices.set(row.msgId, 0);
  timeline.entryUserTouched = true;
  timeline.entryFollowLatest = false;
  timeline.keepVideoReadingPosition = vi.fn();
  media.restoreCachedChatWindowRow(row);
  media.handleVideoCoverLoaded(row, { detail: { width: 149, height: 320 } }, poster);
  const expected = { width: "149px", height: "320px" };
  expect(videoPosterStyle(row.videoAspect, row.videoCoverAspect)).toEqual(expected);
  expect(remember).not.toHaveBeenCalled();
  const confirmed = Object.assign(new ImMsgRow(), { msgId: "7", videoUrl: remote });
  chatTimelineImports.carrySentVideoPreview(row, confirmed);
  timeline.messages.value = [confirmed];
  timeline.chatRowIndices.set("7", 0);
  media.videoCovers.set(remote, { path: cached, poster, aspect: 149 / 320, duration: 7 });
  media.restoreCachedChatWindowRow(confirmed);
  expect(videoPosterStyle(confirmed.videoAspect, confirmed.videoCoverAspect)).toEqual(expected);
  expect(confirmed.videoCoverUrl).toBe(poster);
  media.releaseChatWindowRow(confirmed);
  media.restoreCachedChatWindowRow(confirmed);
  expect(confirmed.videoCoverUrl).toBe(cached);
  expect(videoPosterStyle(confirmed.videoAspect, confirmed.videoCoverAspect)).toEqual(expected);
});

it("keeps the sender's decoded size if confirmation replaces the row before scrolling stops", () => {
  const { row, media, scrolling } = cachedVideo("APP-HARMONY");
  const poster = "/cache/portrait.jpg";
  Object.assign(row, { msgId: "local-7", local: true, videoUrl: "/cache/portrait.mp4",
    videoLocalSource: "/cache/portrait.mp4", videoCoverUrl: poster });
  const timeline = media.view.timeline;
  timeline.chatRowIndices.set(row.msgId, 0);
  scrolling.value = true;
  media.handleVideoCoverLoaded(row, { detail: { width: 149, height: 320 } }, poster);
  expect(row.videoAspect).toBe(0);
  const confirmed = Object.assign(new ImMsgRow(), { msgId: "7", videoUrl: "/remote.mp4" });
  chatTimelineImports.carrySentVideoPreview(row, confirmed);
  timeline.messages.value = [confirmed];
  timeline.chatRowIndices.set("7", 0);
  media.videoCoverAttempts.add(confirmed.videoUrl);
  media.restoreCachedChatWindowRow(confirmed);
  scrolling.value = false;
  media.refreshVideoCovers();
  expect(videoPosterStyle(confirmed.videoAspect, confirmed.videoCoverAspect)).toEqual({ width: "149px", height: "320px" });
});

it("repairs a legacy Harmony picker poster and uses the local video's portrait ratio", async () => {
  const { row, media, read, resolve, extract, cached } = cachedVideo("APP-HARMONY");
  row.local = true;
  row.localPath = "/cache/portrait.mp4";
  row.videoUrl = row.localPath;
  row.videoLocalSource = ""; // Restored outgoing rows may only have localPath.
  row.videoCoverUrl = "/cache/album_video_poster_123_0.jpg";
  read.mockImplementation(({ success }) => success({ width: 157, height: 280 }));
  resolve.mockImplementation(async (_url, _type, _conv, fetch) => {
    const path = await fetch();
    return path === "/tmp/extracted.jpg" ? cached : "";
  });
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoCoverUrl).toBe(cached);
  expect(extract).toHaveBeenCalledWith(row.localPath, expect.any(Function), false);
  expect(videoBoxStyle(row.videoAspect, true)).toEqual({ width: "150px", height: `${150 * 280 / 157}px` });
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("warms an incoming video outside the window, then binds it without a player on %s", async (platform) => {
  const { media, row, cached, resolve, scrolling, peek, extract } = cachedVideo(platform);
  row.msgId = "incoming";
  const timeline = media.view.timeline;
  timeline.chatRenderWindow.value.end = 0;
  peek.mockReturnValue(1);
  scrolling.value = true;
  media.queueIncomingVideo(row);
  expect(resolve).not.toHaveBeenCalled();
  scrolling.value = false;
  await media.preloadChatVideos();
  await flushPromises();
  expect(media.videoCovers.get(row.videoUrl)?.duration).toBe(12.5);
  expect(row.videoCoverUrl).toBe("");
  timeline.chatRenderWindow.value.end = 1;
  media.restoreCachedChatWindowRow(row);
  expect([row.videoCoverUrl, row.videoDuration, row.videoPlayUrl]).toEqual([cached, 12.5, ""]);
  expect(resolve).toHaveBeenCalledOnce();
  expect(extract).not.toHaveBeenCalled();
});

it("fills only the missing duration for an existing local cover", async () => {
  const { media, row, cached, peek, remember, extract } = cachedVideo("APP-ANDROID", 0);
  peek.mockReturnValue(1);
  row.videoLocalSource = "/cache/upload.mp4";
  media.refreshVideoCovers();
  await flushPromises();
  expect(row.videoDuration).toBe(12.5);
  expect(extract).toHaveBeenCalledExactlyOnceWith(row.videoLocalSource, expect.any(Function), true);
  expect(remember).toHaveBeenCalledWith(row.videoUrl, "g", cached, 1, 12.5);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("stops refreshing when an indexed poster is already bound on %s", platform => {
  const { media, row, cached, peek, extract } = cachedVideo(platform, 12.5, true);
  media.refreshVideoCovers();
  expect(row.videoCoverUrl).toBe(cached);
  media.refreshVideoCovers();
  expect(media.scheduleChatMediaRefresh).toHaveBeenCalledOnce();
  peek.mockReturnValue(9 / 16);
  media.refreshVideoCovers();
  media.refreshVideoCovers();
  expect(row.videoAspect).toBe(9 / 16);
  expect(media.scheduleChatMediaRefresh).toHaveBeenCalledTimes(2);
  expect(extract).not.toHaveBeenCalled();
});

it("binds only bounded JPEG previews and preserves the sender box on later metadata", async () => {
  const jpeg = "/9j/AAABBBCC/9k=";
  const data = { url: "/new.mp4", mime: "video/mp4", width: 1080, height: 1920, videoPreview: jpeg };
  for (const record of [{ msgType: "video", body: data }, { msgType: "rich_text", body: { attachments: [data] } }]) {
    const row = decode(record, [], () => "");
    expect(row.videoPreviewUrl).toBe("data:image/jpeg;base64," + jpeg);
    const { media } = cachedVideo("APP-ANDROID");
    media.videoCovers.set(row.videoUrl, { path: "/cached.jpg", aspect: 0.57, duration: 3, poster: "" });
    media.restoreCachedChatWindowRow(row);
    expect(row.videoAspect).toBe(9 / 16);
    expect(row.videoCoverUrl).toBe("/cached.jpg");
  }
  for (const invalid of ["https://example.org/test.jpg", "file:///private/test.jpg", "/9j/" + "x".repeat(8192), "/9j/AAABBBCC!!!!"]) {
    expect(videoPreviewUrl(invalid)).toBe("");
  }
});

it("uses a resized JPEG only and keeps the measured size on compression failure or timeout", async () => {
  const unlink = vi.fn();
  const compressImage = vi.fn(({ success }) => success({ tempFilePath: "/small.jpg" }));
  const make = loadUtsClass("pages/message/components/chat-view-runtime/video-preview.uts", "prepareVideoPreview", {
    videoPreviewUrl,
    uni: {
      compressImage,
      getImageInfo: ({ success }: any) => success({ width: 1080, height: 1920 }),
      getFileSystemManager: () => ({ readFileSync: () => "/9j/AAABBBCC/9k=", unlink }),
    },
  }, "APP-ANDROID");
  expect(await make("/poster.jpg", 0, 0)).toMatchObject({ width: 1080, height: 1920, jpeg: "/9j/AAABBBCC/9k=" });
  expect(compressImage.mock.calls[0][0]).toMatchObject({ compressedWidth: 81, compressedHeight: 144 });
  expect(unlink).toHaveBeenCalledExactlyOnceWith({ filePath: "/small.jpg" });
  compressImage.mockImplementationOnce(({ fail }) => fail());
  expect(await make("/poster.jpg", 0, 0)).toMatchObject({ width: 1080, height: 1920, jpeg: "" });
  vi.useFakeTimers();
  try {
    compressImage.mockImplementationOnce(() => {});
    const task = make("/poster.jpg", 540, 960);
    await vi.advanceTimersByTimeAsync(750);
    expect(await task).toMatchObject({ width: 540, height: 960, jpeg: "" });
  } finally { vi.useRealTimers(); }
});

it("only prepares a single protected incoming cover and releases its native server", async () => {
  const close = vi.fn();
  const loadVideoCover = vi.fn(async () => null);
  let background = false;
  const warm = loadUtsClass("pages/message/components/chat-view-runtime/received-video.uts", "warmReceivedVideoCover", {
    isAppInBackground: () => background, getApiBaseUrl: () => "", getImSessionStamp: () => "active",
    localMediaResourceKey: (url: string) => url, peekLocalVideoCover: () => "",
    ChatVideoRangeServer: class { close = close; }, loadVideoCover,
  }, "APP-IOS");
  const body = { url: "/api/f/s3/media/item.mp4", kind: "video" };
  for (const url of ["file:///data/1", "https://example.org/a", "/api/f/s3/../b", "/api/f/s3/a?token=a"]) await warm("video", { url }, "g");
  await warm("video", { ...body, videoPreview: "jpeg" }, "g");
  background = true;
  await warm("video", body, "g");
  expect(loadVideoCover).not.toHaveBeenCalled();
  background = false;
  await Promise.all([warm("rich_text", { attachments: [body] }, "g"), warm("video", body, "g")]);
  expect(loadVideoCover).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});
