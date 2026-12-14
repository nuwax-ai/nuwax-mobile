import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

it("converts user-data URIs for Harmony native thumbnail decoding", async () => {
  const writeThumbnailFile = vi.fn(async (path: string) => path);
  const api = loadUtsClass("uni_modules/nuwax-image-thumbnail/utssdk/app-harmony/index.uts",
    "({ buildImageThumbnail })", {
      UTSHarmony: { getUIAbilityContext: () => ({ cacheDir: "/cache", getApplicationContext: () => ({ filesDir: "/files" }) }) },
      writeThumbnailFile, deleteThumbnailFile: vi.fn(),
    }, "APP-HARMONY");
  const decode = (path: string) => new Promise<string>(resolve => api.buildImageThumbnail(path, 448, resolve));
  expect(await decode("unifile://usr//nuwax-media/image.png")).toBe("unifile://usr//nuwax-media/image.png");
  expect(writeThumbnailFile).toHaveBeenCalledWith("/files/nuwax-media/image.png", "/files", 448);
  writeThumbnailFile.mockResolvedValueOnce("/files/nuwax-im-thumb-1.png");
  expect(await decode("unifile://usr/nuwax-media/tall.png")).toBe("unifile://usr/nuwax-im-thumb-1.png");
  expect(await decode("/data/temp/image.png")).toBe("/data/temp/image.png");
  expect(await decode("unifile://usr/../other.png")).toBe("");
  expect(writeThumbnailFile).toHaveBeenCalledTimes(3);
});
