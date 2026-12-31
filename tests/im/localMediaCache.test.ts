import { setImmediate as flushPromises } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalMediaEntry, LocalMediaIndex, localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";
import { loadUtsClass } from "./runtimeHarness";
import { ImMsgAtt, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { ChatThumbnailCache } from "../../utils/im/chatThumbnailCache.uts";
import { IMAGE_CHAT_WIDTH, imageWidthVariant } from "../../utils/im/imageWidthVariant.uts";
import { LocalMediaGroup, LocalMediaSummary, mediaEntryUses, mediaUseMatches, summarizeLocalMedia } from "../../utils/im/localMediaManagement.uts";

// 自动推进缓存的延迟写入。校验确切滚动和落盘时间的用例改用手动时钟。
beforeEach(() => { vi.useFakeTimers().setTimerTickMode("nextTimerAsync"); });
afterEach(() => { vi.useRealTimers(); });

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("shares completed media across views, and isolates accounts on %s", async (platform) => {
  let account = "alice";
  const h = recoveryHarness(null, {}, () => account, LocalMediaEntry, platform);
  const api = h.open();
  const fetch = vi.fn(async () => "/tmp/source");
  const url = "/api/f/s3/b/a.jpg?ak=old&w=192";
  const [a, b] = await Promise.all([
    api.resolveLocalMediaFile(url, "avatar", "group-a", fetch),
    api.resolveLocalMediaFile(url, "avatar", "group-b", fetch),
  ]);
  expect(a).toBe(b);
  expect(a).toMatch(/^\/data\/nuwax-media\//);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(api.peekLocalChatImage(url, "group-c")).toBe(a);
  expect(await api.lookupLocalMediaFile("/api/f/s3/b/a.jpg?w=192&ak=new", "image", "group-c")).toBe(a);
  expect(api.peekLocalChatImage(url.replace("192", "448"), "group-c")).toBe("");
  await vi.advanceTimersByTimeAsync(100);
  expect(latestEntries(h.storage, h.dir).entries[0].uses.sort())
    .toEqual(["avatar|group-a", "avatar|group-b", "image|group-c"]);
  const index = latestEntries(h.storage, h.dir);
  expect(JSON.stringify(index)).not.toContain("ak=old");
  h.identity.user = account = "bob";
  expect(api.peekLocalChatImage(url, "group-c")).toBe("");
  expect(await api.lookupLocalMediaFile(url, "avatar", "group-a")).toBe("");
  expect(await api.resolveLocalMediaFile(url, "avatar", "group-a", fetch)).not.toBe(a);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(api.getLocalMediaSummary().totalCount).toBe(1);
  expect(await api.clearLocalMedia("*", "*")).toBe(0);
  expect(h.files.has(a)).toBe(true);
  h.identity.user = account = "alice";
  expect(api.getLocalMediaSummary().totalCount).toBe(1);
  expect(await api.lookupLocalMediaFile(url, "avatar", "group-a")).toBe(a);
});

it("caches a file larger than the former per-file limit", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  h.files.set("/tmp/source", 65 * 1024 * 1024);
  const api = h.open();
  const path = await api.resolveLocalMediaFile("/api/f/s3/b/large.mp4", "video", "g", async () => "/tmp/source");
  expect(path).toContain("nuwax-cache-v1-");
  expect(h.files.get(path)).toBe(65 * 1024 * 1024);
  expect(await h.open().lookupLocalMediaFile("/api/f/s3/b/large.mp4", "video", "g")).toBe(path);
});

it.each(["APP-ANDROID", "APP-HARMONY"])("keeps the video cover separate from video bytes on %s", async (platform) => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  h.files.set("/tmp/cover.jpg", 256);
  const api = h.open();
  const url = "/api/f/s3/b/video.mp4?ak=old";
  const video = await api.resolveLocalMediaFile(url, "video", "g", async () => "/tmp/source");
  const coverVariant = platform === "APP-HARMONY" ? "video-cover-v2" : "video-cover-v1";
  const cover = await api.resolveLocalMediaFile(url, "video", "g", async () => "/tmp/cover.jpg", coverVariant);
  expect(video).not.toBe(cover);
  expect(cover).toMatch(/\.jpg$/);
  api.rememberLocalVideoMetadata(url, "g", video, 16 / 9, 42);
  expect(api.peekLocalVideoAspect(url, "g")).toBe(0);
  api.rememberLocalVideoMetadata(url, "g", cover, 9 / 16, 12.5);
  api.rememberLocalVideoMetadata(url, "g", cover, 0, Infinity);
  expect(api.peekLocalVideoDuration(url, "g", video)).toBe(0);
  expect(api.peekLocalVideoAspect(url, "other")).toBe(9 / 16);
  expect(api.peekLocalVideoAspect(url, "g")).toBe(9 / 16);
  expect(api.peekLocalVideoAspect(url, "g", video)).toBe(0);
  expect(api.peekLocalVideoAspect(url, "g", cover)).toBe(9 / 16);
  // The aspect must survive process restart even without another cache write.
  const restarted = h.open();
  expect(await restarted.lookupLocalMediaFile("/api/f/s3/b/video.mp4?ak=new", "video", "g")).toBe(video);
  expect(await restarted.lookupLocalMediaFile("/api/f/s3/b/video.mp4?ak=new", "video", "g", coverVariant)).toBe(cover);
  expect(await restarted.lookupLocalMediaFile("/api/f/s3/b/video.mp4?sk=unknown", "video", "g", coverVariant)).toBe("");
  expect(restarted.peekLocalVideoAspect(url, "g")).toBe(9 / 16);
  expect(restarted.peekLocalVideoDuration(url, "g", cover)).toBe(12.5);
  restarted.invalidateLocalMediaFile(url, coverVariant);
  expect(restarted.peekLocalVideoDuration(url, "g", cover)).toBe(0);
  expect(restarted.peekLocalVideoAspect(url, "g")).toBe(0);
  expect(await restarted.lookupLocalMediaFile(url, "video", "g")).toBe(video);
  expect(await restarted.lookupLocalMediaFile(url, "video", "g", coverVariant)).toBe("");
});

it("旧图尺寸按 w 规格缓存，停滚后落盘且重启可用", async () => {
  vi.setTimerTickMode("manual");
  const h = recoveryHarness(null, {});
  const api = h.open();
  const url = "/api/f/s3/b/legacy.jpg?w=448";
  await api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/source");
  expect(api.peekLocalChatImageSize(url)).toBeNull();
  api.noteLocalMediaScroll();
  api.rememberLocalChatImageSize(url, 448, 1344);
  expect(api.peekLocalChatImageSize(url)).toEqual([448, 1344]);
  await vi.advanceTimersByTimeAsync(150);
  const early = h.open();
  early.getLocalMediaSummary();
  expect(early.peekLocalChatImageSize(url)).toBeNull();
  await vi.advanceTimersByTimeAsync(200);
  const next = h.open();
  next.getLocalMediaSummary();
  expect(next.peekLocalChatImageSize(url + "&ak=renewed")).toEqual([448, 1344]);
  expect(next.peekLocalChatImageSize(url.replace("448", "1280"))).toBeNull();
  next.invalidateLocalMediaFile(url);
  expect(next.peekLocalChatImageSize(url)).toBeNull();
});

function latestEntries(storage: Map<string, string>, dir: string) {
  const slots = [storage.get(dir + "index-v2-a.json"), storage.get(dir + "index-v2-b.json")]
    .filter((raw): raw is string => raw != null).map((raw) => JSON.parse(raw));
  slots.sort((a, b) => b.generation - a.generation);
  return JSON.parse(slots[0].payload);
}

