import { expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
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
  const uni = { showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn(), showActionSheet: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), uni, t: (key: string) => key,
    isRemoteSvgUrl: () => false, isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    getImSessionStamp: () => stamp, resolveLocalMediaFile: cache, lookupLocalMediaFile: lookup, IMAGE_CHAT_WIDTH: 448, imageWidthVariant: (url: string) => url + "?w=448", peekVerifiedLocalChatImage: () => "", fetchAuthProtectedFileAkUrl: sign,
    downloadAuthProtectedFileToTemp: download, downloadPreviewImageToTemp: nativeDownload,
    previewImageCompat: preview, openNativeImageViewer: native,
  }, platform);
  const convId = { value: "conversation" };
  const view = new Preview({
    session: { convId, isChatCurrent: () => current },
    timeline: { messages: { value: [row] } }, media: { chatMediaOrigins: new Map([[thumbnail, origin]]) },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false }, messageActions: { multiGuard: () => false },
  });
  return { row, view, origin, entries, cache, lookup, sign, download, nativeDownload, preview, native, uni, switchAccount: () => { stamp = "bob"; }, leave: () => { convId.value = "other"; } };
}

it("uses the original identity for Harmony cache hits and retries failures", async () => {
  const s = setup("APP-HARMONY");
  s.download.mockRejectedValueOnce(new Error("expired"));
  s.view.handleImageMsgTap(s.row);
  await vi.waitFor(() => expect(s.uni.showToast).toHaveBeenCalledOnce());
  s.view.handleImageMsgTap(s.row);
  await vi.waitFor(() => expect(s.preview).toHaveBeenCalledTimes(1));
  s.view.handleImageMsgTap(s.row);
  await vi.waitFor(() => expect(s.preview).toHaveBeenCalledTimes(2));
  expect(s.download).toHaveBeenCalledTimes(2);
  expect(s.cache.mock.calls.map((call) => call.slice(0, 3))).toEqual(Array(3).fill([s.origin, "image", "conversation"]));
  expect(s.preview).toHaveBeenLastCalledWith(["/tmp/original.jpg"], "/tmp/original.jpg");
});

it.each(["account", "conversation"])("does not show a Harmony result after %s changes", async (change) => {
  const s = setup("APP-HARMONY");
  let finish!: (path: string) => void;
  s.download.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  s.view.handleImageMsgTap(s.row);
  if (change === "account") s.switchAccount(); else s.leave();
  finish("/tmp/old-account.jpg");
  await vi.waitFor(() => expect(s.uni.hideLoading).toHaveBeenCalledOnce());
  expect(s.preview).not.toHaveBeenCalled();
});

it("uses the Android original cache without changing native viewer or local files", async () => {
  const s = setup("APP-ANDROID");
  s.view.handleImageMsgTap(s.row);
  expect(s.native.mock.calls[0][0]).toEqual([s.origin]);
  const fetch = s.native.mock.calls[0][6] as (url: string, ok: (path: string) => void, fail: (message: string) => void) => void;
  const ok = vi.fn(); const fail = vi.fn();
  fetch(s.origin, ok, fail);
  await vi.waitFor(() => expect(ok).toHaveBeenCalledTimes(1));
  fetch(s.origin, ok, fail);
  await vi.waitFor(() => expect(ok).toHaveBeenCalledTimes(2));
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
  await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce());
  expect(ok).not.toHaveBeenCalled();
});

function imageRow(url: string): ImMsgRow {
  return Object.assign(new ImMsgRow(), { msgType: "image", imageUrl: url });
}

it("reuses cached Harmony gallery originals and keeps order when misses finish out of order", async () => {
  const s = setup("APP-HARMONY");
  const before = "/api/f/s3/before.jpg";
  const after = "/api/f/s3/after.jpg";
  const failed = "/api/f/s3/failed.jpg";
  const external = "https://example.org/external.jpg";
  s.entries.set(`alice|${before}`, "/cache/before.jpg");
  const beforeThumbnail = `${before}?w=448`;
  s.view.view.media.chatMediaOrigins.set(beforeThumbnail, before);
  let finishAfter!: (value: string) => void;
  s.sign.mockImplementation((url: string) => {
    if (url === failed) return Promise.reject(new Error("expired"));
    if (url === after) return new Promise<string>((resolve) => { finishAfter = resolve; });
    return Promise.resolve(`signed:${url}`);
  });
  s.view.view.timeline.messages.value = [imageRow(beforeThumbnail), s.row, imageRow(after), imageRow(failed), imageRow(external)];
  s.view.handleImageMsgTap(s.row);
  await vi.waitFor(() => expect(s.sign).toHaveBeenCalledWith(after));
  await vi.waitFor(() => expect(s.sign).toHaveBeenCalledWith(failed));
  expect(s.preview).not.toHaveBeenCalled();
  finishAfter("signed:after");
  await vi.waitFor(() => expect(s.preview).toHaveBeenCalledOnce());
  expect(s.lookup).toHaveBeenCalledWith(before, "image", "conversation");
  expect(s.lookup).toHaveBeenCalledWith(after, "image", "conversation");
  expect(s.lookup).not.toHaveBeenCalledWith(external, expect.anything(), expect.anything());
  expect(s.sign).not.toHaveBeenCalledWith(before);
  expect(s.download).toHaveBeenCalledTimes(1);
  expect(s.preview).toHaveBeenCalledWith(["/cache/before.jpg", "/tmp/original.jpg", "signed:after", external], "/tmp/original.jpg");
});

it("uses the existing signed URL when a Harmony gallery cache lookup fails", async () => {
  const s = setup("APP-HARMONY");
  const other = "/api/f/s3/other.jpg";
  s.lookup.mockRejectedValueOnce(new Error("lookup failed"));
  s.view.view.timeline.messages.value = [s.row, imageRow(other)];
  s.view.handleImageMsgTap(s.row);
  await vi.waitFor(() => expect(s.preview).toHaveBeenCalledOnce());
  expect(s.sign).toHaveBeenCalledWith(other);
  expect(s.preview).toHaveBeenCalledWith(["/tmp/original.jpg", `signed:${other}`], "/tmp/original.jpg");
});

it.each(["account", "conversation", "new preview"])("does not sign or show a stale Harmony gallery after %s changes during lookup", async (change) => {
  const s = setup("APP-HARMONY");
  const other = "/api/f/s3/other.jpg";
  let finishLookup!: (value: string) => void;
  s.lookup.mockImplementationOnce(() => new Promise<string>((resolve) => { finishLookup = resolve; }));
  s.view.view.timeline.messages.value = [s.row, imageRow(other)];
  s.view.handleImageMsgTap(s.row);
  await vi.waitFor(() => expect(s.lookup).toHaveBeenCalledOnce());
  if (change === "account") s.switchAccount();
  else if (change === "conversation") s.leave();
  else {
    s.view.view.timeline.messages.value = [s.row];
    s.view.handleImageMsgTap(s.row);
    await vi.waitFor(() => expect(s.preview).toHaveBeenCalledOnce());
  }
  finishLookup("");
  await new Promise<void>((resolve) => setImmediate(resolve));
  await vi.waitFor(() => expect(s.uni.hideLoading).toHaveBeenCalledOnce());
  expect(s.sign).not.toHaveBeenCalled();
  expect(s.preview).toHaveBeenCalledTimes(change === "new preview" ? 1 : 0);
});
