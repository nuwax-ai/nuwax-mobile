import { expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";

it("refreshes gallery URLs and downloads the selected protected original before preview", async () => {
  const selected = Object.assign(new ImMsgRow(), { msgId: "1", msgType: "image", imageUrl: "/api/f/selected?ak=expired" });
  const attachment = Object.assign(new ImMsgAtt(), { url: "/api/f/other" });
  const rich = Object.assign(new ImMsgRow(), { msgId: "2", imageAtts: [attachment] });
  const preview = vi.fn();
  const download = vi.fn(async () => "/data/storage/original.png");
  const sign = vi.fn(async (url: string) => url + "?ak=fresh");
  const uni = { showLoading: vi.fn(), hideLoading: vi.fn(), showToast: vi.fn() };
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), uni, t: (key: string) => key,
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    downloadAuthProtectedFileToTemp: download, fetchAuthProtectedFileAkUrl: sign, previewImageCompat: preview,
  }, "APP-HARMONY");
  const view = new Preview({
    session: { isChatCurrent: () => true },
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
    ref: (value: unknown) => ({ value }), uni, t: (key: string) => key,
    isAuthProtectedFileUrl: () => true, downloadAuthProtectedFileToTemp: download, previewImageCompat: preview,
  }, "APP-HARMONY");
  const view = new Preview({
    session: { isChatCurrent: () => true }, timeline: { messages: { value: [image] } },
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
