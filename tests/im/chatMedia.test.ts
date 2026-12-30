import { setImmediate as flushPromises } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { ChatThumbnailCache } from "../../utils/im/chatThumbnailCache.uts";
import { IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, imageWidthVariant } from "../../utils/im/imageWidthVariant.uts";
import { localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";
import { loadUtsClass } from "./runtimeHarness";

function mediaScope(scope: Record<string, unknown>) {
  return {
    getImSessionStamp: () => "session", getApiBaseUrl: () => "", localMediaResourceKey, CHAT_THUMBNAIL_VARIANT: "chat-thumb-v1-448",
    peekLocalChatAvatar: () => "", peekLocalChatImage: () => "", peekLocalChatPreview: () => "", lookupLocalMediaFile: async () => "", isRemoteSvgUrl: () => false,
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    resolveCachedDisplayImageUrl: async () => "",
    isBundledStaticPath: (url: string) => url.startsWith("/static/"),
    resolveBundledStaticUrl: (url: string) => url,
    invalidateLocalMediaFile: vi.fn(), releaseDisplayImageUrl: vi.fn(), ...scope,
  };
}

function loadChatMedia(scope: Record<string, unknown>, platform: string) {
  return loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", mediaScope(scope), platform);
}

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("keeps sent local previews when remote resolution returns no address on %s", async (platform) => {
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
  }, platform);
  const media = new Media({ session: { isChatCurrent: () => true }, timeline: { historyDiagnostics: { listInstance: "test" } } });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "resolveChatImage").mockResolvedValue("");
  const attachment = Object.assign(new ImMsgAtt(), { url: "/local/attachment.jpg" });
  const row = Object.assign(new ImMsgRow(), { imageUrl: "/local/main.jpg", imageAtts: [attachment] });
  media.resolveSentImageRemote(row, row.imageUrl, "/api/f/main.jpg", Promise.resolve(""));
  media.resolveSentAttRemote(row, 0, attachment.url, "/api/f/attachment.jpg");
  await Promise.resolve();
  expect(row.imageUrl).toBe("/local/main.jpg");
  expect(attachment.url).toBe("/local/attachment.jpg");
  expect(media.scheduleChatMediaRefresh).not.toHaveBeenCalled();
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("keeps painted sent images visible until a replacement has decoded on %s", async (platform) => {
  const ref = <T>(value: T) => ({ value });
  const harmony = platform === "APP-HARMONY";
  const localImage = "/local/main.jpg";
  const localAttachment = "/local/attachment.jpg";
  const remoteImage = "/api/f/main.jpg";
  const remoteAttachment = "/api/f/attachment.jpg";
  const cachedImage = "/cache/main.jpg";
  const cachedAttachment = "/cache/attachment.jpg";
  const attachment = Object.assign(new ImMsgAtt(), { url: localAttachment, loaded: true, thumbnailUrl: harmony ? "/thumb/attachment.jpg" : "" });
  const row = Object.assign(new ImMsgRow(), {
    local: true, msgId: "sent", imageUrl: localImage, imageLoaded: true,
    imageThumbnailUrl: harmony ? "/thumb/main.jpg" : "", imageAtts: [attachment],
  });
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
  }, platform);
  const media = new Media({
    session: { isChatCurrent: () => true, isChatActive: () => true },
    timeline: {
      messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      historyDiagnostics: { listInstance: "test" },
    },
  });
  const refresh = vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "resolveChatImage").mockResolvedValue(cachedAttachment);

  media.resolveSentImageRemote(row, localImage, remoteImage, Promise.resolve(cachedImage));
  media.resolveSentAttRemote(row, 0, localAttachment, remoteAttachment);
  await flushPromises();

  expect([row.imageUrl, attachment.url]).toEqual([cachedImage, cachedAttachment]);
  expect([row.imageLoaded, attachment.loaded]).toEqual([true, true]);
  if (harmony) {
    expect([row.imageThumbnailUrl, attachment.thumbnailUrl]).toEqual(["/thumb/main.jpg", "/thumb/attachment.jpg"]);
    expect(refresh).not.toHaveBeenCalled();
  } else {
    expect([row.retainedImageUrl, attachment.retainedImageUrl]).toEqual([localImage, localAttachment]);
    media.handleImageRenderLoaded(row, null, cachedImage);
    expect(row.retainedImageUrl).toBe("");
    media.handleAttImageRenderError(row, attachment, cachedAttachment);
    expect(attachment.url).toBe(localAttachment);
    expect(attachment.retainedImageUrl).toBe("");
    expect(attachment.imageFailed).toBe(false);
    expect(media.chatMediaOrigins.get(attachment.url)).toBe(remoteAttachment);
  }
});

it("keeps bundled static avatars local in Harmony chat instead of prefixing the API origin", () => {
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
    getApiBaseUrl: () => "https://api.test",
    isBundledStaticPath: (url: string) => url.startsWith("/static/"),
    resolveBundledStaticUrl: (url: string) => url,
    resolveAuthProtectedFileFetchUrl: (url: string) => "https://api.test" + url,
  }, "APP-HARMONY");
  const media = new Media({
    session: {
      convId: ref("c"), myAvatar: ref(""), peerAvatar: ref(""),
      isChatCurrent: () => true, isChatActive: () => true, isGroupLike: ref(true),
    },
    timeline: {
      historyDiagnostics: { listInstance: "test" }, chatRenderProtected: ref(false),
      chatScrolling: ref(false), messages: ref([]), chatRenderWindow: ref({ start: 0, end: 0 }),
    },
  });
  const row = Object.assign(new ImMsgRow(), { senderAvatar: "/static/images/bot-avatars/nuwa-default.jpg" });
  expect(media.avatarSrcOf(row)).toBe("/static/images/bot-avatars/nuwa-default.jpg");
  const resolveThumbnail = vi.spyOn(media, "resolveChatThumbnail");
  media.resolveChatAvatarUrl("/static/images/bot-avatars/nuwa-default.jpg");
  expect(resolveThumbnail).not.toHaveBeenCalled();
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("uses a sent image width variant while preserving its original on %s", async (platform) => {
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
  }, platform);
  const media = new Media({ session: { isChatCurrent: () => true }, timeline: { historyDiagnostics: { listInstance: "test" } } });
  const resolve = vi.spyOn(media, "resolveChatImage").mockResolvedValueOnce("/cache/width.png")
    .mockResolvedValueOnce("/api/f/s3/b/photo.jpg?w=448");
  const original = "/api/f/s3/b/photo.jpg";
  expect(await media.resolveSentImageVariant(original, 300)).toBe("/cache/width.png");
  expect(resolve).toHaveBeenCalledWith(original + "?w=448", 300, true);
  expect(media.chatMediaOrigins.get("/cache/width.png")).toBe(original);
  expect(await media.resolveSentImageVariant(original, 300)).toBe("");
});

