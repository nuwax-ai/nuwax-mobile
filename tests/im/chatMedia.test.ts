import { expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { ChatThumbnailCache } from "../../utils/im/chatThumbnailCache.uts";
import { loadUtsClass } from "./runtimeHarness";

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("prepares protected chat images on %s", async (platform) => {
  const image = Object.assign(new ImMsgRow(), {
    msgId: "image", imageUrl: "/api/f/image.png", senderAvatar: "https://cdn.example/avatar.jpg",
  });
  const attachment = Object.assign(new ImMsgAtt(), { url: "/api/f/attachment.png" });
  const richText = Object.assign(new ImMsgRow(), { msgId: "rich-text", imageAtts: [attachment] });
  const ref = <T>(value: T) => ({ value });
  const chatScrolling = ref(true);
  const resolveDisplayImageUrl = vi.fn(async (url: string) => `/tmp${url}`);
  const fetchAuthProtectedFileAkUrl = vi.fn(async (url: string) => `${url}?ak=test`);
  const prepareChatImageThumbnail = vi.fn(async (url: string, _edge: number) => `${url}.thumbnail.png`);
  const ChatMedia = loadUtsClass(
    "pages/message/components/chat-view-runtime/chat-media.uts",
    "ChatMedia",
    {
      ref,
      ChatAudioPlayback: class {},
      chatVideoFullscreen: ref(false),
      createImWorkSampler: () => () => {},
      isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
      isRemoteSvgUrl: () => false,
      resolveDisplayImageUrl,
      fetchAuthProtectedFileAkUrl,
      prepareChatImageThumbnail,
      releaseChatImageThumbnail: vi.fn(),
      ChatThumbnailCache,
      chatForegroundPressure: ref(false),
    },
    platform,
  );
  const media = new ChatMedia({
    session: {
      isChatActive: () => true,
      isChatCurrent: () => true,
      scheduleChatUiTimeout: () => 0,
      cancelChatUiTimeout: () => {},
      isGroupLike: ref(true),
    },
    presentation: { isMine: () => false },
    timeline: {
      messages: ref([image, richText]),
      chatRowIndices: new Map([[image.msgId, 0], [richText.msgId, 1]]),
      chatRenderWindow: ref({ start: 0, end: 2 }),
      chatScrolling,
      historyDiagnostics: { listInstance: "test" },
      isChatRowDetailed: () => true,
    },
  });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
  vi.spyOn(media, "preloadChatVideos").mockImplementation(() => {});

  media.refreshChatWindowMedia();
  expect(image.mediaPrepared).toBe(false);
  expect(richText.mediaPrepared).toBe(false);
  chatScrolling.value = false;
  media.refreshChatWindowMedia();

  await vi.waitFor(() => {
    if (platform === "APP-HARMONY") {
      expect(image.imageUrl).toBe("/tmp/api/f/image.png");
      expect(attachment.url).toBe("/tmp/api/f/attachment.png");
      expect(image.imageThumbnailUrl).toBe("/tmp/api/f/image.png.thumbnail.png");
      expect(attachment.thumbnailUrl).toBe("/tmp/api/f/attachment.png.thumbnail.png");
      expect(prepareChatImageThumbnail).toHaveBeenCalledWith("/tmp/api/f/image.png", 448);
      expect(prepareChatImageThumbnail).toHaveBeenCalledWith("https://cdn.example/avatar.jpg", 192);
      expect(fetchAuthProtectedFileAkUrl).not.toHaveBeenCalled();
    } else {
      expect(image.imageUrl).toBe("/api/f/image.png?ak=test");
      expect(attachment.url).toBe("/api/f/attachment.png?ak=test");
      expect(prepareChatImageThumbnail).not.toHaveBeenCalled();
    }
  });
  expect(image.imageLoaded).toBe(false);
  expect(attachment.loaded).toBe(false);
});

it("evicts only cold thumbnails and releases decodes that finish after disposal", async () => {
  const cache = new ChatThumbnailCache();
  const release = vi.fn();
  const load = (key: string) => cache.resolve(key, 10, async () => key + ".png", release);
  await load("old");
  await load("pinned");
  await load("recent");
  let finish!: (path: string) => void;
  const loading = cache.resolve("pending", 10, () => new Promise(resolve => { finish = resolve; }), release);
  expect(cache.trim(new Set(["pinned.png"]), 3, 800, release)).toBe(1);
  expect(cache.estimatedBytes()).toBe(800);
  expect(release.mock.calls).toEqual([["old.png"]]);
  cache.clear(release);
  finish("pending.png");
  await expect(loading).resolves.toBe("");
  expect(release.mock.calls.map(([path]) => path)).toEqual(["old.png", "pinned.png", "recent.png", "pending.png"]);
  expect(cache.size()).toBe(0);
  expect(cache.estimatedBytes()).toBe(0);
});