function recoveryHarness(initialIndex: string | null, initialFiles: Record<string, number>, getSessionStamp: () => string = () => "session",
  EntryClass: typeof LocalMediaEntry = LocalMediaEntry, platform: string = "APP-HARMONY") {
  const dir = "/data/nuwax-media/";
  const indexPath = `${dir}index-v1.json`;
  const files = new Map(Object.entries(initialFiles).map(([name, size]) => [dir + name, size]));
  files.set("/tmp/source", 1024);
  const storage = new Map<string, string>();
  if (initialIndex != null) storage.set(indexPath, initialIndex);
  const fs = {
    accessSync: (path: string) => { if (path === indexPath && !storage.has(path)) throw new Error("missing"); },
    mkdirSync: () => {},
    readFileSync: (path: string) => storage.get(path) ?? "",
    writeFileSync: (path: string, value: string) => storage.set(path, value),
    renameSync: (from: string, to: string) => { storage.set(to, storage.get(from)!); storage.delete(from); },
    readdirSync: (_dir: string) => [...files.keys(), ...storage.keys()].filter((path) => path.startsWith(dir)).map((path) => path.slice(dir.length)),
    statSync: (path: string) => { if (!files.has(path)) throw new Error("missing"); return [{ stats: { size: files.get(path) } }]; },
    unlinkSync: (path: string) => { if (!files.delete(path)) throw new Error("missing"); },
    stat: ({ path, success, fail }: any) => files.has(path) ? success({ stats: [{ stats: { size: files.get(path) } }] }) : fail({}),
    copyFile: ({ srcPath, destPath, success }: any) => { files.set(destPath, files.get(srcPath)!); success({}); },
    readdir: ({ dirPath, success }: any) => success({ files: fs.readdirSync(dirPath) }),
    unlink: ({ filePath, success, fail }: any) => {
      if (files.delete(filePath)) success?.({});
      else fail?.({});
    },
  };
  const settings = new Map<string, string>();
  const identity = { origin: "https://app.test", session: "session-a", user: "alice" };
  const refreshIdentity = vi.fn(async () => {});
  const open = (clock: Pick<DateConstructor, "now"> = Date) => loadUtsClass("utils/im/localMediaCache.uts", `({
    peekSavedAvatar: typeof peekSavedAvatar == "function" ? peekSavedAvatar : null,
    readLocalAvatarPaths: typeof readLocalAvatarPaths == 'function' ? readLocalAvatarPaths : null,
    recentChatImageRequests: typeof recentChatImageRequests == 'function' ? recentChatImageRequests : null,
    peekLocalChatAvatar: typeof peekLocalChatAvatar == 'function' ? peekLocalChatAvatar : null,
    peekLocalChatPreview, rememberLocalChatPreview, forgetLocalChatPreview,
    flushVideoBlockIndex, resolveLocalMediaFile, peekLocalChatImageSize, rememberLocalChatImageSize, peekLocalChatImage, peekVerifiedLocalChatImage, peekLocalVideoAspect, peekLocalVideoDuration, rememberLocalVideoMetadata, lookupLocalMediaFile, invalidateLocalMediaFile, getLocalMediaSummary, clearLocalMedia, noteLocalMediaScroll
  })`, {
    uni: { env: { USER_DATA_PATH: "/data" }, getFileSystemManager: () => fs,
      getStorageSync: key => settings.get(key), setStorageSync: (key, value) => settings.set(key, value),
      removeStorageSync: key => settings.delete(key) },
    Date: clock, getPersistentAuthSessionId: () => identity.session,
    ensureMediaCacheIdentity: refreshIdentity,
    getApiBaseUrl: () => identity.origin, getImSessionStamp: getSessionStamp,
    getCachedMyInfo: () => identity.user ? { userId: identity.user } : null, recordDiagnosticMeasurements: vi.fn(),
    LocalMediaEntry: EntryClass, LocalMediaIndex, localMediaResourceKey, IMAGE_CHAT_WIDTH, setTimeout: (fn: () => void, ms: number) => ms <= 300 || ms === 8000 ? setTimeout(fn, ms) : 0,
    LocalMediaGroup, LocalMediaSummary, mediaEntryUses, mediaUseMatches, summarizeLocalMedia,
  }, platform);
  return { dir, indexPath, files, storage, fs, open, settings, identity, refreshIdentity };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("同源各格式头像首次落盘，重启后列表和群聊共享文件 %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  let cache = h.open();
  const download = vi.fn(async (url: string) => {
    const ext = url.split("?")[0].match(/\.([a-z]+)$/)?.[1] ?? "bin";
    const source = platform === "APP-ANDROID" ? "/tmp/nuwax-thumb-icon." + ext : "/tmp/source";
    h.files.set(source, 291);
    return source;
  });
  const scope = {
    localMediaResourceKey, getApiBaseUrl: () => h.identity.origin,
    isAuthProtectedFileUrl: (raw: string) => raw.startsWith(h.identity.origin + "/api/f/"),
    fetchAuthProtectedFileDisplayUrl: (raw: string, kind: string, conv: string) =>
      cache.resolveLocalMediaFile(raw, kind, conv, () => download(raw)),
  };
  const resolve = loadUtsClass("utils/remoteSvgImage.uts", "resolveDisplayImageUrl", scope, platform);
  const icons = ["svg", "png", "jpg", "jpeg", "webp", "gif"].map(ext => "/api/f/s3/icon/avatar." + ext + "?w=192");
  const urls = [...icons, "/api/user/avatar/7/version"].map(path => h.identity.origin + path);
  const paths = await Promise.all(urls.map(url => resolve(url, 80, 80, "avatar")));
  expect(new Set(paths).size).toBe(urls.length);
  expect(paths[0]).toMatch(/\.svg$/);
  cache = h.open();
  const signed = urls.map(url => url + (url.includes("?") ? "&" : "?") + "ak=next");
  // 全新进程先打开智联录或二级页面，无需消息页预热。
  const getApiBaseUrl = () => h.identity.origin;
  const widths = loadUtsClass("utils/im/imageWidthVariant.uts", "({ imageWidthVariant, IMAGE_AVATAR_WIDTH })", { getApiBaseUrl }, platform);
  const avatars = loadUtsClass("utils/imAvatarDisplay.uts", "({ cachedImAvatar, initialImAvatarSource, resolveImAvatarDisplay })", {
    ...scope, ...widths, peekSavedAvatar: cache.peekSavedAvatar, getLocalMediaCacheRevision: () => 0,
    getImSessionStamp: () => h.identity.session, isBundledStaticPath: () => false,
    isRemoteSvgUrl: (url: string) => url.split("?")[0].endsWith(".svg"), resolveDisplayImageUrl: resolve,
  }, platform);
  for (const [index, url] of signed.entries()) {
    const raw = url.replace("?w=192&", "?");
    expect(avatars.cachedImAvatar(raw)).toBe(paths[index]);
    expect(avatars.initialImAvatarSource(raw, 92)).toBe(paths[index]);
    expect(await avatars.resolveImAvatarDisplay(raw, 120)).toBe(paths[index]);
  }
  expect(avatars.cachedImAvatar(urls[0], 448)).toBe("");
  expect(avatars.cachedImAvatar(urls[0] + "&token=unknown")).toBe("");
  const list = cache.readLocalAvatarPaths(signed, "alice");
  for (const [index, url] of signed.entries()) {
    expect(list.get(url)).toBe(paths[index]);
    expect(cache.peekLocalChatAvatar(url, "group")).toBe(paths[index]);
    expect(await resolve(url, 38, 38, "avatar", "group")).toBe(paths[index]);
  }
  if (platform !== "APP-HARMONY") {
    const external = "https://cdn.test/icon.svg";
    expect(await resolve(external, 80, 80, "avatar")).toBe(external);
    expect(await resolve(urls[0], 80, 80, "image")).toBe(urls[0]);
  }
  expect(download).toHaveBeenCalledTimes(urls.length);
});