it.each([true, false])("prepares a sent Harmony preview locally with remote fallback (local usable: %s)", async (localUsable) => {
  const ref = <T>(value: T) => ({ value });
  const original = "/api/f/s3/b/qr.png";
  const local = "/tmp/qr.png";
  const row = Object.assign(new ImMsgRow(), { msgId: "sent", local: true, imageUrl: local });
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {},
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {}, ChatThumbnailCache,
  }, "APP-HARMONY");
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRowIndices: new Map([["sent", 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      chatRowBindingOf: () => 1, chatScrolling: ref(false), historyDiagnostics: { listInstance: "test" } },
  });
  media.chatMediaOrigins.set(local, original);
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  const remote = vi.spyOn(media, "resolveChatImage").mockResolvedValue("/tmp/remote.jpg");
  const thumbnail = vi.spyOn(media, "resolveChatThumbnail").mockImplementation(async (_url: string, _edge: number, _retry: number, source: () => Promise<string>) => {
    const path = await source();
    return path === local && !localUsable ? "" : `${path}.thumb`;
  });
  await media.prepareChatRowImage(row, null, media.chatWindowMediaEpoch, 1, false);
  expect(row.imageThumbnailUrl).toBe(localUsable ? `${local}.thumb` : "/tmp/remote.jpg.thumb");
  expect(remote).toHaveBeenCalledTimes(localUsable ? 0 : 1);
  if (!localUsable) expect(remote).toHaveBeenCalledWith(`${original}?w=448`, 300, true);
  expect(thumbnail).toHaveBeenCalledTimes(localUsable ? 1 : 2);
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("finishes cached image paints without rebuilding the window or losing concurrent source changes on %s", platform => {
  vi.useFakeTimers();
  try {
    const ref = <T>(value: T) => ({ value });
    const attachment = Object.assign(new ImMsgAtt(), { url: "/cache/image.jpg", imageLoading: true });
    const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "/cache/main.jpg", imageAtts: [attachment], imageLoading: true });
    const updateChatWindow = vi.fn();
    const Media = loadChatMedia({
      ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
      createImWorkSampler: () => () => {}, ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
    }, platform);
    const media = new Media({
      session: { pageDisposed: false, isChatCurrent: () => true, isChatActive: () => true, chatUiTimerCount: () => 0 },
      timeline: {
        chatScrolling: ref(true), messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]),
        chatRenderWindow: ref({ start: 0, end: 1 }), historyDiagnostics: { listInstance: "test" },
        chatWorkStage: () => "visible", updateChatWindow,
      },
    });
    media.handleImageRenderLoaded(row);
    media.handleAttImageRenderLoaded(row, attachment);
    expect(row.imageLoaded).toBe(true);
    expect(attachment.loaded).toBe(true);
    expect(media.chatMediaRevision.value).toBe(0);
    vi.advanceTimersByTime(50);
    expect([row.imageLoading, attachment.imageLoading]).toEqual([false, false]);
    if (platform === "APP-ANDROID") expect(media.chatMediaRevision.value).toBe(1);
    expect(updateChatWindow).not.toHaveBeenCalled();

    row.imageLoaded = false;
    media.handleImageRenderLoaded(row);
    media.scheduleChatMediaRefresh();
    vi.advanceTimersByTime(50);
    expect(updateChatWindow).toHaveBeenCalledExactlyOnceWith(true);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("restores original media paths after cache clearing on %s", (platform) => {
  const ref = <T>(value: T) => ({ value });
  const attachment = Object.assign(new ImMsgAtt(), { url: "/cache/attachment", thumbnailUrl: "/thumb", loaded: true });
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "/cache/photo", imageThumbnailUrl: "/thumb2",
    imageAtts: [attachment], videoPlayUrl: "/data/nuwax-media/video", imageLoaded: true });
  const local = Object.assign(new ImMsgRow(), { msgId: "local", local: true, imageUrl: "/local/upload" });
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class {}, chatVideoFullscreen: ref(false), IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH,
    createImWorkSampler: () => () => {}, isChatVideoPlaying: () => false,
  }, platform);
  const media = new Media({ timeline: { messages: ref([row, local]), historyDiagnostics: { listInstance: "test" } } });
  media.chatMediaOrigins.set("/cache/photo", "/api/f/photo");
  media.chatMediaOrigins.set("/cache/attachment", "/api/f/attachment");
  media.chatMediaOrigins.set("/local/upload", "/api/f/remote");
  media.releaseChatImages = vi.fn();
  media.releaseChatVideos = vi.fn();
  media.refreshAfterLocalMediaClear();
  expect(row.imageUrl).toBe("/api/f/photo");
  expect(attachment.url).toBe("/api/f/attachment");
  expect(row.imageThumbnailUrl).toBe("");
  expect(row.videoPlayUrl).toBe("");
  expect(local.imageUrl).toBe("/local/upload");
  expect(media.releaseChatImages).toHaveBeenCalledOnce();
});

it.each(["APP-ANDROID", "APP-IOS"])("waits for the cached image before mounting and falls back to a signed URL on %s", async (platform) => {
  const ref = <T>(value: T) => ({ value });
  let finish!: (value: string) => void;
  const cached = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const sign = vi.fn(async (url: string) => `${url}?ak=fresh`);
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"), isRemoteSvgUrl: () => false,
    resolveCachedDisplayImageUrl: cached, fetchAuthProtectedFileAkUrl: sign,
  }, platform);
  const media = new Media({ session: { convId: ref("g"), isChatCurrent: () => true },
    timeline: { historyDiagnostics: { listInstance: "test" } } });
  const url = "/api/f/s3/b/p.jpg";
  const pending = media.resolveChatImage(url, 300);
  expect(media.chatImageCanMount(url)).toBe(false);
  expect(sign).not.toHaveBeenCalled();
  finish("");
  const resolved = await pending;
  expect(resolved).toBe(`${url}?ak=fresh`);
  expect(media.chatImageCanMount(resolved)).toBe(true);
  expect(sign).toHaveBeenCalledOnce();
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("binds cached picture variants without showing loading on %s", async (platform) => {
  const ref = <T>(value: T) => ({ value });
  const original = "/api/f/s3/b/photo.png";
  const other = "/api/f/s3/b/attachment.png";
  const attachment = Object.assign(new ImMsgAtt(), { url: other });
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: original, imageAtts: [attachment] });
  const display = vi.fn(async (url: string) => `/tmp${url}`);
  const sign = vi.fn(async (url: string) => `${url}&ak=fresh`);
  let finishLookup!: (path: string) => void;
  const lookup = vi.fn(async (url: string) => `/cache/${url}`)
    .mockImplementationOnce(() => new Promise((resolve) => { finishLookup = resolve; }));
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {},
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"), isRemoteSvgUrl: () => false,
    resolveDisplayImageUrl: display, fetchAuthProtectedFileAkUrl: sign,
    lookupLocalMediaFile: lookup,
    prepareChatImageThumbnail: async (url: string) => `${url}.thumb`, releaseChatImageThumbnail: vi.fn(), ChatThumbnailCache,
  }, platform);
  const media = new Media({
    session: { convId: ref("test-conv"), isChatActive: () => true, isChatCurrent: () => true, isGroupLike: ref(true),
      scheduleChatUiTimeout: () => 0, cancelChatUiTimeout: () => {} },
    presentation: { isMine: () => false },
    timeline: { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]),
      chatRenderWindow: ref({ start: 0, end: 1 }), chatScrolling: ref(false), chatRenderProtected: ref(false),
      chatRowBindingOf: () => 1, historyDiagnostics: { listInstance: "test" } },
  });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {
    expect(row.imageLoading).toBe(false);
    expect(attachment.imageLoading).toBe(false);
  });
  vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
  vi.spyOn(media, "preloadChatVideos").mockImplementation(() => {});
  media.resolveRowMedia(row);
  expect(row.imageLoading).toBe(false);
  finishLookup(`/cache/${original}?w=448`);
  if (platform === "APP-HARMONY") {
    await flushPromises();
    expect(attachment.thumbnailUrl).toBe(`/cache/${other}?w=448.thumb`);
    expect(row.imageThumbnailUrl).toBe(`/cache/${original}?w=448.thumb`);
    expect(row.imageUrl).toBe(original);
  } else {
    await flushPromises();
    expect(attachment.url).toBe(`/cache/${other}?w=448`);
    expect(row.imageUrl).toBe(`/cache/${original}?w=448`);
    expect(media.chatMediaOrigins.get(row.imageUrl)).toBe(original);
  }
  expect(row.imageLoading).toBe(false);
  expect(attachment.imageLoading).toBe(false);
  expect(row.imageLoaded).toBe(false);
  expect(display).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
});

it("restores visible avatars one at a time during pressure without preloading outside the window", async ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const ref = <T>(value: T) => ({ value });
  const rows = ["a", "b", "outside"].map(id => Object.assign(new ImMsgRow(), {
    msgId: id, bodyText: id, senderAvatar: `https://cdn.example/${id}.png`,
  }));
  const finish: Array<(path: string) => void> = [];
  const prepare = vi.fn(() => new Promise<string>(resolve => { finish.push(resolve); }));
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    isAuthProtectedFileUrl: () => false, isRemoteSvgUrl: () => false,
    prepareChatImageThumbnail: prepare, releaseChatImageThumbnail: vi.fn(), ChatThumbnailCache,
  }, "APP-HARMONY");
  const media = new Media({
    session: { convId: ref("test-conv"), isChatActive: () => true, isChatCurrent: () => true, isGroupLike: ref(true),
      scheduleChatUiTimeout: (fn: () => void, delay: number) => setTimeout(fn, delay),
      cancelChatUiTimeout: (timer: number) => clearTimeout(timer) },
    presentation: { isMine: () => false },
    timeline: { messages: ref(rows), chatRowIndices: new Map(rows.map((row, i) => [row.msgId, i])),
      chatRenderWindow: ref({ start: 0, end: 2 }), chatScrolling: ref(false), chatRenderProtected: ref(true),
      chatRowBindingOf: () => 1, historyDiagnostics: { listInstance: "test" } },
  });
  vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
  vi.spyOn(media, "preloadChatVideos").mockImplementation(() => {});
  media.refreshChatWindowMedia();
  await flushPromises();
  expect(prepare).toHaveBeenCalledTimes(1);
  finish[0]("/tmp/b-avatar.png");
  await flushPromises();
  expect(prepare).toHaveBeenCalledTimes(2);
  finish[1]("/tmp/a-avatar.png");
  await vi.advanceTimersByTimeAsync(60); // 鸿蒙在下一帧回填头像。
  expect(media.avatarSrcOf(rows[0])).toBe("/tmp/a-avatar.png");
  expect(media.avatarSrcOf(rows[1])).toBe("/tmp/b-avatar.png");
  expect(prepare).not.toHaveBeenCalledWith(rows[2].senderAvatar, 192);
});

