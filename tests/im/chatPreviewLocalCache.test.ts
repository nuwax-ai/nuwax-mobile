import { setImmediate as flushPromises } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";

function setup(platform: string) {
  let stamp = "alice";
  let current = true;
  const origin = "/api/f/s3/original.jpg";
  const thumbnail = origin + "?w=448";
  const row = Object.assign(new ImMsgRow(), { msgType: "image", imageUrl: thumbnail });
  const entries = new Map<string, string>();
  const download = vi.fn(async () => "/tmp/original.jpg");
  const nativeDownload = vi.fn((url: string, ok: (path: string) => void) => { void download(url).then(ok); });
  const cache = vi.fn(async (url: string, kind: string, conversation: string, fetch: () => Promise<string>) => {
    const key = `${stamp}|${url}`;
    if (entries.has(key)) return entries.get(key)!;
    const path = await fetch();
    if (path) entries.set(key, path);
    return path;
  });
  const lookup = vi.fn(async (url: string, _kind: string, _conversation: string) => entries.get(`${stamp}|${url}`) ?? "");
  const sign = vi.fn(async (url: string) => `signed:${url}`);
  const preview = vi.fn();
  const native = vi.fn(() => true);
  const displayed = vi.fn();
  const save = vi.fn(async () => {});
  const favorite = vi.fn(async () => {});
  const uni = { getSystemInfoSync: () => ({ windowWidth: 400, pixelRatio: 3 }), getFileSystemManager: () => ({ statSync: () => [{ stats: { size: 10 } }] }), showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn(), showActionSheet: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    peekLocalChatImage: (url: string) => entries.get(`${stamp}|${url}`) ?? "",
    ref: (value: unknown) => ({ value }), uni, t: (key: string) => key,
    isRemoteSvgUrl: () => false, isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    getImSessionStamp: () => stamp, getLocalMediaCacheRevision: () => 0, resolveLocalMediaFile: cache, lookupLocalMediaFile: lookup, peekVerifiedLocalChatImage: (url: string) => entries.get(`${stamp}|${url}`) ?? "", IMAGE_CHAT_WIDTH: 448, imageWidthVariant: (url: string, width: number) => url.startsWith("/api/f/s3/") ? `${url}?w=${width}` : url, fetchAuthProtectedFileAkUrl: sign,
    downloadAuthProtectedFileToTemp: download, downloadPreviewImageToTemp: nativeDownload,
    previewImageCompat: preview, openNativeImageViewer: native, savePreviewImageToAlbumInApp: save, favoriteResource: favorite,
  }, platform);
  const convId = { value: "conversation" };
  const view = new Preview({
    session: { convId, isChatCurrent: () => current, isChatActive: () => current },
    timeline: { messages: { value: [row] } }, media: { chatMediaOrigins: new Map([[thumbnail, origin]]), onChatPreviewDisplayed: displayed },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false }, messageActions: { multiGuard: () => false },
  });
  return { row, view, origin, entries, cache, lookup, sign, download, nativeDownload, preview, native, displayed, save, favorite, uni, switchAccount: () => { stamp = "bob"; }, leave: () => { convId.value = "other"; } };
}

it("Android 相邻页预取不更新气泡，展示后复用缓存并收录原生直接命中的文件", async () => {
  const s = setup("APP-ANDROID");
  s.view.handleImageMsgTap(s.row);
  const fetch = s.native.mock.calls[0][6] as any;
  const show = s.native.mock.calls[0][8] as any;
  const other = "/api/f/s3/neighbour.jpg";
  const ready = vi.fn();
  fetch(other, ready, vi.fn());
  await flushPromises();
  expect(ready).toHaveBeenCalledOnce();
  expect(s.displayed).not.toHaveBeenCalled();
  show(s.origin, "/cache/fresco");
  await flushPromises();
  expect(s.displayed).toHaveBeenCalledWith(s.origin, s.origin, "/cache/fresco");
  expect(s.entries.get(`alice|${s.origin}`)).toBe("/cache/fresco");
  show(other, "/cache/viewer-copy");
  await flushPromises();
  expect(s.displayed).toHaveBeenCalledWith(other, other, "/tmp/original.jpg");
  expect(s.nativeDownload).toHaveBeenCalledOnce();
  s.switchAccount();
  show(s.origin, "/cache/old");
  expect(s.entries.has(`bob|${s.origin}`)).toBe(false);
  expect(s.displayed).toHaveBeenCalledTimes(2);
});