async function chatPictureFixture(platform: string) {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const api = h.open();
  const original = "/api/f/s3/b/photo.jpg";
  const preview = original + "?w=1280";
  const bubble = original + "?w=448";
  const file = (url: string) => api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/source");
  const small = await file(bubble);
  h.files.set("/tmp/source", 4096);
  const large = await file(preview);
  h.files.set("/tmp/source", 8192);
  const full = await file(original);
  const other = "/api/f/s3/b/other.jpg";
  const otherFull = await file(other);
  const ref = <T>(value: T) => ({ value });
  const att = Object.assign(new ImMsgAtt(), { url: original + "?ak=renewed" });
  const row = Object.assign(new ImMsgRow(), { msgId: "row", imageUrl: original, imageAtts: [att] });
  const timeline = { historyDiagnostics: { listInstance: "test" }, chatRenderWindow: ref({ start: 0, end: 1 }),
    messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), chatRowBindingOf: () => 1,
    chatScrolling: ref(false), chatRenderProtected: ref(false) };
  const session = { convId: ref("chat"), isChatCurrent: () => true, isChatActive: () => true };
  const create = (cache: typeof api) => {
    const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
      ...cache, ref, imageWidthVariant, IMAGE_CHAT_WIDTH, ChatThumbnailCache, ChatAudioPlayback: class {},
      chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {}, isRemoteSvgUrl: () => false,
      localMediaResourceKey, getApiBaseUrl: () => "", getImSessionStamp: () => "session",
    }, platform);
    const media = new Media({ timeline, session });
    vi.spyOn(media, "avatarRawOfRow").mockReturnValue("");
    vi.spyOn(media, "scheduleChatMediaTrim").mockImplementation(() => {});
    vi.spyOn(media, "scheduleChatMediaRefresh").mockImplementation(() => {});
    vi.spyOn(media, "refreshChatWindowMedia").mockImplementation(() => {});
    vi.spyOn(media, "resolveChatImage").mockRejectedValue(new Error("unexpected network request"));
    return media;
  };
  const shown = () => [row.imageThumbnailUrl || row.imageUrl, att.thumbnailUrl || att.url];
  const retained = () => [row.retainedImageUrl, att.retainedImageUrl];
  const media = create(api);
  return { h, api, original, preview, bubble, small, large, full, other, otherFull, row, att,
    timeline, session, create, shown, retained, media };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("首屏图片失败留到显示后回退，不误伤成功或已换绑的节点 %s", async platform => {
  const { api, original, small, full, row, att, timeline, session, shown, media } = await chatPictureFixture(platform);
  media.refreshChatWindowMedia.mockRestore();
  for (const name of ["scheduleTallImages", "preloadChatVideos", "prefetchChatPictures", "warmVote"]) {
    vi.spyOn(media, name).mockImplementation(() => {});
  }
  api.rememberLocalChatPreview(original, original, full);
  session.isChatActive = () => false;
  media.restoreCachedChatWindowRow(row);
  const failBoth = () => {
    media.handleImageRenderError(row, full);
    media.handleAttImageRenderError(row, att, full);
  };
  failBoth();
  // 同一节点随后成功，或离窗重新挂载，旧失败都应作废。
  media.handleImageRenderLoaded(row, null, full);
  media.handleAttImageRenderLoaded(row, att, null, full);
  session.isChatActive = () => true;
  media.refreshChatWindowMedia();
  await flushPromises();
  expect(shown()).toEqual([full, full]);

  session.isChatActive = () => false;
  failBoth();
  media.releaseChatWindowRow(row);
  timeline.chatRowBindingOf = () => 2;
  media.restoreCachedChatWindowRow(row);
  session.isChatActive = () => true;
  media.refreshChatWindowMedia();
  await flushPromises();
  expect(shown()).toEqual([full, full]);

  session.isChatActive = () => false;
  failBoth();
  failBoth();
  media.refreshChatWindowMedia();
  expect(api.peekLocalChatPreview(original, "chat")).toBe(full);
  session.isChatActive = () => true;
  media.refreshChatWindowMedia();
  await flushPromises();
  expect(shown()).toEqual([small, small]);
  expect(media.resolveChatImage).not.toHaveBeenCalled();
  expect(row.imageFailed || att.imageFailed).toBe(false);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("主图与图文附件只复用展示过的大图，重启换签后仍优先原图 %s", async platform => {
  const { h, api, original, preview, bubble, small, large, full, other, otherFull, row, att,
    timeline, session, create, shown, retained, media } = await chatPictureFixture(platform);
  media.restoreCachedChatWindowRow(row);
  expect(shown()).toEqual([small, small]);
  media.onChatPreviewDisplayed(original, preview, small);
  expect(shown()).toEqual([small, small]);
  // 进群时，缓存命中的原生 load 可能先于页面 onShow。只能更新仍绑定在窗口内的那条消息。
  session.isChatActive = () => false;
  const replaced = Object.assign(new ImMsgRow(), { msgId: row.msgId, imageUrl: small, imageThumbnailUrl: small });
  media.handleImageRenderLoaded(replaced, null, small);
  expect(replaced.imageLoaded).toBe(false);
  media.handleImageRenderLoaded(row, null, small);
  media.handleAttImageRenderLoaded(row, att, null, small);
  session.isChatActive = () => true;
  expect([row.imageLoaded, att.loaded]).toEqual([true, true]);
  media.onChatPreviewDisplayed(original, preview, large);
  expect(shown()).toEqual([large, large]);
  expect(retained()).toEqual([small, small]);
  media.onChatPreviewDisplayed(original, original, full);
  media.onChatPreviewDisplayed(original, preview, large);
  // 连续升级只保留实际画出的那张。旧节点晚到的事件不能撤掉底图或误判原图损坏。
  media.handleImageRenderLoaded(row, null, large);
  media.handleAttImageRenderError(row, att, small);
  expect(shown()).toEqual([full, full]);
  expect(retained()).toEqual([small, small]);
  expect([row.imageLoaded, att.loaded]).toEqual([true, true]);
  media.handleImageRenderLoaded(row, null, full);
  expect(retained()).toEqual(["", small]);
  expect(localMediaResourceKey(media.chatMediaOrigins.get(row.imageUrl) ?? row.imageUrl, "")).toBe(original);
  expect(media.nextPrefetchPictureUrl(original)).toBe("");
  // 滑动经过已经预览过的消息时，只挂轻量气泡图。已加载的缩略图不能挡住停稳后的升级。
  timeline.chatScrolling.value = true;
  media.releaseChatWindowRow(row);
  expect(retained()).toEqual(["", ""]);
  media.restoreCachedChatWindowRow(row);
  expect(shown()).toEqual([small, small]);
  media.handleImageRenderLoaded(row, null);
  media.handleAttImageRenderLoaded(row, att, null);
  media.resolveRowMedia(row);
  // 同一图集的其它页就绪，不得提前升级这行。
  media.onChatPreviewDisplayed(other, other, otherFull);
  expect(shown()).toEqual([small, small]);
  timeline.chatScrolling.value = false;
  media.resolveRowMedia(row);
  await flushPromises();
  expect(media.activeChatImageWorkers()).toBe(0);
  expect(shown()).toEqual([full, full]);
  expect(retained()).toEqual([small, small]);
  media.handleAttImageRenderLoaded(row, att, null, full);
  media.handleImageRenderError(row, full);
  expect(shown()).toEqual([small, full]);
  expect(retained()).toEqual(["", ""]);
  expect([row.imageLoaded, row.imageFailed]).toEqual([true, false]);
  media.onChatPreviewDisplayed(original, original, full);
  timeline.chatRenderProtected.value = true;
  media.releaseChatWindowRow(row);
  media.restoreCachedChatWindowRow(row);
  expect(shown()).toEqual([small, small]);
  // 渲染保护期也允许主动预览立即回填同一资源。
  media.onChatPreviewDisplayed(original, original, full);
  expect(shown()).toEqual([full, full]);
  timeline.chatRenderProtected.value = false;
  media.releaseChatWindowRow(row);
  media.restoreCachedChatWindowRow(row);
  expect(shown()).toEqual([full, full]);
  expect(api.peekLocalChatImage(bubble, "chat")).toBe(small);
  expect(media.resolveChatImage).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(latestEntries(h.storage, h.dir).entries.filter(e => e.chatPreviewed)).toHaveLength(3);
  const restarted = h.open();
  const next = create(restarted);
  const fresh = Object.assign(new ImMsgRow(), { msgId: "row", imageUrl: original + "?ak=fresh" });
  timeline.messages.value = [fresh];
  await next.prepareChatRowImage(fresh, null, next.chatWindowMediaEpoch, 1, false);
  expect(fresh.imageThumbnailUrl || fresh.imageUrl).toBe(full);
  expect(next.resolveChatImage).not.toHaveBeenCalled();
  h.identity.user = "bob";
  expect(restarted.peekLocalChatPreview(original, "chat")).toBe("");
  h.identity.user = "alice";
  next.handleImageRenderError(fresh);
  expect(fresh.imageThumbnailUrl || fresh.imageUrl).toBe(large);
  next.handleImageRenderError(fresh);
  expect(fresh.imageThumbnailUrl || fresh.imageUrl).toBe(small);
  expect(restarted.peekVerifiedLocalChatImage(original, "chat")).toBe(full);
  expect(fresh.imageFailed).toBe(false);
  restarted.rememberLocalChatPreview(original, original, full);
  expect(await restarted.clearLocalMedia("image", "chat")).toBe(0);
  expect(restarted.peekLocalChatPreview(original, "chat")).toBe("");
});

it("waits until scrolling stops before committing avatar writes", async () => {
  vi.setTimerTickMode("manual");
  const h = recoveryHarness(null, {});
  const api = h.open();
  api.getLocalMediaSummary();
  const write = vi.spyOn(h.fs, "writeFileSync");
  api.noteLocalMediaScroll();
  const pending = api.resolveLocalMediaFile("/api/f/s3/a.jpg?w=192", "avatar", "g", async () => "/tmp/source");
  await vi.advanceTimersByTimeAsync(100);
  expect(write).not.toHaveBeenCalled();
  api.noteLocalMediaScroll();
  await vi.advanceTimersByTimeAsync(299);
  expect(write).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toContain("nuwax-cache-v1-");
  expect(write.mock.calls.filter(([path]) => path.includes("index-v2-")).length).toBe(1);
});

// 文件复制完成时停在批量提交之前，确保能检查未提交状态。
async function expectPendingCopies(files: Map<string, number>, count = 1) {
  vi.setTimerTickMode("manual");
  await vi.advanceTimersByTimeAsync(0);
  expect([...files.keys()].filter(path => path.includes("nuwax-cache-v1-"))).toHaveLength(count);
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("commits concurrent avatars together without exposing uncommitted files on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const api = h.open();
  api.getLocalMediaSummary();
  const write = vi.spyOn(h.fs, "writeFileSync");
  const urls = ["/api/f/s3/a.jpg?w=192", "/api/f/s3/b.jpg?w=192"];
  const sources = ["/tmp/nuwax-thumb-a.jpg", "/tmp/nuwax-thumb-b.jpg"];
  sources.forEach(source => h.files.set(source, 1024));
  const pending = urls.map((url, i) => api.resolveLocalMediaFile(url, "avatar", "g", async () => sources[i]));
  await expectPendingCopies(h.files, 2);
  expect(await api.lookupLocalMediaFile(urls[0], "avatar", "g")).toBe("");
  expect(api.peekLocalChatAvatar(urls[0], "g")).toBe("");
  expect(api.readLocalAvatarPaths(urls, "").size).toBe(0);
  expect(await api.clearLocalMedia("*", "*")).toBe(2);
  await vi.advanceTimersToNextTimerAsync();
  const paths = await Promise.all(pending);
  expect(paths[0]).not.toBe(paths[1]);
  const stat = vi.spyOn(h.fs, "stat");
  expect(api.peekLocalChatAvatar(urls[0], "g")).toBe(paths[0]);
  expect(stat).not.toHaveBeenCalled();
  const user = h.identity.user;
  h.identity.user = "other-user";
  expect(api.peekLocalChatAvatar(urls[0], "g")).toBe("");
  h.identity.user = user;
  expect(write.mock.calls.filter(([path]) => path.includes("index-v2-")).length).toBe(1);
  const restarted = h.open();
  expect(await restarted.lookupLocalMediaFile(urls[0], "avatar", "g")).toBe(paths[0]);
  expect(await restarted.lookupLocalMediaFile(urls[1], "avatar", "g")).toBe(paths[1]);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("makes a shared image reusable as an avatar on first frame on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const source = "/tmp/nuwax-thumb-avatar.jpg";
  h.files.set(source, 1024);
  const api = h.open();
  const url = "/api/f/s3/avatar.jpg?w=192";
  const path = await api.resolveLocalMediaFile(url, "image", "first", async () => source);
  expect(await api.resolveLocalMediaFile(url, "avatar", "group", async () => "")).toBe(path);
  expect(h.open().readLocalAvatarPaths([url], "").get(url)).toBe(path);
});

it.each(["APP-ANDROID", "APP-HARMONY"])("does not commit an avatar after its session changes during a pending batch on %s", async platform => {
  let stamp = "before";
  const h = recoveryHarness(null, {}, () => stamp, LocalMediaEntry, platform);
  const api = h.open();
  const url = "/api/f/s3/a.jpg?w=192";
  const pending = api.resolveLocalMediaFile(url, "avatar", "g", async () => "/tmp/source");
  await expectPendingCopies(h.files);
  stamp = "after";
  await vi.advanceTimersToNextTimerAsync();
  expect(await pending).toBe("");
  expect(await h.open().lookupLocalMediaFile(url, "avatar", "g")).toBe("");
});

it.each(["APP-ANDROID", "APP-HARMONY"])("keeps pending avatars out of unrelated index commits on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const api = h.open();
  const avatar = "/api/f/s3/avatar.jpg?w=192";
  const pending = api.resolveLocalMediaFile(avatar, "avatar", "g", async () => "/tmp/source");
  await expectPendingCopies(h.files);
  await api.resolveLocalMediaFile("/api/f/s3/movie.mp4", "video", "g", async () => "/tmp/source");
  expect(latestEntries(h.storage, h.dir).entries.some((entry: { key: string }) => entry.key.includes("avatar.jpg"))).toBe(false);
  await vi.advanceTimersToNextTimerAsync();
  expect(await pending).toContain("nuwax-cache-v1-");
  expect(latestEntries(h.storage, h.dir).entries.some((entry: { key: string }) => entry.key.includes("avatar.jpg"))).toBe(true);
});

it.each(["APP-ANDROID", "APP-HARMONY"])("does not restore an avatar invalidated while its batch is pending on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const api = h.open();
  const url = "/api/f/s3/avatar.jpg?w=192";
  const pending = api.resolveLocalMediaFile(url, "avatar", "g", async () => "/tmp/source");
  await expectPendingCopies(h.files);
  api.invalidateLocalMediaFile(url);
  await vi.advanceTimersToNextTimerAsync();
  expect(await pending).toBe("");
  expect(await api.lookupLocalMediaFile(url, "avatar", "g")).toBe("");
});

it.each(["APP-ANDROID", "APP-HARMONY"])("does not expose an avatar batch when its index write fails on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  h.fs.writeFileSync = () => { throw new Error("disk error"); };
  const api = h.open();
  const urls = ["/api/f/s3/a.jpg?w=192", "/api/f/s3/b.jpg?w=192"];
  expect(await Promise.all(urls.map(url => api.resolveLocalMediaFile(url, "avatar", "g", async () => "/tmp/source"))))
    .toEqual(["/tmp/source", "/tmp/source"]);
  expect(await api.lookupLocalMediaFile(urls[0], "avatar", "g")).toBe("");
});

it("reuses an image across conversations and preserves it during selective cleanup", async () => {
  const h = recoveryHarness(null, {});
  const api = h.open();
  const url = "/api/f/s3/photo.jpg?w=448";
  const path = await api.resolveLocalMediaFile(url, "image", "first", async () => "/tmp/source");
  expect(api.peekVerifiedLocalChatImage(url, "second")).toBe(path);
  expect(await api.clearLocalMedia("image", "first")).toBe(0);
  expect(await h.open().lookupLocalMediaFile(url, "image", "second")).toBe(path);
  expect(api.peekLocalChatImage("/api/f/s3/photo.jpg?w=896", "second")).toBe("");
});