it("loads only one visible message image at a time after a memory warning", async () => {
  const ref = <T>(value: T) => ({ value });
  const rows = ["a", "b"].map(id => Object.assign(new ImMsgRow(), { msgId: id, imageUrl: `/api/f/${id}.png` }));
  const finish: Array<(path: string) => void> = [];
  const prepare = vi.fn(() => new Promise<string>(resolve => { finish.push(resolve); }));
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"), isRemoteSvgUrl: () => false,
    resolveDisplayImageUrl: async (url: string) => `/tmp${url}`, prepareChatImageThumbnail: prepare,
    releaseChatImageThumbnail: vi.fn(), ChatThumbnailCache,
  }, "APP-HARMONY");
  const media = new Media({
    session: { convId: ref("test-conv"), isChatActive: () => true, isChatCurrent: () => true, isGroupLike: ref(true),
      scheduleChatUiTimeout: () => 0, cancelChatUiTimeout: () => {} },
    presentation: { isMine: () => false },
    timeline: { messages: ref(rows), chatRowIndices: new Map(rows.map((row, i) => [row.msgId, i])),
      chatRenderWindow: ref({ start: 0, end: 2 }), chatScrolling: ref(false), chatRenderProtected: ref(true),
      chatRowBindingOf: () => 1, historyDiagnostics: { listInstance: "test" } },
  });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
  vi.spyOn(media, "preloadChatVideos").mockImplementation(() => {});
  media.refreshChatWindowMedia();
  await flushPromises();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(media.activeChatImageWorkers()).toBe(1);
  finish[0]("/tmp/b-thumb.png");
  await flushPromises();
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(media.activeChatImageWorkers()).toBe(1);
  finish[1]("/tmp/a-thumb.png");
  await flushPromises();
  expect(media.activeChatImageWorkers()).toBe(0);
  expect(rows[0].imageThumbnailUrl).toBe("/tmp/a-thumb.png");
  expect(rows[1].imageThumbnailUrl).toBe("/tmp/b-thumb.png");
});

it("shows a cached Harmony thumbnail during scroll but defers the next decode until idle", async () => {
  const ref = <T>(value: T) => ({ value });
  const scrolling = ref(false);
  const attachments = ["first", "second"].map(name => Object.assign(new ImMsgAtt(), { url: `/api/f/${name}.png` }));
  const row = Object.assign(new ImMsgRow(), { msgId: "photos", imageAtts: attachments });
  let finish!: (path: string) => void;
  const prepare = vi.fn()
    .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce("/tmp/second-thumb.png");
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    resolveDisplayImageUrl: async (url: string) => `/tmp${url}`, prepareChatImageThumbnail: prepare,
    releaseChatImageThumbnail: vi.fn(), ChatThumbnailCache,
  }, "APP-HARMONY");
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]),
      chatRenderWindow: ref({ start: 0, end: 1 }), chatRowBindingOf: () => 1,
      chatRenderProtected: ref(false), chatScrolling: scrolling, historyDiagnostics: { listInstance: "test" } },
  });
  vi.spyOn(media, "avatarRawOfRow").mockReturnValue("");
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
  vi.spyOn(media, "preloadChatVideos").mockImplementation(() => {});
  media.refreshChatWindowMedia();
  await flushPromises();
  expect(prepare).toHaveBeenCalledTimes(1);
  scrolling.value = true;
  finish("/tmp/first-thumb.png");
  await flushPromises();
  expect(media.activeChatImageWorkers()).toBe(0);
  media.restoreCachedChatWindowRow(row);
  expect(attachments.map(att => att.thumbnailUrl)).toEqual(["/tmp/first-thumb.png", ""]);
  expect(prepare).toHaveBeenCalledTimes(1);

  scrolling.value = false;
  media.refreshChatWindowMedia();
  await flushPromises();
  expect(attachments.map(att => att.thumbnailUrl)).toEqual(["/tmp/first-thumb.png", "/tmp/second-thumb.png"]);
  expect(prepare).toHaveBeenCalledTimes(2);
  media.handleAttImageRenderError(row, attachments[0]);
  expect(attachments[0].imageFailed).toBe(true);
  expect(attachments[1].imageFailed).toBe(false);
});

it("skips Harmony decoding when a download finishes after its row leaves the window", async () => {
  const ref = <T>(value: T) => ({ value });
  const url = "/api/f/s3/b/photo.png";
  const rows = ["old", "visible"].map(msgId => Object.assign(new ImMsgRow(), { msgId, imageUrl: url }));
  const range = ref({ start: 0, end: 1 });
  const prepare = vi.fn(async () => "/tmp/thumbnail.png");
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, prepareChatImageThumbnail: prepare, releaseChatImageThumbnail: vi.fn(), ChatThumbnailCache,
  }, "APP-HARMONY");
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref(rows), chatRowIndices: new Map([["old", 0], ["visible", 1]]),
      chatRenderWindow: range, chatRowBindingOf: (row: ImMsgRow) => row === rows[range.value.start] ? range.value.start + 1 : 0,
      chatRenderProtected: ref(false), chatScrolling: ref(false), historyDiagnostics: { listInstance: "test" } },
  });
  vi.spyOn(media, "avatarRawOfRow").mockReturnValue("");
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
  vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
  let finish!: (path: string) => void;
  const resolve = vi.spyOn(media, "resolveChatImage")
    .mockImplementationOnce(() => new Promise<string>(done => { finish = done; }))
    .mockResolvedValueOnce("/cache/photo.png");
  media.resolveRowMedia(rows[0]);
  await flushPromises();
  expect(resolve).toHaveBeenCalledOnce();
  range.value = { start: 1, end: 2 };
  media.releaseChatWindowRow(rows[0]);
  finish("/cache/photo.png");
  await flushPromises();
  expect(media.activeChatImageWorkers()).toBe(0);
  expect(prepare).not.toHaveBeenCalled();
  expect(rows[0].imageFailed).toBe(false);

  media.resolveRowMedia(rows[1]);
  await flushPromises();
  expect(rows[1].imageThumbnailUrl).toBe("/tmp/thumbnail.png");
  expect(prepare).toHaveBeenCalledExactlyOnceWith("/cache/photo.png", IMAGE_CHAT_WIDTH);
});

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
  const ChatMedia = loadChatMedia(
    {
      ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH,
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
      applyChatForegroundPressure: vi.fn(),
    },
    platform,
  );
  const media = new ChatMedia({
    session: {
      convId: ref("test-conv"),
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
      chatRenderProtected: ref(false),
      historyDiagnostics: { listInstance: "test" },
      chatRowBindingOf: () => 1,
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

  await flushPromises();
  if (platform === "APP-HARMONY") {
    expect(image.imageUrl).toBe("/api/f/image.png");
    expect(attachment.url).toBe("/api/f/attachment.png");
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
  expect(image.imageLoaded).toBe(false);
  expect(attachment.loaded).toBe(false);
  if (platform === "APP-HARMONY") {
    const rehydrated = Object.assign(new ImMsgRow(), {
      msgId: image.msgId, imageUrl: image.imageUrl, senderAvatar: image.senderAvatar,
    });
    vi.spyOn(media, "avatarSrcOf").mockImplementation((row: ImMsgRow) => row.senderAvatar);
    media.handleAvatarLoad(image, "/obsolete-avatar.png");
    expect(media.avatarLoadedOf("/obsolete-avatar.png")).toBe(false);
    expect(media.avatarLoadedOf(image.senderAvatar)).toBe(false);
    media.handleAvatarLoad(image, image.senderAvatar);
    expect(media.avatarLoadedOf(image.senderAvatar)).toBe(true);
    media.releaseChatWindowRow(image);
    expect(image.imageThumbnailUrl).toBe("");
    expect(image.imageUrl).toBe("/api/f/image.png");
    media.harmonyAvaHeldIds.add(rehydrated.msgId);
    expect(media.avatarLoadedOf(rehydrated.senderAvatar)).toBe(true);
    expect(media.harmonyAvaHoldOf(rehydrated)).toBe(false);
    media.view.timeline.messages.value[0] = rehydrated;
    media.restoreCachedChatWindowRow(rehydrated);
    expect(rehydrated.imageThumbnailUrl).toBe("/tmp/api/f/image.png.thumbnail.png");
    media.resolveRowMedia(rehydrated);
    await flushPromises();
    expect(rehydrated.imageThumbnailUrl).toBe("/tmp/api/f/image.png.thumbnail.png");
    expect(resolveDisplayImageUrl.mock.calls.filter(([url]) => url === image.imageUrl)).toHaveLength(1);
    expect(prepareChatImageThumbnail.mock.calls.filter(([url]) => url === "/tmp/api/f/image.png")).toHaveLength(1);
  }
});

it.each(["pressure", "leave and re-enter"])("drops a late image result after %s", async (cause) => {
  const ref = <T>(value: T) => ({ value });
  const image = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "/api/f/photo.png" });
  let finish!: (value: string) => void;
  let finishCurrent!: (value: string) => void;
  const waiting = new Promise<string>(resolve => { finish = resolve; });
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {},
  }, "APP-ANDROID");
  const chatRenderProtected = ref(false);
  const range = ref({ start: 0, end: 1 });
  let binding = 1;
  const media = new Media({
    session: { convId: ref("test-conv"), isChatActive: () => true, isChatCurrent: () => true, isGroupLike: ref(true), peerAvatar: ref("") },
    presentation: { isMine: () => false },
    timeline: {
      messages: ref([image]), chatRowIndices: new Map([["photo", 0]]),
      chatRenderWindow: range, chatScrolling: ref(false), chatRenderProtected,
      historyDiagnostics: { listInstance: "test" }, chatRowBindingOf: () => binding,
    },
  });
  const resolve = vi.spyOn(media, "resolveChatImage").mockReturnValueOnce(waiting);
  vi.spyOn(media, "preloadChatVideos").mockImplementation(() => {});
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  media.resolveRowMedia(image);
  expect(media.activeChatImageWorkers()).toBe(1);
  await flushPromises();
  expect(resolve).toHaveBeenCalledOnce();
  expect(image.imageLoading).toBe(true);
  if (cause === "pressure") {
    chatRenderProtected.value = true;
    media.pauseChatWindowMedia();
    // Test the invalidated task itself; the production pump separately queues a new bounded load.
    vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
  } else {
    range.value = { start: 1, end: 1 };
    binding = 0;
    media.releaseChatWindowRow(image);
    expect(image.mediaPrepared).toBe(false);
    range.value = { start: 0, end: 1 };
    binding = 2;
    resolve.mockReturnValueOnce(new Promise<string>(resolve => { finishCurrent = resolve; }));
    media.resolveRowMedia(image);
    expect(media.activeChatImageWorkers()).toBe(2);
    await flushPromises();
    expect(resolve).toHaveBeenCalledTimes(2);
  }
  finish("/tmp/obsolete.png");

  if (cause === "leave and re-enter") {
    await flushPromises();
    expect(media.activeChatImageWorkers()).toBe(1);
    expect(image.imageUrl).toBe("/api/f/photo.png");
    expect(image.mediaPrepared).toBe(true);
    finishCurrent("/tmp/current.png");
    await flushPromises();
    expect(image.imageUrl).toBe("/tmp/current.png");
  } else {
    await flushPromises();
    expect(media.activeChatImageWorkers()).toBe(0);
    expect(image.imageUrl).toBe("/api/f/photo.png");
    expect(image.mediaPrepared).toBe(false);
    expect(image.imageLoading).toBe(false);
    expect(media.isChatMediaBelowLowWater()).toBe(true);
  }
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
  expect(cache.trim(new Set(["pinned.png"]), 3, 1200, release)).toBe(1);
  expect(cache.estimatedBytes()).toBe(1200);
  expect(release.mock.calls).toEqual([["old.png"]]);
  cache.clear(release);
  finish("pending.png");
  await expect(loading).resolves.toBe("");
  expect(release.mock.calls.map(([path]) => path)).toEqual(["old.png", "pinned.png", "recent.png", "pending.png"]);
  expect(cache.size()).toBe(0);
  expect(cache.estimatedBytes()).toBe(0);
});

