import { expect, it } from "vitest";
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