it("rejects a preview cache hit when its file was removed after index load", async () => {
  const h = recoveryHarness(null, {});
  const api = h.open();
  const url = "/api/f/s3/b/photo.jpg";
  const path = await api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/source");
  expect(api.peekVerifiedLocalChatImage(url, "chat")).toBe(path);
  h.files.delete(path);
  expect(api.peekVerifiedLocalChatImage(url, "chat")).toBe("");
  expect(api.peekLocalChatImage(url, "chat")).toBe("");
  expect(await api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/source")).not.toBe(path);
});

it("Android 头像小图独立持久化，普通图片和原图不被替换，小图损坏后回落原图", async () => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, "APP-ANDROID");
  const url = "/api/user/avatar/1/immutable";
  const source = "/tmp/nuwax-thumb-original.png";
  const thumb = "/tmp/nuwax-thumb-avatar-192.png";
  h.files.set(source, 1296411);
  h.files.set(thumb, 58000);
  const api = h.open();
  const full = await api.resolveLocalMediaFile(url, "avatar", "chat", async () => source);
  expect(api.peekLocalChatAvatar(url, "chat", true, 96 * 1024)).toBe(full);
  const small = await api.resolveLocalMediaFile(url, "avatar", "chat", async () => thumb, "chat-avatar-v1-192");
  expect(small).not.toBe(full);
  expect(small).toMatch(/\.png$/);
  const reopened = h.open();
  reopened.getLocalMediaSummary();
  expect(reopened.peekLocalChatAvatar(url, "chat")).toBe(small);
  expect(reopened.peekLocalChatImage(url, "chat")).toBe(full);
  expect(reopened.peekLocalChatAvatar(url, "chat", true)).toBe(full);
  expect(reopened.peekLocalChatAvatar(url + "-new", "chat")).toBe("");
  reopened.invalidateLocalMediaFile(url, "chat-avatar-v1-192");
  expect(reopened.peekLocalChatAvatar(url, "chat")).toBe(full);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("restores account-scoped avatars offline before opening the full media index on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const url = "/api/f/s3/b/a.jpg?w=192";
  const source = "/tmp/nuwax-thumb-avatar.jpg";
  h.files.set(source, 999);
  const api = h.open();
  const path = await api.resolveLocalMediaFile(url + "&ak=secret", "avatar", "", async () => source);
  expect(path).toMatch(/nuwax-cache-v1-/);
  expect([...h.settings.values()].join("")).not.toContain("secret");

  // 模拟进程重启：禁止任何身份请求、媒体目录枚举或全表读取。
  h.identity.user = "";
  const scan = vi.spyOn(h.fs, "readdirSync");
  const read = vi.spyOn(h.fs, "readFileSync");
  const stat = vi.spyOn(h.fs, "statSync");
  const cold = h.open();
  const rotated = url + "&ak=fresh";
  expect(cold.readLocalAvatarPaths([rotated, "/api/f/s3/b/new.jpg?w=192"], "")).toEqual(new Map([[rotated, path]]));
  expect(scan).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(stat).toHaveBeenCalledTimes(1);
  expect(cold.peekLocalChatAvatar(rotated, "chat")).toBe(path);
  expect(await cold.lookupLocalMediaFile(rotated, "avatar", "")).toBe(path);
  const download = vi.fn(async () => "/tmp/source");
  expect(await cold.resolveLocalMediaFile(rotated, "avatar", "chat", download)).toBe(path);
  expect(download).not.toHaveBeenCalled();
  expect(h.refreshIdentity).not.toHaveBeenCalled();
  expect(scan).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(cold.peekLocalChatAvatar(url.replace("192", "448"), "chat")).toBe("");
  expect(await cold.lookupLocalMediaFile(url, "image", "")).toBe("");
  expect(await cold.lookupLocalMediaFile(url, "avatar", "", "chat-avatar-v1-192")).toBe("");
  expect(cold.readLocalAvatarPaths([url], "bob").size).toBe(0);
  h.identity.session = "";
  expect(cold.peekLocalChatAvatar(url, "chat")).toBe("");
  expect(await cold.lookupLocalMediaFile(url, "avatar", "")).toBe("");
  h.identity.session = "session-b";
  expect(await cold.lookupLocalMediaFile(url, "avatar", "")).toBe("");
  expect(cold.readLocalAvatarPaths([url], "").size).toBe(0);
  h.identity.session = "session-a";
  h.identity.origin = "https://other.test";
  expect(cold.readLocalAvatarPaths([url], "").size).toBe(0);
  h.identity.origin = "https://app.test";
  h.files.delete(path);
  expect(await cold.lookupLocalMediaFile(url, "avatar", "")).toBe("");
  expect(cold.readLocalAvatarPaths([url], "").size).toBe(0);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("keeps a cold chat avatar when clearing its original conversation on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const url = "/api/user/avatar/42/v2";
  const source = "/tmp/nuwax-thumb-user.jpg";
  h.files.set(source, 512);
  const path = await h.open().resolveLocalMediaFile(url, "avatar", "first", async () => source);
  h.identity.user = "";
  const chat = h.open();
  expect(chat.peekLocalChatAvatar(url, "second")).toBe(path);
  h.identity.user = "alice";
  expect(await chat.clearLocalMedia("avatar", "first")).toBe(0);
  expect(h.open().peekLocalChatAvatar(url, "second")).toBe(path);
  h.identity.session = "session-relogin";
  h.identity.user = "";
  expect(chat.peekLocalChatAvatar(url, "second")).toBe("");
  h.identity.user = "alice";
  expect(await chat.lookupLocalMediaFile(url, "avatar", "second")).toBe(path);
  h.identity.user = "";
  expect(h.open().peekLocalChatAvatar(url, "second")).toBe(path);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("upgrades a previously cached avatar, then respects invalidation and clearing on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const url = "/api/user/avatar/12/v1";
  const source = "/tmp/nuwax-thumb-user.png";
  h.files.set(source, 512);
  const path = await h.open().resolveLocalMediaFile(url, "avatar", "", async () => source);
  h.settings.clear();
  h.identity.user = "";
  const stat = vi.spyOn(h.fs, "statSync");
  const scan = vi.spyOn(h.fs, "readdirSync");
  const migrated = h.open();
  expect(migrated.readLocalAvatarPaths([url], "alice").get(url)).toBe(path);
  expect(scan).not.toHaveBeenCalled();
  expect(stat).toHaveBeenCalledTimes(1);
  expect(h.open().readLocalAvatarPaths([url], "").get(url)).toBe(path);
  h.settings.clear();
  const openedFirst = h.open();
  openedFirst.getLocalMediaSummary();
  expect(openedFirst.readLocalAvatarPaths([url], "alice").get(url)).toBe(path);
  expect(h.open().peekLocalChatAvatar(url, "c")).toBe(path);
  h.identity.user = "alice";
  migrated.invalidateLocalMediaFile(url);
  expect(h.files.has(path)).toBe(true);
  expect(h.open().readLocalAvatarPaths([url], "").size).toBe(0);
  const updated = await migrated.resolveLocalMediaFile(url, "avatar", "", async () => source);
  expect(h.open().readLocalAvatarPaths([url], "").get(url)).toBe(updated);
  expect(await migrated.clearLocalMedia("avatar", "*")).toBe(0);
  expect(h.open().readLocalAvatarPaths([url], "").size).toBe(0);
});

it("creates a missing iOS cache directory when accessSync returns silently", async () => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, "APP-IOS");
  let created = false;
  h.fs.accessSync = () => {};
  h.fs.mkdirSync = () => { created = true; };
  const listEntries = h.fs.readdirSync;
  h.fs.readdirSync = (dir: string) => {
    if (dir === "/data") return created ? ["nuwax-media"] : [];
    if (!created) throw new Error("Missing cache directory");
    return listEntries(dir);
  };
  const api = h.open();
  const url = "/api/f/s3/b/first.jpg?w=448";
  const local = await api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/source");
  expect(local).toMatch(/^\/data\/nuwax-media\//);
  expect(h.open().getLocalMediaSummary().totalCount).toBe(1);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("reuses cached images after restart and recovers a missing file on %s", async (platform) => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const fetch = vi.fn(async () => "/tmp/source");
  const url = "/api/f/s3/b/photo.jpg?w=448&ak=first";
  const first = await h.open().resolveLocalMediaFile(url, "image", "group", fetch);
  const resumed = h.open();
  expect(await resumed.resolveLocalMediaFile("/api/f/s3/b/photo.jpg?ak=renewed&w=448", "image", "group", fetch)).toBe(first);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(resumed.getLocalMediaSummary()).toMatchObject({ available: true, totalCount: 1, totalBytes: 1024 });
  h.files.delete(first);
  // 模拟重启后的时钟。文件名由毫秒和进程内序号组成，不能依赖转译耗时跨过一毫秒。
  const reloaded = h.open({ now: () => Date.now() + 1000 });
  expect(reloaded.getLocalMediaSummary()).toMatchObject({ available: true, totalCount: 0, totalBytes: 0 });
  const replacement = await reloaded.resolveLocalMediaFile(url, "image", "group", fetch);
  expect(replacement).not.toBe(first);
  expect(replacement).toContain("nuwax-cache-v1-");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(reloaded.getLocalMediaSummary().totalCount).toBe(1);
});

it("repairs both colliding Android thumbnails even when restarted between replacements", async () => {
  const urls = ["a", "b", "c"].map(id => `/api/f/s3/${id}.jpg?w=448`);
  const sizes = [30319, 30319, 39748];
  const entries = urls.map((url, i) => ({
    key: `https://app.test|alice\n${url}`, kind: "image", path: `/data/nuwax-media/1-${i}.jpg`,
    bytes: sizes[i], storedAt: 1, uses: ["image|chat"], conversations: ["chat"],
  }));
  const h = recoveryHarness(JSON.stringify({ entries }), { "1-0.jpg": sizes[0], "1-1.jpg": sizes[1], "1-2.jpg": sizes[2] },
    () => "session", LocalMediaEntry, "APP-ANDROID");
  const sources = ["/tmp/nuwax-thumb-a.jpg", "/tmp/nuwax-thumb-b.jpg"];
  sources.forEach((path, i) => h.files.set(path, i == 0 ? 19273 : 30319));
  const fetch = vi.fn(async (i: number) => sources[i]);
  for (const i of [0, 1]) {
    const app = h.open();
    expect(await app.lookupLocalMediaFile(urls[i], "image", "chat")).toBe("");
    expect(app.peekLocalChatImage(urls[i], "chat")).toBe("");
    await app.resolveLocalMediaFile(urls[i], "image", "chat", () => fetch(i));
  }
  const app = h.open();
  for (const i of [0, 1]) {
    const path = await app.resolveLocalMediaFile(urls[i], "image", "chat", () => fetch(i));
    expect(h.files.get(path)).toBe(h.files.get(sources[i]));
    expect(app.peekLocalChatImage(urls[i], "chat")).toBe(path);
  }
  expect(await app.lookupLocalMediaFile(urls[2], "image", "chat")).toBe(entries[2].path);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("replaces mismatched Android avatar files and reuses the repaired cache after restart", async () => {
  const catUrl = "/api/user/avatar/1/cat";
  const rabbitUrl = "/api/user/avatar/2/rabbit";
  const entries = [catUrl, rabbitUrl].map((url, i) => ({
    key: `https://app.test|alice\n${url}`, kind: "avatar", path: `/data/nuwax-media/1-${i}.bin`,
    bytes: 3, storedAt: 1,
  }));
  const h = recoveryHarness(JSON.stringify({ entries }), { "1-0.bin": 3, "1-1.bin": 3 },
    () => "session", LocalMediaEntry, "APP-ANDROID");
  const cache = h.open();
  cache.getLocalMediaSummary(); // 迁移旧索引，但未修复串图。
  expect(h.open().readLocalAvatarPaths([catUrl, rabbitUrl], "alice").size).toBe(0);
  const images = new Map([
    [`https://app.test${catUrl}`, new Uint8Array([1, 2]).buffer],
    [`https://app.test${rabbitUrl}`, new Uint8Array([3, 4, 5]).buffer],
  ]);
  const request = vi.fn(({ url, success }: any) => {
    queueMicrotask(() => success({ statusCode: 200, data: images.get(url) }));
  });
  const downloadFile = vi.fn(({ fail }: any) => fail({ errMsg: "unexpected shared staging" }));
  let serial = 0;
  const api = loadUtsClass("utils/authProtectedFileUrl.uts", "({ fetchAuthProtectedFileDisplayUrl })", {
    uni: {
      env: { CACHE_PATH: "/tmp" }, getStorageSync: () => "", request, downloadFile,
      getFileSystemManager: () => ({
        ...h.fs,
        writeFile: ({ filePath, data, success }: any) => {
          h.files.set(filePath, data.byteLength);
          success({});
        },
      }),
    },
    UUID: { randomUUID: () => ++serial }, ACCESS_TOKEN: "token",
    getApiBaseUrl: () => "https://app.test", getImSessionStamp: () => "session",
    applyXClientTypeHeader: () => {}, localText: (key: string) => key,
    localMediaResourceKey, resolveLocalMediaFile: cache.resolveLocalMediaFile,
  }, "APP-ANDROID");
  const [cat, rabbit] = await Promise.all([
    api.fetchAuthProtectedFileDisplayUrl(catUrl, "avatar"),
    api.fetchAuthProtectedFileDisplayUrl(rabbitUrl, "avatar"),
  ]);
  expect(cat).not.toBe(rabbit);
  expect(h.files.get(cat)).toBe(2);
  expect(h.files.get(rabbit)).toBe(3);
  expect(request).toHaveBeenCalledTimes(2);
  expect(downloadFile).not.toHaveBeenCalled();
  const restarted = h.open();
  expect(restarted.readLocalAvatarPaths([catUrl, rabbitUrl], "alice")).toEqual(new Map([[catUrl, cat], [rabbitUrl, rabbit]]));
  expect(await restarted.lookupLocalMediaFile(catUrl, "avatar", "")).toBe(cat);
  expect(await restarted.lookupLocalMediaFile(rabbitUrl, "avatar", "")).toBe(rabbit);
});

it("groups unknown cache uses under Other and keeps the same file's known references when clearing", async () => {
  const entry = { key: "https://app.test|alice\n/api/f/s3/a", kind: "widget", path: "/data/nuwax-media/1-0.jpg",
    bytes: 20, storedAt: 1, conversations: ["chat"], uses: ["widget|chat", "future-kind|chat", "file|chat"] };
  const h = recoveryHarness(JSON.stringify({ entries: [entry] }), { "1-0.jpg": 20 });
  const app = h.open();
  expect(app.getLocalMediaSummary().groups.map((g: LocalMediaGroup) => [g.kind, g.count]).sort()).toEqual([["file", 1], ["other", 1]]);
  expect(await app.clearLocalMedia("other", "*")).toBe(0);
  expect(h.open().getLocalMediaSummary().groups.map((g: LocalMediaGroup) => g.kind)).toEqual(["file"]);
  expect(h.files.has(entry.path)).toBe(true);
});

it("persists metadata when native entry instances do not serialize their properties", async () => {
  class NativeEntry extends LocalMediaEntry { toJSON() { return {}; } }
  const h = recoveryHarness(null, {}, () => "session", NativeEntry);
  const url = "/api/f/s3/photo.jpg";
  const path = await h.open().resolveLocalMediaFile(url, "image", "group", async () => "/tmp/source");
  expect(path).toContain("nuwax-cache-v1-");
  expect(await h.open().lookupLocalMediaFile(url, "image", "group")).toBe(path);
});

it("recovers the known failed first Android index write without deleting unindexed files", async () => {
  const h = recoveryHarness(null, { "nuwax-cache-v1-5-5.jpg": 100 });
  const slot = (generation: number, payload: string) => {
    let a = 1, b = 0;
    for (const c of `2|${generation}|${payload}`) { a = (a + c.charCodeAt(0)) % 65521; b = (b + a) % 65521; }
    return JSON.stringify({ version: 2, generation, payload, checksum: `${a}:${b}` });
  };
  h.storage.set(h.dir + "index-v2-a.json", slot(3, '{"entries":[{}]}'));
  h.storage.set(h.dir + "index-v2-b.json", slot(2, '{"entries":[]}'));
  const api = h.open();
  const path = await api.resolveLocalMediaFile("/api/f/s3/new.jpg", "image", "g", async () => "/tmp/source");
  expect(path).toContain("nuwax-cache-v1-");
  expect(h.files.has(h.dir + "nuwax-cache-v1-5-5.jpg")).toBe(true);
  expect(await h.open().lookupLocalMediaFile("/api/f/s3/new.jpg", "image", "g")).toBe(path);
});

it("counts a shared file once, detaches one conversation, and removes it only after the last reference", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const url = "/api/f/s3/shared.jpg";
  const fetch = vi.fn(async () => "/tmp/source");
  const path = await api.resolveLocalMediaFile(url, "image", "a", fetch);
  expect(await api.resolveLocalMediaFile(url, "image", "b", fetch)).toBe(path);
  expect(api.getLocalMediaSummary()).toMatchObject({ available: true, totalCount: 1, totalBytes: 1024 });
  expect(api.getLocalMediaSummary().groups.map((g: any) => g.conversation).sort()).toEqual(["a", "b"]);
  expect(await api.clearLocalMedia("image", "a")).toBe(0);
  expect(h.files.has(path)).toBe(true);
  expect(api.getLocalMediaSummary().groups.map((g: any) => g.conversation)).toEqual(["b"]);
  expect(await api.lookupLocalMediaFile(url, "image", "b")).toBe(path);
  expect(await api.clearLocalMedia("image", "b")).toBe(0);
  expect(h.files.has(path)).toBe(false);
  expect(h.open().getLocalMediaSummary().totalCount).toBe(0);
});

it("does not clear another type or a download still in flight", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const url = "/api/f/s3/shared.jpg";
  const path = await api.resolveLocalMediaFile(url, "image", "a", async () => "/tmp/source");
  await api.lookupLocalMediaFile(url, "avatar", "b");
  expect(await api.clearLocalMedia("image", "*")).toBe(0);
  expect(h.files.has(path)).toBe(true);
  expect(api.getLocalMediaSummary().groups.map((g: any) => g.kind)).toEqual(["avatar"]);
  let finish!: (path: string) => void;
  const waiting = api.resolveLocalMediaFile("/api/f/s3/wait.jpg", "image", "a", () => new Promise(resolve => { finish = resolve; }));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(await api.clearLocalMedia("*", "*")).toBe(2);
  finish("/tmp/source");
  await waiting;
  expect(await api.clearLocalMedia("*", "*")).toBe(0);
  expect(api.getLocalMediaSummary().totalCount).toBe(0);
});

it("retains files when the index transaction fails", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const path = await api.resolveLocalMediaFile("/api/f/s3/protected.jpg", "image", "a", async () => "/tmp/source");
  h.fs.writeFileSync = () => { throw new Error("disk failure"); };
  expect(await api.clearLocalMedia("*", "*")).toBe(1);
  expect(h.files.has(path)).toBe(true);
});

it("keeps failed deletions visible and reports a partial clear", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const path = await api.resolveLocalMediaFile("/api/f/s3/protected.jpg", "image", "a", async () => "/tmp/source");
  h.fs.unlink = ({ fail }) => fail({});
  expect(await api.clearLocalMedia("*", "*")).toBe(3);
  expect(h.files.has(path)).toBe(true);
  expect(api.getLocalMediaSummary().totalBytes).toBe(1024);
  expect(h.open().getLocalMediaSummary().totalBytes).toBe(1024);
});