it("returns a settled thumbnail path without a decode and keeps it warm", async () => {
  const cache = new ChatThumbnailCache();
  const release = vi.fn();
  const load = (key: string) => cache.resolve(key, 10, async () => key + ".png", release);
  await load("warm");
  await load("older");
  let finish!: (path: string) => void;
  const loading = cache.resolve("pending", 10, () => new Promise(resolve => { finish = resolve; }), release);
  expect(cache.cachedPath("pending")).toBe("");
  expect(cache.cachedPath("missing")).toBe("");
  expect(cache.cachedPath("warm")).toBe("warm.png");
  expect(cache.trim(new Set(), 2, 1000, release)).toBe(1);
  expect(release.mock.calls).toEqual([["older.png"]]);
  cache.clear(release);
  finish("pending.png");
  await expect(loading).resolves.toBe("");
  expect(release.mock.calls).toEqual([["older.png"], ["warm.png"], ["pending.png"]]);
  expect(cache.size()).toBe(0);
  expect(cache.estimatedBytes()).toBe(0);
});

it("reserves capacity before starting a decode and deduplicates requests at the limit", async () => {
  const cache = new ChatThumbnailCache();
  let complete!: (path: string) => void;
  const decode = vi.fn(() => new Promise<string>(resolve => { complete = resolve; }));
  const release = vi.fn();

  const held = cache.resolve("first", 10, decode, release, 2, 400);
  expect(cache.estimatedBytes()).toBe(400);
  expect(cache.resolve("first", 10, decode, release, 2, 400)).toBe(held);
  await expect(cache.resolve("second", 10, decode, release, 2, 400)).resolves.toBe("");
  expect(decode).toHaveBeenCalledTimes(1);
  complete("");
  await held;
  expect(cache.estimatedBytes()).toBe(0);
  await expect(cache.resolve("second", 10, async () => "/thumb.png", release, 2, 400)).resolves.toBe("/thumb.png");
});

it("shows a terminal picture failure and retries only the clicked attachment", async () => {
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "https://example.com/main.png", imageLoaded: true });
  const attachment = Object.assign(new ImMsgAtt(), { url: "https://example.com/attachment.png" });
  row.imageAtts.push(attachment);
  const ref = <T>(value: T) => ({ value });
  const pressure = ref(false);
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {},
    isAuthProtectedFileUrl: () => false,
  }, "APP-ANDROID");
  const media = new Media({
    session: { convId: ref("test-conv"), isChatCurrent: () => true, isChatActive: () => true, isGroupLike: ref(false), peerAvatar: ref("") },
    presentation: { isMine: () => false },
    timeline: {
      messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      chatRenderProtected: pressure, chatRowBindingOf: () => 1,
      chatScrolling: ref(false), historyDiagnostics: { listInstance: "test" },
    },
  });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "preloadChatVideos").mockImplementation(() => {});
  const decode = vi.spyOn(media, "resolveChatImage").mockImplementation(async (url: string) => url);
  media.handleAttImageRenderError(row, attachment);
  expect(attachment.imageFailed).toBe(true);
  expect(attachment.loaded).toBe(true);
  pressure.value = true;
  media.retryChatPicture(row, attachment);
  expect(attachment.imageFailed).toBe(false);
  expect(attachment.loaded).toBe(false);
  await flushPromises();
  expect(decode).toHaveBeenCalledExactlyOnceWith(attachment.url, 260, false);
  media.handleAttImageRenderLoaded(row, attachment);
  expect(attachment.loaded).toBe(true);
  expect(row.imageRetry).toBe(0);
  expect(row.imageLoaded).toBe(true);
});

it("retries a failed Harmony thumbnail and renders the recovered attachment", async () => {
  const attachment = Object.assign(new ImMsgAtt(), { url: "https://example.com/attachment.png" });
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageAtts: [attachment] });
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, isAuthProtectedFileUrl: () => false, ChatThumbnailCache,
  }, "APP-HARMONY");
  const media = new Media({
    session: { convId: ref("test-conv"), isChatCurrent: () => true, isChatActive: () => true, isGroupLike: ref(false), peerAvatar: ref("") },
    presentation: { isMine: () => false },
    timeline: {
      messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      chatRenderProtected: ref(false), chatRowBindingOf: () => 1, chatScrolling: ref(false),
      historyDiagnostics: { listInstance: "test" },
    },
  });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
  vi.spyOn(media, "resolveChatImage").mockResolvedValue("/tmp/source.png");
  vi.spyOn(media, "resolveChatThumbnail").mockResolvedValueOnce("").mockResolvedValueOnce("/tmp/recovered.png");
  await media.prepareChatRowImage(row, attachment, media.chatWindowMediaEpoch, 1, false);
  expect(attachment.imageFailed).toBe(true);
  media.retryChatPicture(row, attachment);
  await flushPromises();
  expect(attachment.thumbnailUrl).toBe("/tmp/recovered.png");
  expect(attachment.imageFailed).toBe(false);
  media.handleAttImageRenderLoaded(row, attachment);
  expect(attachment.loaded).toBe(true);
});

it.each(["APP-ANDROID", "APP-IOS"])("binds cached pictures before the first render even behind a miss on %s", (platform) => {
  const ref = <T>(value: T) => ({ value });
  const main = "/api/f/s3/main.jpg";
  const other = "/api/f/s3/other.jpg";
  const miss = Object.assign(new ImMsgAtt(), { url: "/api/f/s3/missing.jpg" });
  const hit = Object.assign(new ImMsgAtt(), { url: other });
  const row = Object.assign(new ImMsgRow(), { imageUrl: main, imageAtts: [miss, hit] });
  const paths = new Map([[main + "?w=448", "/cache/one"], [other + "?w=448", "/cache/two"]]);
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {},
    peekLocalChatImage: (url: string, conv: string) => conv === "chat" ? paths.get(url) ?? "" : "",
  }, platform);
  const media = new Media({ session: { convId: ref("chat"), isChatCurrent: () => true, isGroupLike: ref(true) },
    presentation: { isMine: () => false }, timeline: { historyDiagnostics: { listInstance: "test" } } });
  media.restoreCachedChatWindowRow(row);
  expect([row.imageUrl, hit.url, miss.url]).toEqual(["/cache/one", "/cache/two", "/api/f/s3/missing.jpg"]);
  expect(media.chatMediaOrigins.get(hit.url)).toBe(other);
  expect(media.chatMediaOrigins.get(row.imageUrl)).toBe(main);
  expect([row.imageLoading, hit.imageLoading, row.imageLoaded, hit.loaded]).toEqual([false, false, false, false]);
  expect(media.chatImageCanMount(row.imageUrl)).toBe(true);
  expect(media.chatImageCanMount(miss.url)).toBe(false);
});

