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
  const read = vi.fn();
  const resolve = vi.fn(async () => cached);
  const ref = (value: unknown) => ({ value });
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ref, videoAspectRatio, uni: { getImageInfo: read }, resolveLocalMediaFile: resolve,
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
  return { media, row, cached, read, resolve, scrolling };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("restores the existing JPEG and its aspect on scroll without new I/O on %s", async (platform) => {
  const { media, row, cached, read, resolve, scrolling } = cachedVideo(platform);
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(resolve).toHaveBeenCalledWith(row.videoUrl, "video", "g", expect.any(Function), "video-cover-v1");
  expect(read.mock.calls[0][0].src).toBe(cached);
  expect(row.videoCoverUrl).toBe("");
  read.mock.calls[0][0].success({ width: 180, height: 320 });
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
  expect(row.videoAspect).toBe(9 / 16);
  media.releaseChatWindowRow(row);
  expect(row.videoAspect).toBe(9 / 16);
  const replacement = Object.assign(new ImMsgRow(), { videoUrl: row.videoUrl });
  scrolling.value = true;
  media.restoreCachedChatWindowRow(replacement);
  expect([replacement.videoCoverUrl, replacement.videoAspect]).toEqual([cached, 9 / 16]);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});

it("keeps the message aspect when probing the JPEG fails", async () => {
  const { media, row, read, cached } = cachedVideo("APP-HARMONY");
  row.videoAspect = 16 / 9;
  read.mockImplementation(({ fail }) => fail());
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(row.videoCoverUrl).toBe(cached));
  expect(row.videoAspect).toBe(16 / 9);
});