it("forgets a failed variant and fetches it again without deleting a mounted file", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const fetch = vi.fn(async () => "/tmp/source");
  const url = "/api/f/s3/b/a.jpg?w=448";
  const oldPath = await api.resolveLocalMediaFile(url, "image", "g", fetch);
  expect(await api.lookupLocalMediaFile(url, "image", "g")).toBe(oldPath);
  api.invalidateLocalMediaFile(url);
  expect(h.files.has(oldPath)).toBe(true);
  expect(await api.lookupLocalMediaFile(url, "image", "g")).toBe("");
  const replacement = await api.resolveLocalMediaFile(url, "image", "g", fetch);
  expect(replacement).not.toBe(oldPath);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(h.files.has(oldPath)).toBe(true);
  expect(await h.open().lookupLocalMediaFile(url, "image", "g")).toBe(replacement);
});

it("does not reuse a failed entry when invalidation cannot be committed", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const url = "/api/f/s3/b/a.jpg?w=448";
  const cached = await api.resolveLocalMediaFile(url, "image", "g", async () => "/tmp/source");
  h.fs.writeFileSync = () => { throw new Error("disk failure"); };
  api.invalidateLocalMediaFile(url);
  expect(await api.lookupLocalMediaFile(url, "image", "g")).toBe("");
  expect(await api.resolveLocalMediaFile(url, "image", "g", async () => "/tmp/source")).toBe("/tmp/source");
  expect(h.files.has(cached)).toBe(true);
});