it.each(["APP-ANDROID", "APP-IOS"])("invalidates one broken cached image before exposing retry on %s", (platform) => {
  const ref = <T>(value: T) => ({ value });
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "/cache/broken.jpg" });
  const invalidate = vi.fn();
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, invalidateLocalMediaFile: invalidate,
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
  }, platform);
  const media = new Media({ session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      historyDiagnostics: { listInstance: "test" } } });
  media.chatMediaOrigins.set(row.imageUrl, "/api/f/s3/photo.jpg?w=448");
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  const refresh = vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
  media.handleImageRenderError(row);
  expect(invalidate).toHaveBeenCalledExactlyOnceWith("/api/f/s3/photo.jpg?w=448");
  expect(row.imageUrl).toBe("/api/f/s3/photo.jpg?w=448");
  expect(row.imageFailed).toBe(false);
  expect(row.imageRetry).toBe(1);
  expect(refresh).toHaveBeenCalledOnce();
  row.imageUrl = "/cache/broken-again.jpg";
  media.chatMediaOrigins.set(row.imageUrl, "/api/f/s3/photo.jpg?w=448");
  media.handleImageRenderError(row);
  expect(row.imageFailed).toBe(true);
  expect(invalidate).toHaveBeenCalledOnce();
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("invalidates only the clicked screen image variant on %s", async (platform) => {
  const ref = <T>(value: T) => ({ value });
  const original = "/api/f/s3/b/photo.jpg";
  const screen = `${original}?w=448`;
  const stored = new Map([[screen, "/cache/broken.jpg"], [original, "/cache/original.jpg"],
    [`${original}?w=192`, "/cache/avatar.jpg"]]);
  const invalidate = vi.fn((url: string) => { stored.delete(url); });
  const display = vi.fn(async (url: string) => stored.get(url) ?? "/cache/recovered.jpg");
  const attachment = Object.assign(new ImMsgAtt(), { url: "/cache/broken.jpg", imageFailed: true, loaded: true });
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "/cache/other.jpg", imageLoaded: true, imageAtts: [attachment] });
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, ChatThumbnailCache, invalidateLocalMediaFile: invalidate,
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"), isRemoteSvgUrl: () => false,
    resolveDisplayImageUrl: display, prepareChatImageThumbnail: async (url: string) => `${url}.thumb`,
    releaseChatImageThumbnail: vi.fn(),
  }, platform);
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      chatRenderProtected: ref(false), chatScrolling: ref(false), chatRowBindingOf: () => 1, historyDiagnostics: { listInstance: "test" } },
  });
  media.chatMediaOrigins.set(attachment.url, `${original}?w=192`);
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
  vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
  media.retryChatPicture(row, attachment);
  expect(invalidate.mock.calls).toEqual(platform === "APP-HARMONY" ? [[screen], [screen, "chat-thumb-v1-448"]] : [[screen]]);
  await flushPromises();
  expect(display).toHaveBeenCalledWith(screen, 260, 260, "image", "conv");
  expect(platform === "APP-HARMONY" ? attachment.thumbnailUrl : attachment.url)
    .toBe(platform === "APP-HARMONY" ? "/cache/recovered.jpg.thumb" : "/cache/recovered.jpg");
  expect(stored.get(original)).toBe("/cache/original.jpg");
  expect(stored.get(`${original}?w=192`)).toBe("/cache/avatar.jpg");
  expect(row.imageUrl).toBe("/cache/other.jpg");
  expect(row.imageLoaded).toBe(true);
});

it("does not invalidate for a healthy picture, an out-of-window row, or an external address", async () => {
  const ref = <T>(value: T) => ({ value });
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "/api/f/s3/photo.jpg" });
  const invalidate = vi.fn();
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, invalidateLocalMediaFile: invalidate,
  }, "APP-ANDROID");
  const range = ref({ start: 0, end: 1 });
  const media = new Media({ session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: range,
      chatRenderProtected: ref(false), chatRowBindingOf: () => 1, chatScrolling: ref(false), historyDiagnostics: { listInstance: "test" } } });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "resolveRowMedia").mockImplementation(() => {});
  media.retryChatPicture(row);
  row.imageFailed = true;
  range.value = { start: 1, end: 1 };
  media.retryChatPicture(row);
  range.value = { start: 0, end: 1 };
  row.imageUrl = "https://cdn.example/photo.jpg";
  media.retryChatPicture(row);
  expect(invalidate).not.toHaveBeenCalled();
});

it("invalidates the main picture variant rather than its mounted local path", () => {
  const ref = <T>(value: T) => ({ value });
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: "/cache/mounted.jpg", imageFailed: true });
  const invalidate = vi.fn();
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, invalidateLocalMediaFile: invalidate, ChatThumbnailCache,
  }, "APP-HARMONY");
  const media = new Media({ session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      historyDiagnostics: { listInstance: "test" } } });
  media.chatMediaOrigins.set(row.imageUrl, "/api/f/s3/photo.jpg");
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "resolveRowMedia").mockImplementation(() => {});
  media.retryChatPicture(row);
  expect(invalidate.mock.calls).toEqual([["/api/f/s3/photo.jpg?w=448"], ["/api/f/s3/photo.jpg?w=448", "chat-thumb-v1-448"]]);
  expect(row.imageUrl).toBe("/api/f/s3/photo.jpg");
});

it("stops Harmony image retries when the account changes during a failed download", async () => {
  const ref = <T>(value: T) => ({ value });
  let stamp = "old-session";
  let finish!: (value: string) => void;
  const display = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const Media = loadChatMedia({
    ref, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, ChatThumbnailCache, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    getImSessionStamp: () => stamp, isAuthProtectedFileUrl: () => true, resolveDisplayImageUrl: display,
  }, "APP-HARMONY");
  const media = new Media({ session: { convId: ref("conv"), isChatCurrent: () => true },
    timeline: { historyDiagnostics: { listInstance: "test" } } });
  const url = "/api/f/s3/photo.jpg?w=448";
  const task = media.resolveChatImage(url, 300, false);
  stamp = "new-session";
  finish(url);
  await expect(task).resolves.toBe("");
  expect(display).toHaveBeenCalledTimes(1);
});

it.each(["account", "conversation", "release"])("does not reuse or publish an image task after %s changes", async (change) => {
  const ref = <T>(value: T) => ({ value });
  let stamp = "old-session";
  const pending: Array<(path: string) => void> = [];
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    getImSessionStamp: () => stamp, isAuthProtectedFileUrl: () => false,
  }, "APP-ANDROID");
  const convId = ref("old-conv");
  const media = new Media({ session: { convId, isChatCurrent: () => true, cancelChatUiTimeout: () => {} },
    timeline: { historyDiagnostics: { listInstance: "test" } } });
  const load = vi.spyOn(media, "resolveChatImageProtected").mockImplementation(() => new Promise<string>(resolve => pending.push(resolve)));
  const first = media.resolveChatImage("/api/f/s3/photo.jpg?w=448", 300, false);
  if (change === "account") stamp = "new-session";
  else if (change === "conversation") convId.value = "new-conv";
  else media.releaseChatImages();
  const second = media.resolveChatImage("/api/f/s3/photo.jpg?w=448", 300, false);
  expect(load).toHaveBeenCalledTimes(2);
  pending[0]("/cache/old.jpg");
  await expect(first).resolves.toBe("");
  const shared = media.resolveChatImage("/api/f/s3/photo.jpg?w=448", 300, false);
  expect(load).toHaveBeenCalledTimes(2);
  pending[1]("/cache/new.jpg");
  await expect(second).resolves.toBe("/cache/new.jpg");
  await expect(shared).resolves.toBe("/cache/new.jpg");
  expect(media.chatMediaOrigins.has("/cache/old.jpg")).toBe(false);
});

