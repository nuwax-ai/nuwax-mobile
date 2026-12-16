import { expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";

it.each(["APP-ANDROID", "APP-IOS"])("opens original image URLs instead of display variants on %s", (platform) => {
  const image = Object.assign(new ImMsgRow(), { msgId: "1", msgType: "image", imageUrl: "/api/f/s3/a.png?ak=x&w=448" });
  const attachment = Object.assign(new ImMsgAtt(), { url: "/api/f/s3/b.png?ak=y&w=448" });
  const rich = Object.assign(new ImMsgRow(), { msgId: "2", imageAtts: [attachment] });
  const preview = vi.fn();
  const nativeViewer = vi.fn(() => true);
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), isRemoteSvgUrl: () => false,
    openNativeImageViewer: nativeViewer, previewImageCompat: preview, getImSessionStamp: () => "session",
  }, platform);
  const view = new Preview({
    session: { convId: { value: "conversation" }, isChatCurrent: () => true },
    timeline: { messages: { value: [image, rich] } },
    media: { chatMediaOrigins: new Map([[image.imageUrl, "/api/f/s3/a.png"], [attachment.url, "/api/f/s3/b.png"]]) },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiGuard: () => false, multiSwallow: () => false },
  });
  view.handleImageMsgTap(image);
  if (platform === "APP-ANDROID") {
    expect(nativeViewer.mock.calls[0][0]).toEqual(["/api/f/s3/a.png", "/api/f/s3/b.png"]);
  } else {
    expect(preview).toHaveBeenCalledWith(["/api/f/s3/a.png", "/api/f/s3/b.png"], "/api/f/s3/a.png");
  }
});

it("refreshes gallery URLs and downloads the selected protected original before preview", async () => {
  const selected = Object.assign(new ImMsgRow(), { msgId: "1", msgType: "image", imageUrl: "/api/f/selected?ak=expired" });
  const attachment = Object.assign(new ImMsgAtt(), { url: "/api/f/other" });
  const rich = Object.assign(new ImMsgRow(), { msgId: "2", imageAtts: [attachment] });
  const preview = vi.fn();
  const download = vi.fn(async () => "/data/storage/original.png");
  const sign = vi.fn(async (url: string) => url + "?ak=fresh");
  const uni = { showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), uni, t: (key: string) => key, peekVerifiedLocalChatImage: () => "",
    getImSessionStamp: () => "session",
    resolveLocalMediaFile: (_url: string, _kind: string, _conversation: string, fetch: () => Promise<string>) => fetch(),
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    downloadAuthProtectedFileToTemp: download, fetchAuthProtectedFileAkUrl: sign, previewImageCompat: preview,
  }, "APP-HARMONY");
  const view = new Preview({
    session: { convId: { value: "conversation" }, isChatCurrent: () => true },
    timeline: { messages: { value: [selected, rich] } },
    media: { chatMediaOrigins: new Map([[selected.imageUrl, "/api/f/selected"]]) },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiGuard: () => false },
  });
  view.handleImageMsgTap(selected);
  await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce());
  expect(download).toHaveBeenCalledWith("/api/f/selected");
  expect(sign).toHaveBeenCalledWith("/api/f/other");
  expect(preview).toHaveBeenCalledWith(["/data/storage/original.png", "/api/f/other?ak=fresh"], "/data/storage/original.png");
  expect(uni.hideLoading).toHaveBeenCalledOnce();
});

it("reports failure and allows retry when the selected original cannot be downloaded", async () => {
  const image = Object.assign(new ImMsgRow(), { msgId: "1", msgType: "image", imageUrl: "/api/f/selected" });
  const download = vi.fn().mockRejectedValueOnce(new Error("expired")).mockResolvedValueOnce("/data/storage/fresh.png");
  const preview = vi.fn();
  const uni = { showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), uni, t: (key: string) => key, peekVerifiedLocalChatImage: () => "",
    getImSessionStamp: () => "session",
    resolveLocalMediaFile: (_url: string, _kind: string, _conversation: string, fetch: () => Promise<string>) => fetch(),
    isAuthProtectedFileUrl: () => true, downloadAuthProtectedFileToTemp: download, previewImageCompat: preview,
  }, "APP-HARMONY");
  const view = new Preview({
    session: { convId: { value: "conversation" }, isChatCurrent: () => true }, timeline: { messages: { value: [image] } },
    media: { chatMediaOrigins: new Map() },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false }, messageActions: { multiGuard: () => false },
  });
  view.handleImageMsgTap(image);
  await vi.waitFor(() => expect(uni.showToast).toHaveBeenCalledOnce());
  expect(preview).not.toHaveBeenCalled();
  view.handleImageMsgTap(image);
  await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce());
  expect(preview).toHaveBeenCalledWith(["/data/storage/fresh.png"], "/data/storage/fresh.png");
});


it("opens a fully cached Harmony gallery without loading or downloading", () => {
  const image = Object.assign(new ImMsgRow(), { msgId: "1", msgType: "image", imageUrl: "/api/f/selected" });
  const preview = vi.fn();
  const uni = { showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), uni, getImSessionStamp: () => "session",
    isAuthProtectedFileUrl: () => true, peekVerifiedLocalChatImage: () => "/cache/original.png", previewImageCompat: preview,
  }, "APP-HARMONY");
  const view = new Preview({ session: { convId: { value: "conversation" }, isChatCurrent: () => true },
    timeline: { messages: { value: [image] } }, media: { chatMediaOrigins: new Map() },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false }, messageActions: { multiGuard: () => false } });
  view.handleImageMsgTap(image);
  expect(preview).toHaveBeenCalledWith(["/cache/original.png"], "/cache/original.png");
  expect(uni.showLoading).not.toHaveBeenCalled();
});

it("dismisses the previous loading mask when a newer preview is cached", async () => {
  const image = Object.assign(new ImMsgRow(), { msgId: "1", msgType: "image", imageUrl: "/api/f/selected" });
  let finish!: (path: string) => void;
  let cached = false;
  const preview = vi.fn();
  const uni = { showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), uni, getImSessionStamp: () => "session",
    isAuthProtectedFileUrl: () => true, peekVerifiedLocalChatImage: () => cached ? "/cache/original.png" : "",
    resolveLocalMediaFile: () => new Promise<string>((resolve) => { finish = resolve; }), previewImageCompat: preview,
  }, "APP-HARMONY");
  const view = new Preview({ session: { convId: { value: "conversation" }, isChatCurrent: () => true },
    timeline: { messages: { value: [image] } }, media: { chatMediaOrigins: new Map() },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false }, messageActions: { multiGuard: () => false } });
  view.handleImageMsgTap(image);
  expect(uni.showLoading).toHaveBeenCalledOnce();
  cached = true;
  view.handleImageMsgTap(image);
  expect(uni.hideLoading).toHaveBeenCalledOnce();
  expect(preview).toHaveBeenCalledOnce();
  finish("/cache/old.png");
  await Promise.resolve();
  expect(preview).toHaveBeenCalledOnce();
  expect(uni.hideLoading).toHaveBeenCalledOnce();
});
