import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { videoAspectRatio, videoBoxStyle } from "../../pages/message/components/chat-view-model/video-layout.uts";

const model = "pages/message/components/chat-view-model";
const { ImMsgRow, ImMsgAtt } = loadUtsClass(model + "/message-types.uts", "({ ImMsgRow, ImMsgAtt })", {}, "APP-HARMONY");
const decode = loadUtsClass(model + "/message-record.uts", "decodeMessageRecord", {
  ImMsgRow, ImMsgAtt, videoAspectRatio, classifyKind: () => "video",
  applyChatRichText: () => {}, parseAgentStatusDetail: () => [], aggregateAgentStatus: () => ({ has: false }),
}, "APP-HARMONY");

it("uses dimensions from the selected video, file or first inline attachment", () => {
  const wide = { url: "/wide.mp4", width: "1920", height: 1080, mime: "video/mp4" };
  const tall = { url: "/tall.mp4", width: 1080, height: 1920, mime: "video/mp4" };
  for (const msgType of ["video", "file"]) {
    const row = decode({ msgType, body: wide }, [], () => "");
    expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "200px", height: "112.5px" });
  }
  const row = decode({ msgType: "rich_text", body: { attachments: [tall, wide] } }, [], () => "");
  expect(row.videoUrl).toBe(tall.url);
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "180px", height: "320px" });
  expect(videoBoxStyle(row.videoAspect, true).width).toBe("150px");
  expect(videoBoxStyle(videoAspectRatio(0, Infinity), true)).toEqual({ width: "150px", height: "112.5px" });
});

function cachedVideo(platform: string) {
  const row = decode({ msgType: "video", body: { url: "/old.mp4" } }, [], () => "");
  const cached = "unifile://usr/nuwax-media/old.jpg";
  const peek = vi.fn(() => 0);
  const remember = vi.fn();
  const extract = vi.fn((_src, done) => done("/tmp/extracted.jpg"));
  const remove = vi.fn();
  const read = vi.fn();
  const resolve = vi.fn(async (_url, _type, _conv, _fetch) => cached);
  const ref = (value: unknown) => ({ value });
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    buildVideoCover: extract, deleteVideoCover: remove, ref, videoAspectRatio, peekLocalVideoAspect: peek, rememberLocalVideoAspect: remember, uni: { getImageInfo: read }, resolveLocalMediaFile: resolve,
    getImSessionStamp: () => "session", ChatAudioPlayback: class {}, ChatThumbnailCache: class { size() { return 0; } },
    IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
  }, platform);
  const scrolling = ref(false);
  const media = new Media({
    session: { convId: ref("g"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRenderWindow: ref({ start: 0, end: 1 }), chatScrolling: scrolling,
      chatRenderProtected: ref(false), historyDiagnostics: { listInstance: "test" } },
  });
  media.scheduleChatMediaRefresh = vi.fn();
  return { media, row, cached, read, resolve, scrolling, peek, remember, extract, remove };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("replaces an unknown box with the cached cover ratio on %s", async (platform) => {
  const { media, row, cached, read, resolve, scrolling, remember } = cachedVideo(platform);
  row.msgId = "old";
  media.restoreCachedChatWindowRow(row);
  const initial = videoBoxStyle(row.videoAspect, false);
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(resolve).toHaveBeenCalledWith(row.videoUrl, "video", "g", expect.any(Function), platform === "APP-HARMONY" ? "video-cover-v2" : "video-cover-v1");
  expect(read.mock.calls[0][0].src).toBe(cached);
  expect(row.videoCoverUrl).toBe("");
  read.mock.calls[0][0].success({ width: 180, height: 320 });
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
  expect(initial).toEqual({ width: "200px", height: "150px" });
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "180px", height: "320px" });
  expect(remember).toHaveBeenCalledWith(row.videoUrl, "g", cached, 9 / 16);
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
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  scrolling.value = true;
  read.mock.calls[0][0].success({ width: 1920, height: 1080 });
  await vi.waitFor(() => expect(media.videoCovers.get(row.videoUrl)?.path).toBe(cached));
  expect(row.videoCoverUrl).toBe("");
  expect(row.videoAspect).toBe(0);
  scrolling.value = false;
  media.refreshVideoCovers();
  expect(row.videoCoverUrl).toBe(cached);
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "200px", height: "112.5px" });
});

it("keeps the message aspect when probing the JPEG fails", async () => {
  const { media, row, read, cached } = cachedVideo("APP-HARMONY");
  row.videoAspect = 16 / 9;
  read.mockImplementation(({ fail }) => fail());
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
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
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
  expect(videoBoxStyle(row.videoAspect, false)).toEqual({ width: "200px", height: "112.5px" });
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("reuses a persisted ratio for the same cached cover on %s", async (platform) => {
  const { media, row, read, peek, cached } = cachedVideo(platform);
  peek.mockReturnValue(16 / 9);
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
  expect(row.videoAspect).toBe(16 / 9);
  expect(read).not.toHaveBeenCalled();
});

it.each([true, false])("uses the sender's local media without a network cover request (valid poster: %s)", async (valid) => {
  const { row, media, read, resolve, extract, remove, cached } = cachedVideo("APP-ANDROID");
  const poster = "/tmp/selected.jpg";
  row.videoLocalSource = "/cache/upload.mp4";
  row.videoCoverUrl = poster;
  const fallback = vi.fn();
  media.resolveVideoCoverSource = fallback;
  read.mockImplementation(({ src, success, fail }) =>
    src === poster && !valid ? fail() : success({ width: 320, height: 180 }));
  resolve.mockImplementation(async (_url, _type, _conv, fetch) => {
    const path = await fetch();
    return path === (valid ? poster : "/tmp/extracted.jpg") ? cached : "";
  });
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
  expect(fallback).not.toHaveBeenCalled();
  expect(extract).toHaveBeenCalledTimes(valid ? 0 : 1);
  if (!valid) expect(extract).toHaveBeenCalledWith(row.videoLocalSource, expect.any(Function));
  expect(remove).not.toHaveBeenCalledWith(poster);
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
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
  expect(extract).toHaveBeenCalledWith(row.localPath, expect.any(Function));
  expect(videoBoxStyle(row.videoAspect, true)).toEqual({ width: "150px", height: `${150 * 280 / 157}px` });
});