it("does not reuse an image task started before a user retry", async () => {
  const ref = <T>(value: T) => ({ value });
  const original = "/api/f/s3/photo.jpg";
  const screen = `${original}?w=448`;
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: original, imageFailed: true });
  const pending: Array<(path: string) => void> = [];
  const invalidate = vi.fn();
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, invalidateLocalMediaFile: invalidate, isAuthProtectedFileUrl: () => false,
  }, "APP-ANDROID");
  const media = new Media({ session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRenderWindow: ref({ start: 0, end: 1 }),
      chatRenderProtected: ref(false), chatRowBindingOf: () => 1, chatScrolling: ref(false), historyDiagnostics: { listInstance: "test" } } });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
  const load = vi.spyOn(media, "resolveChatImageProtected").mockImplementation(() => new Promise<string>(resolve => pending.push(resolve)));
  const first = media.resolveChatImage(screen, 300, false);
  media.retryChatPicture(row);
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(screen);
  await flushPromises();
  expect(load).toHaveBeenCalledTimes(2);
  pending[0]("/cache/broken.jpg");
  await expect(first).resolves.toBe("");
  pending[1]("/cache/recovered.jpg");
  await flushPromises();
  expect(row.imageUrl).toBe("/cache/recovered.jpg");
  expect(media.chatMediaOrigins.has("/cache/broken.jpg")).toBe(false);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("晚到的缩略图不能覆盖已预览的原图 %s", async platform => {
  const ref = <T>(value: T) => ({ value });
  const original = "/api/f/s3/b/photo.jpg";
  const row = Object.assign(new ImMsgRow(), { msgId: "photo", imageUrl: original });
  const timeline = { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]),
    chatRenderWindow: ref({ start: 0, end: 1 }), chatScrolling: ref(false), chatRowBindingOf: () => 1,
    historyDiagnostics: { listInstance: "test" } };
  let preview = "";
  let finish!: (path: string) => void;
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_CHAT_WIDTH, ChatThumbnailCache, ChatAudioPlayback: class {},
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    peekLocalChatPreview: () => preview,
    rememberLocalChatPreview: (_original: string, _request: string, path: string) => { preview = path; },
    lookupLocalMediaFile: () => new Promise<string>(resolve => { finish = resolve; }),
  }, platform);
  const media = new Media({ timeline, session: { convId: ref("chat"), isChatActive: () => true, isChatCurrent: () => true } });
  vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
  const load = media.prepareChatRowImage(row, null, media.chatWindowMediaEpoch, 1, false);
  media.onChatPreviewDisplayed(original, original, "/cache/original.jpg");
  finish("/cache/thumbnail.jpg");
  await load;
  expect(row.imageThumbnailUrl || row.imageUrl).toBe("/cache/original.jpg");
  expect(row.imageLoading || row.imageFailed).toBe(false);
});

it("restores a cached Harmony attachment after a miss and reuses it for a single image", () => {
  const ref = <T>(value: T) => ({ value });
  const original = "/api/f/s3/b/photo.jpg";
  const source = "unifile://usr/nuwax-media/photo.jpg";
  const peekLocalChatImage = vi.fn((url: string, conversation: string) =>
    url === original + "?w=448" && conversation === "conv" ? source : "");
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, ChatThumbnailCache, peekLocalChatImage,
  }, "APP-HARMONY");
  const view = { session: { convId: ref("conv"), isChatCurrent: () => true },
    timeline: { chatRenderProtected: ref(false), chatScrolling: ref(false), historyDiagnostics: { listInstance: "test" } } };
  const miss = Object.assign(new ImMsgAtt(), { url: "/api/f/s3/b/missing.jpg" });
  const hit = Object.assign(new ImMsgAtt(), { url: original });
  const row = Object.assign(new ImMsgRow(), { imageAtts: [miss, hit] });
  const media = new Media(view);
  vi.spyOn(media, "avatarRawOfRow").mockReturnValue("");
  media.restoreCachedChatWindowRow(row);
  expect([miss.thumbnailUrl, hit.thumbnailUrl]).toEqual(["", source]);
  expect(hit.url).toBe(original);
  peekLocalChatImage.mockClear();
  const refreshed = Object.assign(new ImMsgRow(), { imageUrl: original + "?ak=updated" });
  view.timeline.chatRenderProtected.value = true;
  media.restoreCachedChatWindowRow(refreshed);
  expect(refreshed.imageThumbnailUrl).toBe(source);
  expect(peekLocalChatImage).not.toHaveBeenCalled();
});