it("does not share or commit an older download after the resource is invalidated", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  h.files.set("/tmp/old", 100);
  h.files.set("/tmp/new", 200);
  const api = h.open();
  const url = "/api/f/s3/b/a.jpg?w=448";
  let finishOld!: (path: string) => void;
  const oldFile = new Promise<string>((resolve) => { finishOld = resolve; });
  const fetch = vi.fn().mockImplementationOnce(() => oldFile).mockImplementationOnce(async () => "/tmp/new");
  const oldRequest = api.resolveLocalMediaFile(url, "image", "g", fetch);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(fetch).toHaveBeenCalledTimes(1);
  api.invalidateLocalMediaFile(url);
  const replacement = await api.resolveLocalMediaFile(url, "image", "g", fetch);
  finishOld("/tmp/old");
  expect(await oldRequest).toBe("");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(h.files.get(replacement)).toBe(200);
  expect(await api.lookupLocalMediaFile(url, "image", "g")).toBe(replacement);
});

it("writes an empty index before the first copy and recovers an interrupted copy on restart", async () => {
  const h = recoveryHarness(null, { "user-photo.jpg": 100 });
  let copiedPath = "";
  let indexAtCopy: string | undefined;
  let signalCopy!: () => void;
  const copyStarted = new Promise<void>((resolve) => { signalCopy = resolve; });
  h.fs.copyFile = ({ srcPath, destPath }: any) => {
    indexAtCopy = JSON.stringify(latestEntries(h.storage, h.dir));
    copiedPath = destPath;
    h.files.set(destPath, h.files.get(srcPath)!);
    signalCopy();
    // Simulate process death before the copy callback and index commit.
  };
  void h.open().resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  await copyStarted;
  expect(JSON.parse(indexAtCopy!)).toEqual({ entries: [] });
  expect(copiedPath).toContain("nuwax-cache-v1-");
  expect(h.files.has(copiedPath)).toBe(true);

  await h.open().lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "");
  expect(h.files.has(copiedPath)).toBe(false);
  expect(h.files.has(h.dir + "user-photo.jpg")).toBe(true);
  expect(latestEntries(h.storage, h.dir)).toEqual({ entries: [] });
});

it("reconciles only confirmed cache files and preserves unknown and legacy orphans", async () => {
  const now = Date.now();
  const entry = (name: string, key: string, storedAt: number) => ({ key, path: `/data/nuwax-media/${name}`, bytes: 20, storedAt, conversations: [], uses: [] });
  const entries = [entry("1-1.jpg", "", now), entry("2-2.jpg", "old", now - 6 * 3600000 - 1), entry("3-3.jpg", "fresh", now)];
  const h = recoveryHarness(JSON.stringify({ entries }), { "1-1.jpg": 20, "2-2.jpg": 20, "3-3.jpg": 20, "4-4.jpg": 20, "nuwax-cache-v1-5-5.jpg": 20, "user-photo.jpg": 20 });
  await h.open().lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "");
  expect([...h.files.keys()]).toEqual(expect.arrayContaining([h.dir + "3-3.jpg", h.dir + "4-4.jpg", h.dir + "user-photo.jpg"]));
  expect(h.files.has(h.dir + "1-1.jpg")).toBe(false);
  expect(h.files.has(h.dir + "2-2.jpg")).toBe(true);
  expect(h.files.has(h.dir + "nuwax-cache-v1-5-5.jpg")).toBe(false);
  expect(latestEntries(h.storage, h.dir).entries.map((e: any) => e.key)).toEqual(["old", "fresh"]);
});

it("starts a separate download when the same account has a new session", async () => {
  let stamp = "session-before-logout";
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {}, () => stamp);
  h.files.set("/tmp/old-session", 100);
  h.files.set("/tmp/new-session", 200);
  const api = h.open();
  let finishOld!: (path: string) => void;
  const oldDownload = new Promise<string>((resolve) => { finishOld = resolve; });
  const fetch = vi.fn()
    .mockImplementationOnce(() => oldDownload)
    .mockImplementationOnce(async () => "/tmp/new-session");
  const url = "/api/f/s3/b/a.jpg";

  const oldRequest = api.resolveLocalMediaFile(url, "image", "", fetch);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(fetch).toHaveBeenCalledTimes(1);
  stamp = "session-after-login";
  const newRequest = api.resolveLocalMediaFile(url, "image", "", fetch);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  finishOld("/tmp/old-session");
  const [oldResult, newResult] = await Promise.all([oldRequest, newRequest]);

  expect(fetch).toHaveBeenCalledTimes(2);
  expect(oldResult).toBe("");
  expect(newResult).not.toBe("");
  expect(newResult).not.toBe("/tmp/old-session");
  expect(h.files.get(newResult)).toBe(200);
});

it("reuses a cached file years later and after reopening the index", async () => {
  const clock = vi.spyOn(Date, "now");
  const start = 2000000000000;
  clock.mockReturnValue(start);
  try {
    const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
    const api = h.open();
    const fetch = vi.fn(async () => "/tmp/source");
    const url = "/api/f/s3/b/a.jpg";
    const cached = await api.resolveLocalMediaFile(url, "image", "", fetch);
    expect(cached).toContain("nuwax-cache-v1-");
    clock.mockReturnValue(start + 10 * 365 * 24 * 3600000);
    expect.soft(await api.lookupLocalMediaFile(url, "image", "")).toBe(cached);
    expect.soft(await h.open().lookupLocalMediaFile(url, "image", "")).toBe(cached);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it.each(["{broken", '{"entries":{}}', null])("does not delete or overwrite when the index is corrupt or missing", async (raw) => {
  const h = recoveryHarness(raw, { "nuwax-cache-v1-5-5.jpg": 100, "user-photo.jpg": 100 });
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect(h.files.has(h.dir + "nuwax-cache-v1-5-5.jpg")).toBe(true);
  expect(h.files.has(h.dir + "user-photo.jpg")).toBe(true);
  expect(h.storage.get(h.indexPath)).toBe(raw ?? undefined);
});

it("preserves a file that cannot be deleted and still caches another resource", async () => {
  const name = "nuwax-cache-v1-5-5.jpg";
  const h = recoveryHarness(JSON.stringify({ entries: [] }), { [name]: 256 * 1024 * 1024 });
  h.fs.unlinkSync = () => { throw new Error("denied"); };
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toContain("nuwax-cache-v1-");
  expect(h.files.has(h.dir + name)).toBe(true);
});

it("stops writing after an index commit fails", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  h.fs.writeFileSync = () => { throw new Error("denied"); };
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect(await api.resolveLocalMediaFile("/api/f/s3/b.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect([...h.files.keys()].filter((path) => path.startsWith(h.dir))).toEqual([]);
});

it("preserves unindexed legacy files while caching new resources", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), { "4-4.jpg": 256 * 1024 * 1024 });
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toContain("nuwax-cache-v1-");
  expect(h.files.has(h.dir + "4-4.jpg")).toBe(true);

  const fresh = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const cache = fresh.open();
  const active = await cache.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  expect(active).toContain("nuwax-cache-v1-");
  expect(await cache.lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "")).toBe(active);
  expect(fresh.files.has(active)).toBe(true);
});

it("loads and extends an index beyond the former item and byte limits", async () => {
  const files: Record<string, number> = {};
  const entries = Array.from({ length: 513 }, (_, i) => {
    const name = `nuwax-cache-v1-${i + 1}-1.jpg`;
    files[name] = 1024 * 1024;
    return { key: `https://app.test|alice\n/api/f/s3/b/${i}.jpg`, path: `/data/nuwax-media/${name}`,
      bytes: 1024 * 1024, storedAt: 1000, conversations: [], uses: [] };
  });
  const h = recoveryHarness(JSON.stringify({ entries }), files);
  const api = h.open();
  expect(await api.lookupLocalMediaFile("/api/f/s3/b/0.jpg", "image", "")).toBe(entries[0].path);
  const newPath = await api.resolveLocalMediaFile("/api/f/s3/b/new.jpg", "image", "", async () => "/tmp/source");
  expect(newPath).toContain("nuwax-cache-v1-");
  expect(await h.open().lookupLocalMediaFile("/api/f/s3/b/new.jpg", "image", "")).toBe(newPath);
  expect(latestEntries(h.storage, h.dir).entries).toHaveLength(514);
});

it("writes alternating slots even when rename cannot replace a destination", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  h.fs.renameSync = () => { throw new Error("target exists"); };
  const api = h.open();
  const first = await api.resolveLocalMediaFile("/api/f/s3/first.jpg", "image", "", async () => "/tmp/source");
  const second = await api.resolveLocalMediaFile("/api/f/s3/second.jpg", "image", "", async () => "/tmp/source");
  expect(first).toContain("nuwax-cache-v1-");
  expect(second).toContain("nuwax-cache-v1-");
  expect(latestEntries(h.storage, h.dir).entries).toHaveLength(2);
  expect(h.storage.has(h.dir + "index-v2-a.json")).toBe(true);
  expect(h.storage.has(h.dir + "index-v2-b.json")).toBe(true);
});

it("retains a valid legacy index and .new and never cleans ambiguous files", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), { "nuwax-cache-v1-5-5.jpg": 200, "user-photo.jpg": 100 });
  const legacyNew = '{"entries":[{"key":"candidate"}]}';
  h.storage.set(h.indexPath + ".new", legacyNew);
  const result = await h.open().resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  expect(result).toContain("nuwax-cache-v1-");
  expect(h.storage.get(h.indexPath)).toBe(JSON.stringify({ entries: [] }));
  expect(h.storage.get(h.indexPath + ".new")).toBe(legacyNew);
  expect(h.files.has(h.dir + "nuwax-cache-v1-5-5.jpg")).toBe(true);
  expect(h.files.has(h.dir + "user-photo.jpg")).toBe(true);
});

