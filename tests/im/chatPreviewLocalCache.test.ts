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
  const preview = vi.fn();
  const native = vi.fn(() => true);
  const uni = { showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn(), showActionSheet: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), uni, t: (key: string) => key,
    isRemoteSvgUrl: () => false, isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    getImSessionStamp: () => stamp, resolveLocalMediaFile: cache,
    downloadAuthProtectedFileToTemp: download, downloadPreviewImageToTemp: nativeDownload,
    previewImageCompat: preview, openNativeImageViewer: native,
  }, platform);
  const convId = { value: "conversation" };
  const view = new Preview({
    session: { convId, isChatCurrent: () => current },
    timeline: { messages: { value: [row] } }, media: { chatMediaOrigins: new Map([[thumbnail, origin]]) },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false }, messageActions: { multiGuard: () => false },
  });
  return { row, view, origin, cache, download, nativeDownload, preview, native, uni, switchAccount: () => { stamp = "bob"; }, leave: () => { convId.value = "other"; } };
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