it.each(["gif", "jpg"])("Android 系统预览只缓存点开的 %s，成功打开才更新气泡，保留收藏原址", async extension => {
  const s = setup("APP-ANDROID");
  s.native.mockReturnValue(false);
  const url = "/api/f/s3/selected." + extension;
  const selected = Object.assign(new ImMsgRow(), { msgType: "image", imageUrl: url });
  s.view.view.timeline.messages.value.push(selected);
  s.view.handleImageMsgTap(selected);
  await flushPromises();
  expect(s.preview).toHaveBeenCalledOnce();
  const [urls, current, , originals, opened] = s.preview.mock.calls[0];
  expect(urls).toEqual([s.origin, "/tmp/original.jpg"]);
  expect(current).toBe("/tmp/original.jpg");
  expect(originals).toEqual([s.origin, url]);
  expect(s.displayed).not.toHaveBeenCalled();
  opened();
  expect(s.displayed).toHaveBeenCalledExactlyOnceWith(url, url, current);
  s.view.handleImageMsgTap(selected);
  await flushPromises();
  expect(s.preview).toHaveBeenCalledTimes(2);
  expect(s.nativeDownload).toHaveBeenCalledOnce();
});

it("uses the Android original cache without changing native viewer or local files", async () => {
  const s = setup("APP-ANDROID");
  const attachment = Object.assign(new ImMsgAtt(), { url: "/api/f/s3/b.png?ak=y&w=448" });
  s.view.view.timeline.messages.value.push(Object.assign(new ImMsgRow(), { msgType: "text", imageAtts: [attachment] }));
  s.view.view.media.chatMediaOrigins.set(attachment.url, "/api/f/s3/b.png");
  s.view.handleImageMsgTap(s.row);
  expect(s.native.mock.calls[0][0]).toEqual([s.origin, "/api/f/s3/b.png"]);
  const fetch = s.native.mock.calls[0][6] as (url: string, ok: (path: string) => void, fail: (message: string) => void) => void;
  const ok = vi.fn(); const fail = vi.fn();
  fetch(s.origin, ok, fail);
  await flushPromises();
  expect(ok).toHaveBeenCalledTimes(1);
  fetch(s.origin, ok, fail);
  await flushPromises();
  expect(ok).toHaveBeenCalledTimes(2);
  expect(s.nativeDownload).toHaveBeenCalledTimes(1);
  expect(s.cache).toHaveBeenCalledWith(s.origin, "image", "conversation", expect.any(Function));
  fetch("/storage/user/photo.jpg", ok, fail);
  expect(ok).toHaveBeenLastCalledWith("/storage/user/photo.jpg");
  s.switchAccount();
  fetch(s.origin, ok, fail);
  expect(fail).toHaveBeenCalled();
  expect(s.nativeDownload).toHaveBeenCalledTimes(1);
});

it("does not deliver an Android download after the account changes", async () => {
  const s = setup("APP-ANDROID");
  let finish!: (path: string) => void;
  s.download.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  s.view.handleImageMsgTap(s.row);
  const fetch = s.native.mock.calls[0][6] as any;
  const ok = vi.fn(); const fail = vi.fn();
  fetch(s.origin, ok, fail);
  s.switchAccount(); finish("/tmp/old.jpg");
  await flushPromises();
  expect(fail).toHaveBeenCalledOnce();
  expect(ok).not.toHaveBeenCalled();
});