it("protects a pending legacy snapshot while cleaning unrelated invalidated cache", async () => {
  const now = Date.now();
  const entry = (name: string) => ({ key: name, path: `/data/nuwax-media/${name}`, bytes: 20,
    storedAt: now - 7 * 3600000, conversations: [], uses: [] });
  const protectedEntry = { ...entry("nuwax-cache-v1-5-5.jpg"), key: "" };
  const invalidEntry = { ...entry("nuwax-cache-v1-6-6.jpg"), key: "" };
  const h = recoveryHarness(JSON.stringify({ entries: [protectedEntry, invalidEntry] }),
    { "nuwax-cache-v1-5-5.jpg": 20, "nuwax-cache-v1-6-6.jpg": 20 });
  h.storage.set(h.indexPath + ".new", JSON.stringify({ entries: [protectedEntry] }));
  await h.open().lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "");
  expect(h.files.has(protectedEntry.path)).toBe(true);
  expect(h.files.has(invalidEntry.path)).toBe(false);
  expect(latestEntries(h.storage, h.dir).entries).toEqual([]);
});

it("uses the surviving slot but neither deletes nor writes when the other is corrupt", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const cached = await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  const aPath = h.dir + "index-v2-a.json";
  const bPath = h.dir + "index-v2-b.json";
  const a = JSON.parse(h.storage.get(aPath)!);
  const b = JSON.parse(h.storage.get(bPath)!);
  const newest = a.generation > b.generation ? aPath : bPath;
  h.storage.set(newest, '{"version":2');
  const before = new Map(h.storage);
  const result = await h.open().resolveLocalMediaFile("/api/f/s3/b.jpg", "image", "", async () => "/tmp/source");
  expect(result).toBe("/tmp/source");
  expect(h.files.has(cached)).toBe(true);
  expect(h.storage).toEqual(before);
});

it("does not delete anything when both slots are corrupt", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), { "nuwax-cache-v1-5-5.jpg": 100, "user-photo.jpg": 100 });
  h.storage.set(h.dir + "index-v2-a.json", "broken-a");
  h.storage.set(h.dir + "index-v2-b.json", "broken-b");
  expect(await h.open().lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "")).toBe("");
  expect(h.files.has(h.dir + "nuwax-cache-v1-5-5.jpg")).toBe(true);
  expect(h.files.has(h.dir + "user-photo.jpg")).toBe(true);
});

it("keeps the copied media when commit readback fails and recovers a complete slot", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  await api.lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "");
  const read = h.fs.readFileSync;
  const write = h.fs.writeFileSync;
  let failedPath = "";
  h.fs.writeFileSync = (path: string, value: string) => { write(path, value); failedPath = path; };
  h.fs.readFileSync = (path: string) => { if (path === failedPath) throw new Error("readback failed"); return read(path); };
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  const copied = [...h.files.keys()].find((path) => path.includes("nuwax-cache-v1-"));
  expect(copied).toBeDefined();
  expect(h.files.has(copied!)).toBe(true);
  h.fs.readFileSync = read;
  h.fs.writeFileSync = write;
  expect(await h.open().lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "")).toBe(copied);
});

it("keeps a file referenced only by the older slot when caching another file", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const cached = await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  const slots = [h.dir + "index-v2-a.json", h.dir + "index-v2-b.json"];
  const snapshots = slots.map((path) => ({ path, data: JSON.parse(h.storage.get(path)!) })).sort((a, b) => a.data.generation - b.data.generation);
  // Simulate an interrupted two-slot retirement: newer snapshot dropped the entry,
  // while the older valid snapshot still needs it for recovery.
  const olderPayload = snapshots[1].data.payload;
  const buildSlot = (generation: number, payload: string) => {
    const input = `2|${generation}|${payload}`;
    let a = 1; let b = 0;
    for (let i = 0; i < input.length; i++) { a = (a + input.charCodeAt(i)) % 65521; b = (b + a) % 65521; }
    return JSON.stringify({ version: 2, generation, payload, checksum: `${a}:${b}` });
  };
  h.storage.set(snapshots[0].path, buildSlot(10, olderPayload));
  h.storage.set(snapshots[1].path, buildSlot(11, JSON.stringify({ entries: [] })));
  h.files.set(cached, 256 * 1024 * 1024);
  const restarted = h.open();
  expect(await restarted.resolveLocalMediaFile("/api/f/s3/b.jpg", "image", "", async () => "/tmp/source")).toContain("nuwax-cache-v1-");
  expect(h.files.has(cached)).toBe(true);
});

it("does not overwrite a missing slot or clean possible newer files", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const api = h.open();
  const cached = await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  const a = h.dir + "index-v2-a.json";
  const b = h.dir + "index-v2-b.json";
  const latest = JSON.parse(h.storage.get(a)!).generation > JSON.parse(h.storage.get(b)!).generation ? a : b;
  h.storage.delete(latest);
  expect(await h.open().resolveLocalMediaFile("/api/f/s3/b.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect(h.storage.has(latest)).toBe(false);
  expect(h.files.has(cached)).toBe(true);
});

it("keeps the bounded Harmony copy separate across restart and clears both with the image", async () => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, "APP-HARMONY");
  const url = "/api/f/s3/b/tall.jpg?w=448";
  h.files.set("/tmp/tall.jpg", 12345);
  h.files.set("/tmp/limited.png", 1234);
  const api = h.open();
  const source = await api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/tall.jpg");
  const thumb = await api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/limited.png", "chat-thumb-v1-448");
  const next = h.open();
  expect(next.peekLocalChatImage(url, "chat", "chat-thumb-v1-448")).toBe("");
  expect(next.recentChatImageRequests("chat", 448, 3)).toEqual([]);
  expect(next.getLocalMediaSummary().totalBytes).toBe(13579);
  expect(next.recentChatImageRequests("chat", 448, 3)).toEqual([url]);
  expect(next.recentChatImageRequests("other", 448, 3)).toEqual([]);
  expect(next.recentChatImageRequests("chat", 192, 3)).toEqual([]);
  expect(thumb).not.toBe(source);
  expect(next.peekLocalChatImage(url + "&ak=renewed", "chat", "chat-thumb-v1-448")).toBe(thumb);
  expect(next.peekLocalChatImage(url, "chat")).toBe(source);
  expect(await next.clearLocalMedia("image", "chat")).toBe(0);
  expect(next.peekLocalChatImage(url, "chat", "chat-thumb-v1-448")).toBe("");
  expect(h.files.has(thumb)).toBe(false);
  expect(h.files.has(source)).toBe(false);
});

it("batches sequential video blocks and commits the idle tail", async () => {
  vi.setTimerTickMode("manual");
  const h = recoveryHarness(null, {});
  const api = h.open();
  api.getLocalMediaSummary();
  const write = vi.spyOn(h.fs, "writeFileSync");
  const video = "/api/f/s3/demo.mp4";
  const save = (n: number) => api.resolveLocalMediaFile(video, "video", "chat", async () => "/tmp/source", "video-block-v1-" + n);
  for (let i = 0; i < 17; i++) await save(i);
  expect(write).toHaveBeenCalledTimes(2);
  expect(await api.lookupLocalMediaFile(video, "video", "chat", "video-block-v1-16")).toMatch(/\.blk$/);
  await vi.advanceTimersByTimeAsync(8000);
  expect(write).toHaveBeenCalledTimes(3);
  expect(latestEntries(h.storage, h.dir).entries).toHaveLength(17);
  await save(18);
  const clearing = api.clearLocalMedia("video", "chat");
  await vi.advanceTimersByTimeAsync(10);
  expect(await clearing).toBe(0);
  await vi.advanceTimersByTimeAsync(9000);
  expect(await h.open().lookupLocalMediaFile(video, "video", "chat", "video-block-v1-18")).toBe("");
});

it("preserves committed media across an interrupted video batch and a failed flush", async () => {
  vi.setTimerTickMode("manual");
  const h = recoveryHarness(null, {});
  const api = h.open();
  const url = "/api/f/s3/demo.mp4";
  const load = async () => "/tmp/source";
  const saved = await api.resolveLocalMediaFile(url, "video", "chat", load, "video-block-v1-1");
  api.flushVideoBlockIndex();
  const tail = await api.resolveLocalMediaFile(url, "video", "chat", load, "video-block-v1-2");
  vi.spyOn(h.fs, "writeFileSync").mockImplementationOnce(() => { throw new Error("disk full"); });
  api.flushVideoBlockIndex();
  const restarted = h.open();
  expect(await restarted.lookupLocalMediaFile(url, "video", "chat", "video-block-v1-1")).toBe(saved);
  expect(await restarted.lookupLocalMediaFile(url, "video", "chat", "video-block-v1-2")).toBe("");
  expect(h.files.has(tail)).toBe(false);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("keeps the first bubble download, bounded copy and preview isolated on %s", async platform => {
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, platform);
  const api = h.open();
  const url = "/api/f/s3/b/tall.jpg?w=448";
  const download = vi.fn(async () => "/tmp/source");
  expect(api.peekLocalChatImage(url, "chat", "", true)).toBe("");
  const source = await api.resolveLocalMediaFile(url, "image", "chat", download);
  expect(api.peekLocalChatImage(url, "chat", "", true)).toBe(source);
  const resize = vi.fn((path: string, edge: number, done: (file: string) => void) => {
    expect([path, edge]).toEqual([source, 1152]);
    done("/tmp/limited.png");
  });
  const compressImage = vi.fn(({ src, compressedWidth, compressedHeight, success }) => {
    expect([src, compressedWidth, compressedHeight]).toEqual([source, 154, 1152]);
    success({ tempFilePath: "/tmp/limited.png" });
  });
  const cache = loadUtsClass("utils/im/chatTallImage.uts", "cacheTallChatImage", {
    ...api, CHAT_TALL_VARIANT: "chat-tall-v1-1152",
    buildImageThumbnail: resize, deleteImageThumbnail: (path: string) => h.files.delete(path),
    uni: { getFileSystemManager: () => h.fs, compressImage,
      getImageInfo: ({ success }) => success({ width: 448, height: 3360 }) },
  }, platform);
  h.files.set("/tmp/limited.png", 1234);
  expect(await cache(url, "chat", "/tmp/source")).toBe("");
  const limited = await cache(url, "chat", source);
  expect(limited).toMatch(/nuwax-cache-v1-.*\.png$/);
  expect(h.files.has("/tmp/limited.png")).toBe(false);
  expect(await cache(url, "chat", source)).toBe(limited);
  expect(platform === "APP-HARMONY" ? resize : compressImage).toHaveBeenCalledOnce();
  const next = h.open();
  next.getLocalMediaSummary();
  expect(next.peekLocalChatImage(url + "&ak=renewed", "chat", "", true)).toBe(limited);
  expect(next.peekVerifiedLocalChatImage(url, "chat")).toBe(source);
  expect(next.peekLocalChatImage(url.replace("448", "1280"), "chat", "", true)).toBe("");
  expect(await next.resolveLocalMediaFile(url, "image", "chat", download)).toBe(source);
  expect(download).toHaveBeenCalledOnce();
  h.files.delete(limited);
  const missing = h.open();
  missing.getLocalMediaSummary();
  expect(missing.peekLocalChatImage(url, "chat", "", true)).toBe(source);
});

it("Android 连续上翻时新图、封面和视频分块可立即复用，停稳后一次写入并能重启恢复", async () => {
  vi.setTimerTickMode("manual");
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, "APP-ANDROID");
  const api = h.open();
  api.getLocalMediaSummary();
  const write = vi.spyOn(h.fs, "writeFileSync");
  const video = "/api/f/s3/b/video.mp4";
  const image = "/api/f/s3/b/picture.jpg";
  const load = async () => "/tmp/source";
  api.noteLocalMediaScroll();
  const path = await api.resolveLocalMediaFile(image, "image", "chat", load);
  const cover = await api.resolveLocalMediaFile(video, "video", "chat", load, "video-cover-v1");
  api.rememberLocalVideoMetadata(video, "chat", cover, 9 / 16, 8);
  for (let i = 0; i < 9; i++) {
    await api.resolveLocalMediaFile(video, "video", "chat", load, "video-block-v1-" + i);
  }
  expect(await api.lookupLocalMediaFile(image, "image", "other")).toBe(path);
  expect(api.peekLocalVideoAspect(video, "chat")).toBe(9 / 16);
  await vi.advanceTimersByTimeAsync(250);
  api.noteLocalMediaScroll();
  await vi.advanceTimersByTimeAsync(299);
  expect(write).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2);
  expect(write).toHaveBeenCalledTimes(1);
  const next = h.open();
  expect(await next.lookupLocalMediaFile(image, "image", "other")).toBe(path);
  expect(next.peekLocalVideoAspect(video, "chat")).toBe(9 / 16);
  expect(await next.lookupLocalMediaFile(video, "video", "chat", "video-block-v1-8")).toMatch(/\.blk$/);
});

