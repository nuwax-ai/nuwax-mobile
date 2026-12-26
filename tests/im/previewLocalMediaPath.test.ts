import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("keeps local media paths when opening preview on %s", (platform) => {
  const normalize = loadUtsClass("utils/appWebViewImagePreview.uts", "normalizePreviewImageUrl", {
    getApiBaseUrl: () => "https://example.test",
    translateFn: () => "", emptyI18nParams: () => ({}),
  }, platform);
  expect(normalize("unifile://usr//nuwax-media/image.png")).toBe("unifile://usr//nuwax-media/image.png");
  expect(normalize("/api/f/s3/b/image.png")).toBe("https://example.test/api/f/s3/b/image.png");
  expect(normalize("https://cdn.test/image.png")).toBe("https://cdn.test/image.png");
});

it("Android 系统预览成功时通知气泡，收藏使用原始资源", () => {
  const previewImage = vi.fn();
  const favoriteResource = vi.fn();
  const opened = vi.fn();
  const show = loadUtsClass("utils/appWebViewImagePreview.uts", "previewImageCompat", {
    uni: { previewImage }, favoriteResource, translateFn: () => "", emptyI18nParams: () => ({}),
  }, "APP-ANDROID");
  const path = "unifile://usr/nuwax-media/photo.gif";
  const original = "/api/f/s3/b/photo.gif";
  show([path], path, true, [original], opened);
  const options = previewImage.mock.calls[0][0];
  expect(opened).not.toHaveBeenCalled();
  options.success();
  expect(opened).toHaveBeenCalledOnce();
  options.longPressActions.success({ index: 0, tapIndex: 1 });
  expect(favoriteResource).toHaveBeenCalledWith(original, "", "image", true);
});