it.each(["APP-HARMONY", "APP-IOS"])("shows the cached bubble immediately and upgrades to a distinct preview width on %s", async (platform) => {
  const s = setup(platform);
  s.entries.set(`alice|${s.origin}?w=448`, "/cache/bubble.jpg");
  let finish!: (path: string) => void;
  s.download.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  s.view.handleImageMsgTap(s.row);
  expect(s.view.harmonyPreviewVisible.value).toBe(true);
  expect(s.view.harmonyPreviewBase.value).toBe("/cache/bubble.jpg");
  expect(s.uni.showLoading).not.toHaveBeenCalled();
  expect(s.preview).not.toHaveBeenCalled();
  expect(s.download).toHaveBeenCalledWith(`${s.origin}?w=1280`);
  s.view.onHarmonyPreviewDisplayed("/cache/bubble.jpg");
  expect(s.displayed).not.toHaveBeenCalled();
  finish("/cache/preview.jpg");
  await flushPromises();
  expect(s.view.harmonyPreviewUpgrade.value).toBe("/cache/preview.jpg");
  expect(s.view.harmonyPreviewBase.value).toBe("/cache/bubble.jpg");
  s.view.onHarmonyPreviewDisplayed("/cache/bubble.jpg");
  expect(s.displayed).not.toHaveBeenCalled();
  s.view.onHarmonyPreviewDisplayed("/cache/preview.jpg");
  expect(s.displayed).toHaveBeenCalledWith(s.origin, `${s.origin}?w=1280`, "/cache/preview.jpg");
  s.view.closeHarmonyPreview();
  s.view.handleImageMsgTap(s.row);
  expect(s.view.harmonyPreviewBase.value).toBe("/cache/preview.jpg");
  expect(s.download).toHaveBeenCalledTimes(1);
});

it.each(["APP-HARMONY", "APP-IOS"])("uses the cached original immediately even if another gallery image is missing on %s", (platform) => {
  const s = setup(platform);
  s.entries.set(`alice|${s.origin}`, "/cache/original.jpg");
  const other = Object.assign(new ImMsgRow(), { msgType: "image", imageUrl: "/api/f/s3/other.jpg" });
  s.view.view.timeline.messages.value.push(other);
  s.view.handleImageMsgTap(s.row);
  expect(s.view.harmonyPreviewBase.value).toBe("/cache/original.jpg");
  s.view.onHarmonyPreviewDisplayed("/cache/original.jpg");
  expect(s.displayed).toHaveBeenCalledWith(s.origin, s.origin, "/cache/original.jpg");
  expect(s.view.harmonyPreviewCount.value).toBe(2);
  expect(s.download).not.toHaveBeenCalled();
  expect(s.uni.showLoading).not.toHaveBeenCalled();
});

it.each(["account", "conversation", "close", "change image"])("does not show a stale result after %s", async (change) => {
  const s = setup("APP-HARMONY");
  const other = Object.assign(new ImMsgRow(), { msgType: "image", imageUrl: "/local/other.jpg" });
  s.view.view.timeline.messages.value.push(other);
  let finish!: (path: string) => void;
  s.download.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  s.view.handleImageMsgTap(s.row);
  if (change === "account") s.switchAccount();
  if (change === "conversation") s.leave();
  if (change === "close") s.view.closeHarmonyPreview();
  if (change === "change image") s.view.showHarmonyPreviewImage(1);
  finish("/cache/stale.jpg");
  await flushPromises();
  expect(s.view.harmonyPreviewUpgrade.value).toBe("");
  s.view.onHarmonyPreviewDisplayed("/cache/stale.jpg");
  expect(s.displayed).not.toHaveBeenCalled();
  if (change === "change image") expect(s.view.harmonyPreviewBase.value).toBe("/local/other.jpg");
});

it("loads the original on zoom and never replaces it with a late preview", async () => {
  const s = setup("APP-HARMONY");
  s.entries.set(`alice|${s.origin}?w=448`, "/cache/bubble.jpg");
  let finishPreview!: (path: string) => void;
  let finishOriginal!: (path: string) => void;
  s.download.mockImplementationOnce(() => new Promise((resolve) => { finishPreview = resolve; }));
  s.download.mockImplementationOnce(() => new Promise((resolve) => { finishOriginal = resolve; }));
  s.view.handleImageMsgTap(s.row);
  s.view.loadHarmonyPreviewOriginal();
  expect(s.download).toHaveBeenLastCalledWith(s.origin);
  finishOriginal("/cache/original.jpg");
  await flushPromises();
  expect(s.view.harmonyPreviewUpgrade.value).toBe("/cache/original.jpg");
  finishPreview("/cache/preview.jpg");
  await flushPromises();
  expect(s.view.harmonyPreviewUpgrade.value).toBe("/cache/original.jpg");
  s.view.onHarmonyPreviewDisplayed("/cache/preview.jpg");
  s.view.onHarmonyPreviewDisplayed("/cache/original.jpg");
  expect(s.displayed).toHaveBeenCalledExactlyOnceWith(s.origin, s.origin, "/cache/original.jpg");
});