it("Android 滑动时视频分块满八秒也等停稳，显式关闭仍能立即提交", async () => {
  vi.setTimerTickMode("manual");
  const h = recoveryHarness(null, {}, () => "session", LocalMediaEntry, "APP-ANDROID");
  const api = h.open();
  api.getLocalMediaSummary();
  const write = vi.spyOn(h.fs, "writeFileSync");
  await api.resolveLocalMediaFile("/api/f/s3/b/v.mp4", "video", "chat", async () => "/tmp/source", "video-block-v1-0");
  await vi.advanceTimersByTimeAsync(7900);
  api.noteLocalMediaScroll();
  await vi.advanceTimersByTimeAsync(200);
  expect(write).not.toHaveBeenCalled();
  api.flushVideoBlockIndex();
  await vi.advanceTimersByTimeAsync(500);
  expect(write).toHaveBeenCalledTimes(1);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("大缓存分片清理让出事件循环，回收作废和中断文件，保护其他账号和用户文件 %s", async platform => {
  const files: Record<string, number> = {};
  const entries = Array.from({ length: 2049 }, (_, i) => {
    const name = "nuwax-cache-v1-10-" + i + ".blk";
    files[name] = 1024 * 1024;
    return { key: "https://app.test|" + (i === 2048 ? "bob" : "alice") + "\n/api/f/s3/movie.mp4\nvideo-block-v1-" + i,
      kind: "video", path: "/data/nuwax-media/" + name, bytes: files[name], storedAt: 1, uses: ["video|a"] };
  });
  const h = recoveryHarness(JSON.stringify({ entries }), files, () => "active", LocalMediaEntry, platform);
  const api = h.open();
  api.getLocalMediaSummary();
  api.invalidateLocalMediaFile("/api/f/s3/movie.mp4", "video-block-v1-0");
  h.files.set(h.dir + "nuwax-cache-v1-123-9.mp4", 600 * 1024 * 1024);
  h.files.set(h.dir + "saved.mp4", 42);
  h.files.set(h.dir + "42-1.mp4", 99);
  const syncDelete = vi.spyOn(h.fs, "unlinkSync");
  const unlink = h.fs.unlink;
  let count = 0, duringDelete = -1;
  h.fs.unlink = opts => {
    if (++count === 1) setTimeout(() => { duringDelete = count; }, 0);
    unlink(opts);
  };
  const clear = api.clearLocalMedia("*", "*");
  expect(count).toBe(0);
  expect(await api.clearLocalMedia("*", "*")).toBe(2);
  expect(await clear).toBe(0);
  expect(duringDelete).toBeGreaterThan(0);
  expect(duringDelete).toBeLessThanOrEqual(16);
  expect(syncDelete).not.toHaveBeenCalled();
  expect([...h.files.keys()].filter(p => p.startsWith(h.dir))).toEqual([entries[2048].path, h.dir + "saved.mp4", h.dir + "42-1.mp4"]);
  expect(api.getLocalMediaSummary().totalCount).toBe(0);
  h.identity.user = "bob";
  expect(h.open().getLocalMediaSummary().totalCount).toBe(1);
});

it("清理确认后换号或同账号重登，旧任务不会继续删除或覆盖新缓存", async () => {
  let stamp = "a";
  const h = recoveryHarness(null, {}, () => stamp);
  const api = h.open();
  const load = (name: string) => api.resolveLocalMediaFile("/api/f/s3/" + name, "image", "chat", async () => "/tmp/source");
  const first = await load("one.jpg");
  for (let i = 0; i < 3; i++) await load("batch-" + i + ".jpg");
  const second = await load("two.jpg");
  const cancelled = api.clearLocalMedia("*", "*");
  stamp = "a-2";
  expect(await cancelled).toBe(1);
  expect(h.files.has(first) && h.files.has(second)).toBe(true);
  let resume!: () => void;
  const unlink = h.fs.unlink;
  const started = new Promise<void>(resolve => {
    h.fs.unlink = opts => {
      if (opts.filePath !== first) { unlink(opts); return; }
      resume = () => unlink(opts); resolve();
    };
  });
  const clear = api.clearLocalMedia("*", "*");
  await started;
  stamp = h.identity.user = "bob";
  const other = await load("two.jpg");
  resume();
  expect(await clear).toBe(3);
  expect(h.files.has(first)).toBe(false);
  expect(h.files.has(second)).toBe(true);
  expect(await h.open().lookupLocalMediaFile("/api/f/s3/two.jpg", "image", "chat")).toBe(other);
  stamp = h.identity.user = "alice";
  expect(await h.open().lookupLocalMediaFile("/api/f/s3/two.jpg", "image", "chat")).toBe(second);
});

it("清理期间重新下载的同名资源不被失败回滚覆盖，残留可再次清理", async () => {
  const h = recoveryHarness(null, {});
  const api = h.open();
  const url = "/api/f/s3/old.jpg";
  const load = () => api.resolveLocalMediaFile(url, "image", "chat", async () => "/tmp/source");
  const old = await load();
  const unlink = h.fs.unlink;
  let fail!: () => void;
  const started = new Promise<void>(resolve => {
    h.fs.unlink = opts => { fail = () => opts.fail({}); resolve(); };
  });
  const cleanup = api.clearLocalMedia("*", "*");
  await started;
  const fresh = await load();
  fail();
  expect(await cleanup).toBe(3);
  expect(fresh).not.toBe(old);
  expect(await api.lookupLocalMediaFile(url, "image", "chat")).toBe(fresh);
  h.fs.unlink = unlink;
  expect(await api.clearLocalMedia("*", "*")).toBe(0);
  expect(h.files.has(old) || h.files.has(fresh)).toBe(false);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("大索引只清目标会话，分片写入后双槽可重启，保留跨批共享引用 %s", async platform => {
  const files: Record<string, number> = {};
  const entries = Array.from({ length: 390 }, (_, i) => {
    const name = "nuwax-cache-v1-20-" + i + ".jpg";
    files[name] = 4096;
    return { key: "https://app.test|alice\n/api/f/s3/" + i + ".jpg", kind: "image",
      path: "/data/nuwax-media/" + name, bytes: files[name], storedAt: 1,
      uses: i === 0 ? ["image|a"] : ["image|a", 'image|b"组'], imageWidth: 81, imageHeight: 123 };
  });
  const h = recoveryHarness(JSON.stringify({ entries }), files, () => "active", LocalMediaEntry, platform);
  const api = h.open();
  expect(await api.clearLocalMedia("image", "a")).toBe(0);
  expect(h.files.has(entries[0].path)).toBe(false);
  const reopened = h.open();
  expect(reopened.getLocalMediaSummary().groups).toMatchObject([{ conversation: 'b"组', count: 389 }]);
  expect(reopened.peekLocalChatImageSize("/api/f/s3/389.jpg")).toEqual([81, 123]);
  expect(await reopened.clearLocalMedia("*", "*")).toBe(0);
  expect(h.open().getLocalMediaSummary().totalCount).toBe(0);
});

it("扫描时新增共享引用使旧计划失效，重试只解除目标会话", async () => {
  const h = recoveryHarness(null, {});
  const api = h.open();
  const url = "/api/f/s3/a.jpg";
  const path = await api.resolveLocalMediaFile(url, "image", "first", async () => "/tmp/source");
  const read = h.fs.readdir;
  h.fs.readdir = opts => {
    api.peekLocalChatImage(url, "second");
    read(opts);
  };
  expect(await api.clearLocalMedia("*", "*")).toBe(2);
  expect(await api.clearLocalMedia("image", "first")).toBe(0);
  expect(h.files.has(path)).toBe(true);
  expect(api.getLocalMediaSummary().groups.map((g: LocalMediaGroup) => g.conversation)).toEqual(["second"]);
});

it("只剩下清理失败的中断副本仍可重试，已从磁盘消失的缓存不再反复报错", async () => {
  const h = recoveryHarness(null, {});
  const api = h.open();
  const path = await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "chat", async () => "/tmp/source");
  h.files.delete(path);
  expect(await api.clearLocalMedia("*", "*")).toBe(0);
  expect(api.getLocalMediaSummary().totalCount).toBe(0);
  const orphan = h.dir + "nuwax-cache-v1-1000-22.blk";
  h.files.set(orphan, 4096);
  const unlink = h.fs.unlink;
  h.fs.unlink = opts => opts.fail({});
  expect(await api.clearLocalMedia("*", "*")).toBe(3);
  expect(h.files.has(orphan)).toBe(true);
  h.fs.unlink = unlink;
  expect(await api.clearLocalMedia("*", "*")).toBe(0);
  expect(h.files.has(orphan)).toBe(false);
});