it("reclaims cold entries for local Harmony hits while keeping the incoming window pinned", () => {
  const ref = <T>(value: T) => ({ value });
  const release = vi.fn();
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, ChatThumbnailCache, peekLocalChatImage: (url: string) => "/cache" + url,
    recordDiagnosticMeasurements: vi.fn(), releaseChatImageThumbnail: release,
  }, "APP-HARMONY");
  const rows = ["pinned", "incoming", "old"].map(id =>
    Object.assign(new ImMsgRow(), {msgId: id, imageUrl: "/api/f/s3/images/" + id}));
  const timeline = { messages: ref(rows), chatScrolling: ref(true), chatRenderProtected: ref(false),
    chatRenderWindow: ref({ start: 2, end: 3 }), historyDiagnostics: {listInstance: "test"} };
  const media = new Media({session: {convId: ref("conv"), isChatCurrent: () => true}, timeline});
  vi.spyOn(media, "avatarRawOfRow").mockReturnValue("");
  media.CHAT_THUMBNAIL_MAX_ENTRIES = 2;
  media.restoreCachedChatWindowRow(rows[0]);
  media.restoreCachedChatWindowRow(rows[2]);
  media.restoreCachedChatWindowRow(rows[1], { start: 0, end: 2 });
  expect(release).toHaveBeenCalledExactlyOnceWith("/cache/api/f/s3/images/old?w=448");
  expect(rows[1].imageThumbnailUrl).toBe("/cache/api/f/s3/images/incoming?w=448");
  expect(media.chatThumbnailCacheSize()).toBe(2);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("limits moving-window file fetches to one and leaves recycled rows unchanged on %s", async platform => {
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, ChatThumbnailCache,
  }, platform);
  const rows = ["a", "b", "cached"].map(id => Object.assign(new ImMsgRow(), {msgId: id, imageUrl: "/api/f/s3/images/" + id}));
  rows[2].imageLoaded = true;
  const timeline = { messages: ref(rows), chatScrolling: ref(true), chatRenderProtected: ref(true),
    chatRenderWindow: ref({ start: 0, end: 3 }), historyDiagnostics: {listInstance: "test"} };
  const media = new Media({session: {convId: ref("conv"), isChatActive: () => true}, timeline});
  let finish!: (path: string) => void;
  const fetch = vi.spyOn(media, "resolveChatImage").mockImplementation(() => new Promise<string>(done => { finish = done; }));
  media.refreshChatWindowMedia();
  expect(fetch).not.toHaveBeenCalled();
  timeline.chatRenderProtected.value = false;
  media.refreshChatWindowMedia();
  media.refreshChatWindowMedia();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/f/s3/images/b?w=448", 300, true);
  rows[1].imageUrl = "/api/f/s3/images/new";
  finish("/cache/b");
  await flushPromises();
  expect(media.chatPicturePrefetchBusy).toBe(false);
  expect(fetch).toHaveBeenCalledOnce();
  expect(rows[1].imageUrl).toBe("/api/f/s3/images/new");
  expect(rows[1].imageThumbnailUrl).toBe("");
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("separates warm admission, cold completion and idle tall decode on %s", async platform => {
  vi.useFakeTimers();
  try {
    const ref = <T>(value: T) => ({ value });
    const main = "/api/f/s3/main.jpg";
    const tall = "/api/f/s3/tall.jpg";
    const cached = "/data/nuwax-media/nuwax-cache-v1-1.jpg";
    const downloaded = "/data/nuwax-media/nuwax-cache-v1-2.jpg";
    const small = "/data/nuwax-media/nuwax-cache-v1-3.png";
    const att = Object.assign(new ImMsgAtt(), { url: tall, width: 448, height: 3360 });
    const row = Object.assign(new ImMsgRow(), { msgId: "row", imageUrl: main, imageAtts: [att] });
    const paths = new Map([[main + "?w=448", cached]]);
    let derivative = "";
    const cacheTallChatImage = vi.fn(async () => { derivative = small; return small; });
    const invalidate = vi.fn(() => { derivative = ""; });
    const Media = loadChatMedia({
      ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
      createImWorkSampler: () => () => {}, ChatThumbnailCache, cacheTallChatImage, CHAT_TALL_VARIANT: "chat-tall-v1-1152",
      invalidateLocalMediaFile: invalidate,
      peekLocalChatImage: (url: string, _conv: string, variant = "") => variant ? derivative : paths.get(url) ?? "",
    }, platform);
    const timeline = { messages: ref([row]), chatScrolling: ref(true), chatRenderProtected: ref(true),
      chatRowIndices: new Map([["row", 0]]), chatRenderWindow: ref({ start: 0, end: 1 }), historyDiagnostics: {listInstance: "test"} };
    const media = new Media({session: {convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true,
      isGroupLike: ref(true)}, presentation: { isMine: () => false }, timeline});
    vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
    const fetch = vi.spyOn(media, "resolveChatImage").mockImplementation(async (url: string) => {
      paths.set(url, downloaded);
      return downloaded;
    });
    media.restoreCachedChatWindowRow(row);
    expect(row.imageThumbnailUrl || row.imageUrl).toBe(cached);
    expect(att.thumbnailUrl || att.url).toBe(tall);
    if (platform !== "APP-HARMONY") {
      expect(media.chatImageCanMount(row.imageUrl, false)).toBe(true);
      expect(media.chatImageCanMount(att.url, false)).toBe(false);
    }
    expect(fetch).not.toHaveBeenCalled();
    timeline.chatRenderProtected.value = false;
    media.refreshChatWindowMedia();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(tall + "?w=448", 260, true);
    expect(att.thumbnailUrl || att.url).toBe(downloaded);
    media.handleAttImageRenderLoaded(row, att, null);
    await vi.advanceTimersByTimeAsync(500);
    expect(cacheTallChatImage).not.toHaveBeenCalled();
    timeline.chatScrolling.value = false;
    await vi.advanceTimersByTimeAsync(400);
    expect(cacheTallChatImage).toHaveBeenCalledExactlyOnceWith(tall + "?w=448", "conv", downloaded);
    expect(att.thumbnailUrl || att.url).toBe(downloaded);
    media.releaseChatWindowRow(row);
    media.restoreCachedChatWindowRow(row);
    expect(att.thumbnailUrl || att.url).toBe(small);
    media.handleAttImageRenderError(row, att);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(tall + "?w=448", "chat-tall-v1-1152");
    expect(att.thumbnailUrl || att.url).toBe(downloaded);
    expect(att.imageFailed).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("行高估算前只补缺失的图片和附件尺寸 %s", (platform) => {
  const lookup = vi.fn((url: string) => url.endsWith("?w=448") ? [448, 896] : null);
  const Presentation = loadUtsClass("pages/message/components/chat-view-runtime/chat-presentation.uts", "ChatPresentation", mediaScope({
    decodeMessageRecord: (row: ImMsgRow) => row, imageWidthVariant, IMAGE_CHAT_WIDTH, peekLocalChatImageSize: lookup,
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
  }), platform);
  const presentation = new Presentation({ session: { members: { value: [] } }, media: { chatAsrTextCache: new Map() } });
  const known = Object.assign(new ImMsgAtt(), { url: "/api/f/s3/known", width: 1920, height: 1080 });
  const missing = Object.assign(new ImMsgAtt(), { url: "/api/f/s3/attachment" });
  const row = presentation.readMsgRow(Object.assign(new ImMsgRow(), {
    imageUrl: "/api/f/s3/legacy", imageAtts: [known, missing],
  }));
  expect([row.imageNaturalWidth, row.imageNaturalHeight]).toEqual([448, 896]);
  expect([known.width, known.height]).toEqual([1920, 1080]);
  expect([missing.width, missing.height]).toEqual([448, 896]);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it.each(["APP-ANDROID", "APP-IOS"])("%s 滚动保护期间直接绑定已缓存头像，文件失效后停稳只修复一次", async platform => {
  const ref = <T>(value: T) => ({ value });
  const raw = "/api/user/avatar/1/user";
  const row = Object.assign(new ImMsgRow(), { msgId: "a", senderAvatar: raw });
  const duplicate = Object.assign(new ImMsgRow(), { msgId: "b", senderAvatar: raw });
  const peek = vi.fn(() => "/cached");
  const invalidate = vi.fn();
  const load = vi.fn(async () => "/repaired");
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, peekLocalChatAvatar: peek, invalidateLocalMediaFile: invalidate,
    resolveDisplayImageUrl: load,
  }, platform);
  const timeline = { chatScrolling: ref(true), chatRenderProtected: ref(true), historyDiagnostics: { listInstance: "test" },
    chatRowIndices: new Map([["a", 0], ["b", 1]]), messages: ref([row, duplicate]) };
  const media = new Media({ timeline, session: { convId: ref("room"), isChatCurrent: () => true, isChatActive: () => true } });
  vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
  media.restoreCachedChatWindowRow(row);
  media.restoreCachedChatWindowRow(duplicate);
  expect(peek).toHaveBeenCalledExactlyOnceWith(raw, "room");
  expect(media.avatarSrcOf(duplicate)).toBe("/cached");
  media.handleAvatarError(row, "/cached");
  media.handleAvatarError(duplicate, "/cached");
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(raw);
  expect(media.avatarSrcOf(row)).toBe("");
  expect(load).not.toHaveBeenCalled();
  timeline.chatScrolling.value = false;
  media.resolveChatAvatarUrl(raw);
  media.resolveChatAvatarUrl(raw);
  await flushPromises();
  expect(media.avatarSrcOf(row)).toBe("/repaired");
  expect(load).toHaveBeenCalledOnce();
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("头像统一走 192 规格，重复行共享请求，清理后可重新加载 %s", async platform => {
  const load = vi.fn(async () => "/cache/avatar.jpg");
  const Avatar = loadUtsClass("pages/message/components/chat-view-runtime/chat-avatar-source.uts", "ChatAvatarSource", mediaScope({
    imageWidthVariant, IMAGE_AVATAR_WIDTH, resolveDisplayImageUrl: load,
  }), platform);
  const avatar = new Avatar();
  const url = "/api/f/s3/face.jpg?w=1280";
  expect(avatar.display(url)).toBe("");
  expect(avatar.begin(url)).toBe(true);
  expect(avatar.begin(url)).toBe(false);
  const local = await avatar.load(url, "chat");
  expect(load).toHaveBeenCalledWith("/api/f/s3/face.jpg?w=192", 38, 38, "avatar", "chat");
  avatar.displayCache.set(url, local);
  expect(avatar.display(url)).toBe(local);
  avatar.clear();
  expect(avatar.display(url)).toBe("");
  expect(avatar.begin(url)).toBe(true);
});

it("鸿蒙用户头像先下载，内置资源直接显示，群头像不会覆盖无头像的成员", async () => {
  const fetch = vi.fn(async () => "/data/cache/1.jpg");
  const scope = { imageWidthVariant, IMAGE_AVATAR_WIDTH, fetchAuthProtectedFileDisplayUrl: fetch };
  const Avatar = loadUtsClass("pages/message/components/chat-view-runtime/chat-avatar-source.uts", "ChatAvatarSource", mediaScope(scope), "APP-HARMONY");
  const avatar = new Avatar();
  const url = "/api/user/avatar/1/key";
  expect(avatar.begin(url)).toBe(true);
  expect(avatar.display(url)).toBe("");
  expect(await avatar.load(url, "room")).toBe("/data/cache/1.jpg");
  expect(fetch).toHaveBeenCalledWith(url, "avatar", "room");
  expect(avatar.begin("/static/bot.jpg")).toBe(false);
  expect(avatar.display("/static/bot.jpg")).toBe("/static/bot.jpg");
  const Media = loadChatMedia({
    ...scope, ref: (value: unknown) => ({ value }), ChatAudioPlayback: class {}, chatVideoFullscreen: { value: false },
    createImWorkSampler: () => () => {}, ChatThumbnailCache, IMAGE_CHAT_WIDTH,
  }, "APP-HARMONY");
  const session = { peerAvatar: { value: "peer" }, isGroupLike: { value: true }, myAvatar: { value: "mine" } };
  const media = new Media({ session, presentation: { isMine: (r: ImMsgRow) => r.senderId === "me" },
    timeline: { historyDiagnostics: { listInstance: "test" } } });
  const row = new ImMsgRow();
  expect(media.avatarRawOfRow(row)).toBe("");
  session.isGroupLike.value = false;
  expect(media.avatarRawOfRow(row)).toBe("peer");
  row.senderId = "me";
  expect(media.avatarRawOfRow(row)).toBe("mine");
  row.senderAvatar = "record";
  expect(media.avatarRawOfRow(row)).toBe("record");
});

it("停稳后仅预取上方最近的有效投票，进入窗口后再交还引用", () => {
  const ref = <T>(value: T) => ({ value });
  const release = vi.fn();
  const acquireImVoteCard = vi.fn(() => ({ release }));
  const pending: (() => void)[] = [];
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    createImWorkSampler: () => () => {}, ChatThumbnailCache, acquireImVoteCard, nextTick: (cb: () => void) => pending.push(cb),
  }, "APP-HARMONY");
  const rows = ["older", "near", "revoked", "visible"].map(id =>
    Object.assign(new ImMsgRow(), { msgId: id, dataCard: { kind: "vote", dataId: id }, revoked: id === "revoked" }));
  const timeline = { messages: ref(rows), chatScrolling: ref(true), chatRenderProtected: ref(false),
    historyDiagnostics: { listInstance: "test" }, chatRenderWindow: ref({ start: 3, end: 4 }) };
  const media = new Media({ session: { isChatActive: () => true }, timeline });
  for (const method of ["prefetchChatPictures", "resolveRowMedia", "scheduleTallImages", "preloadChatVideos"]) {
    vi.spyOn(media, method).mockImplementation(() => {});
  }
  media.refreshChatWindowMedia();
  expect(acquireImVoteCard).not.toHaveBeenCalled();
  timeline.chatScrolling.value = false;
  media.refreshChatWindowMedia();
  media.refreshChatWindowMedia();
  expect(acquireImVoteCard).toHaveBeenCalledExactlyOnceWith("near");
  timeline.chatRenderWindow.value.start = 0;
  media.refreshChatWindowMedia();
  expect(release).not.toHaveBeenCalled();
  pending.forEach(fn => fn());
  expect(release).toHaveBeenCalledOnce();
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("冷却中的头像不发起解析或回退直连，地址更新可立即加载 %s", platform => {
  const raw = "/api/user/avatar/1/old";
  const Avatar = loadUtsClass("pages/message/components/chat-view-runtime/chat-avatar-source.uts", "ChatAvatarSource",
    mediaScope({ imageWidthVariant, IMAGE_AVATAR_WIDTH, getAvatarFailures: () => ({
      until: (url: string) => url === raw ? Date.now() + 1000 : 0,
    }) }), platform);
  const avatar = new Avatar();
  expect(avatar.begin(raw)).toBe(false);
  expect(avatar.display(raw)).toBe("");
  expect(avatar.begin("/api/user/avatar/1/new")).toBe(true);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("单聊预取和群成员首帧先用本人已缓存的头像，不等待异步回填 %s", platform => {
  const ref = <T>(value: T) => ({ value });
  const urls = ["/api/f/s3/flower.svg", "/api/user/avatar/2/rabbit"];
  const paths = new Map([[urls[0] + "?w=192", "/cache/flower"], [urls[1], "/cache/rabbit"]]);
  const peek = vi.fn((url: string) => paths.get(url) ?? "");
  const load = vi.fn(async () => "/remote");
  const scope = {
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false),
    ChatThumbnailCache, createImWorkSampler: () => () => {}, peekLocalChatAvatar: peek, resolveDisplayImageUrl: load,
    isRemoteSvgUrl: (url: string) => url.includes(".svg"),
  };
  const Media = loadChatMedia(scope, platform);
  const session = { convId: ref("room"), isChatCurrent: () => true, isChatActive: () => true,
    isGroupLike: ref(true), peerAvatar: ref("/group") };
  const timeline = { chatScrolling: ref(false), chatRenderProtected: ref(false), historyDiagnostics: {listInstance: "test"} };
  const media = new Media({timeline, session, presentation: {isMine: () => false}});
  const rows = [...urls, urls[0], ""].map((senderAvatar, i) => Object.assign(new ImMsgRow(), { msgId: String(i), senderAvatar }));
  media.avatars.failures.fail(urls[1]);
  expect(media.avatars.blocked(urls[1])).toBe(true);
  media.resolveChatAvatarUrl(urls[0]);
  for (const row of rows) media.restoreCachedChatWindowRow(row);
  expect(media.avatarFailedOf(rows[1])).toBe(false);
  expect(rows.map(row => media.avatarSrcOf(row))).toEqual(["/cache/flower", "/cache/rabbit", "/cache/flower", ""]);
  expect(peek).toHaveBeenCalledTimes(2);
  expect(load).not.toHaveBeenCalled();
  if (platform === "APP-HARMONY") expect(media.chatThumbnailCacheSize()).toBe(2);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 停稳后交替预取两侧图片，跳过本地命中并遵守内存保护", async platform => {
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
    peekLocalChatImage: (url: string) => url.includes("/8.jpg") ? "/cached" : "",
  }, platform);
  const rows = Array.from({ length: 36 }, (_, i) => Object.assign(new ImMsgRow(), { imageUrl: "/api/f/s3/" + i + ".jpg" }));
  const timeline = {
    historyDiagnostics: { listInstance: "test" }, chatScrolling: ref(false), chatRenderProtected: ref(true),
    messages: ref(rows), chatRenderWindow: ref({ start: 10, end: 15 }),
  };
  const media = new Media({ session: { isChatActive: () => true, convId: ref("c") }, timeline });
  const fetch = vi.spyOn(media, "resolveChatImage").mockResolvedValue("");
  media.prefetchChatPictures();
  expect(fetch).not.toHaveBeenCalled();
  timeline.chatRenderProtected.value = false;
  media.prefetchChatPictures();
  media.prefetchChatPictures();
  expect(fetch).toHaveBeenCalledTimes(1);
  await flushPromises();
  const urls = fetch.mock.calls.map(call => call[0]);
  expect(urls.slice(0, 3)).toEqual([9, 15, 16].map(i => "/api/f/s3/" + i + ".jpg?w=448"));
  expect(urls).not.toContain("/api/f/s3/8.jpg?w=448");
  expect(urls).toHaveLength(11); // 两侧共 12 行，1 行已缓存
  expect(urls).not.toContain("/api/f/s3/21.jpg?w=448");
  expect(new Set(urls).size).toBe(urls.length);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 贴底进入九图消息优先恢复末三张，历史重挂恢复全组", platform => {
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, imageWidthVariant, IMAGE_AVATAR_WIDTH, IMAGE_CHAT_WIDTH, ChatThumbnailCache,
    ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    peekLocalChatImage: (url: string) => "/nuwax-media/" + url.split("/").pop(),
  }, platform);
  let first = true;
  const media = new Media({
    session: { convId: ref("chat"), isChatCurrent: () => true },
    timeline: { enteringLatest: () => first, historyDiagnostics: {listInstance:"test"},
      chatRenderProtected: ref(false), chatScrolling: ref(false) },
  });
  vi.spyOn(media, "avatarRawOfRow").mockReturnValue("");
  const atts = Array.from({length: 9}, (_, i) => Object.assign(new ImMsgAtt(), { url: "/api/f/s3/b/" + i + ".jpg" }));
  const row = Object.assign(new ImMsgRow(), {msgId:"gallery", imageAtts:atts});
  const bound = () => atts.map(a => (a.thumbnailUrl || a.url).startsWith("/nuwax-media/"));
  media.restoreCachedChatWindowRow(row, {start:0, end:1});
  expect(bound()).toEqual([false, false, false, false, false, false, true, true, true]);
  first = false;
  media.restoreCachedChatWindowRow(row, {start:0, end:1});
  expect(bound().every(Boolean)).toBe(true);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 向历史方向多预取，边界不重复，停稳才读本地尺寸且不覆盖已有尺寸", platform => {
  const ref = <T>(value: T) => ({ value });
  const probe = vi.fn();
  const save = vi.fn();
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
    uni: { getImageInfo: probe }, peekLocalChatImage: (url: string) => "/files/nuwax-media/" + url.split("/").pop(),
    peekLocalChatImageSize: () => null, rememberLocalChatImageSize: save,
  }, platform);
  const rows = Array.from({ length: 22 }, (_, i) => Object.assign(new ImMsgRow(), { msgId: String(i) }));
  rows[8].imageUrl = "/api/f/s3/8.jpg";
  rows[9].imageAtts = [Object.assign(new ImMsgAtt(), { url: "/api/f/s3/9.jpg" })];
  rows[7].imageUrl = "/api/f/s3/7.jpg"; rows[7].imageNaturalWidth = 80; rows[7].imageNaturalHeight = 60;
  const range = { start: 10, end: 12 };
  const timeline = {
    historyDiagnostics: { listInstance: "test" }, chatScrolling: ref(true), chatRenderProtected: ref(false),
    messages: ref(rows), chatRenderWindow: ref(range), mediaDirection: -1,
    chatRowIndices: new Map(rows.map((r, i) => [r.msgId, i])), refreshOffscreenMediaHeight: vi.fn(),
  };
  const media = new Media({ session: { isChatActive: () => true, isChatCurrent: () => true, convId: ref("c") }, timeline });
  for (const direction of [1, -1]) {
    timeline.mediaDirection = direction;
    const order = Array.from({ length: 20 }, (_, i) => media.adjacentMediaIndex(range, 22, i));
    expect(order.slice(0, 3)).toEqual(direction === -1 ? [9, 8, 12] : [12, 13, 9]);
    expect(new Set(order)).toEqual(new Set(rows.map((_r, i) => i).filter(i => i < 10 || i >= 12)));
  }
  media.measureAdjacentPicture();
  expect(probe).not.toHaveBeenCalled();
  timeline.chatScrolling.value = false;
  media.measureAdjacentPicture();
  const first = probe.mock.calls[0][0];
  expect(first.src).toContain("/nuwax-media/9.jpg");
  first.success({ width: 180, height: 420 }); first.complete();
  expect(rows[9].imageAtts[0]).toMatchObject({ width: 180, height: 420 });
  expect(save).toHaveBeenCalledOnce();
  const second = probe.mock.calls[1][0];
  const previous = rows[8];
  rows[8] = new ImMsgRow();
  second.success({ width: 100, height: 100 }); second.complete();
  expect(previous.imageNaturalHeight).toBe(0);
  expect(rows[8].imageNaturalWidth).toBe(0);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(timeline.refreshOffscreenMediaHeight).toHaveBeenCalledOnce();
});

it('iOS 等待首屏贴底时先复用本地图，展示后才启动预取，用户滚动时不再等待', () => {
  const ref = <T>(value: T) => ({ value });
  const Media = loadChatMedia({
    ref, ChatAudioPlayback: class {}, chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    ChatThumbnailCache, IMAGE_CHAT_WIDTH, IMAGE_AVATAR_WIDTH, imageWidthVariant,
  }, 'APP-IOS');
  const timeline = {
    historyDiagnostics: { listInstance: 'chat' }, entryFollowLatest: true, entryMediaPending: false,
    chatScrolling: ref(true), listSettled: ref(false), chatRenderWindow: ref({ start: 15, end: 20 }),
    enteringLatest: () => true,
  };
  const media = new Media({ timeline, gestures: { pullEntryDialog: false }, session: { isChatActive: () => true } });
  media.prefetchChatPictures = vi.fn();
  media.refreshChatWindowMedia();
  expect(timeline.entryMediaPending).toBe(true);
  expect(media.prefetchChatPictures).not.toHaveBeenCalled();
  timeline.listSettled.value = true;
  media.refreshChatWindowMedia();
  expect(media.prefetchChatPictures).toHaveBeenCalledWith(true);
});