it("runs Harmony preview actions on the original image through the in-page menu", () => {
  const s = setup("APP-HARMONY");
  s.entries.set(`alice|${s.origin}?w=448`, "/cache/bubble.jpg");
  s.view.handleImageMsgTap(s.row);
  s.view.openHarmonyPreviewActions();
  expect(s.view.harmonyPreviewActionsVisible.value).toBe(true);
  expect(s.uni.showActionSheet).not.toHaveBeenCalled();
  expect(s.view.harmonyPreviewBase.value).toBe("/cache/bubble.jpg");
  s.view.selectHarmonyPreviewAction(0);
  expect(s.save).toHaveBeenCalledWith(s.origin);
  expect(s.view.harmonyPreviewActionsVisible.value).toBe(false);
  s.view.openHarmonyPreviewActions();
  s.view.selectHarmonyPreviewAction(1);
  expect(s.favorite).toHaveBeenCalledWith(s.origin, "", "image");
  expect(s.view.harmonyPreviewVisible.value).toBe(true);
});

it.each(["dismiss", "change image", "change account"])("ignores a Harmony preview action after %s", (change) => {
  const s = setup("APP-HARMONY");
  s.entries.set(`alice|${s.origin}`, "/cache/original.jpg");
  s.view.view.timeline.messages.value.push(Object.assign(new ImMsgRow(), { msgType: "image", imageUrl: "/local/other.jpg" }));
  s.view.handleImageMsgTap(s.row);
  s.view.openHarmonyPreviewActions();
  if (change === "dismiss") expect(s.view.dismissHarmonyPreviewActions()).toBe(true);
  if (change === "change image") s.view.showHarmonyPreviewImage(1);
  if (change === "change account") s.switchAccount();
  s.view.selectHarmonyPreviewAction(0);
  expect(s.save).not.toHaveBeenCalled();
  expect(s.view.harmonyPreviewActionsVisible.value).toBe(false);
  expect(s.view.harmonyPreviewVisible.value).toBe(true);
});

it("uses the native action sheet on iOS and ignores a save after changing account", () => {
  const s = setup("APP-IOS");
  s.entries.set(`alice|${s.origin}`, "/cache/original.jpg");
  s.view.handleImageMsgTap(s.row);
  s.view.openHarmonyPreviewActions();
  const callback = s.uni.showActionSheet.mock.calls[0][0].success;
  callback({ tapIndex: 0 });
  expect(s.save).toHaveBeenCalledWith(s.origin);
  s.switchAccount();
  callback({ tapIndex: 0 });
  expect(s.save).toHaveBeenCalledTimes(1);
});

it.each(["APP-HARMONY", "APP-IOS"])("retains an already displayed preview without a persistent index on %s", async (platform) => {
  const s = setup(platform);
  s.view.handleImageMsgTap(s.row);
  await flushPromises();
  expect(s.view.harmonyPreviewUpgrade.value).toBe("/tmp/original.jpg");
  s.entries.clear(); // Simulate an unavailable or read-only persistent index.
  const other = Object.assign(new ImMsgRow(), { msgType: "image", imageUrl: "/local/other.jpg" });
  s.view.view.timeline.messages.value.push(other);
  s.view.handleImageMsgTap(other);
  s.view.showHarmonyPreviewImage(0);
  expect(s.view.harmonyPreviewBase.value).toBe("/tmp/original.jpg");
  expect(s.download).toHaveBeenCalledTimes(1);
});
