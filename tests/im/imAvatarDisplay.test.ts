import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";

function setup(platform: string) {
  let stamp = "session-a";
  let revision = 0;
  const base = "https://app.test";
  const imageWidthVariant = loadUtsClass("utils/im/imageWidthVariant.uts", "imageWidthVariant", { getApiBaseUrl: () => base }, platform);
  const resolveDisplayImageUrl = vi.fn(async (_url: string) => "/cache/avatar.png");
  const api = loadUtsClass("utils/imAvatarDisplay.uts", "({ imAvatarDisplayUrl, resolveImAvatarDisplay })", {
    resolveDisplayImageUrl, imageWidthVariant, IMAGE_AVATAR_WIDTH: 192, localMediaResourceKey,
    getApiBaseUrl: () => base, getLocalMediaCacheRevision: () => revision,
    getImSessionStamp: () => stamp,
    isBundledStaticPath: (url: string) => url.startsWith("/static/"),
    resolveBundledStaticUrl: (url: string) => platform === "H5" ? `/m${url}` : url,
    isRemoteSvgUrl: (url: string) => url.split("?")[0].endsWith(".svg"),
    isAuthProtectedFileUrl: (url: string) => url.includes("/api/f/"),
    resolveAuthProtectedFileFetchUrl: (url: string) => base + url,
  }, platform);
  return { api, resolveDisplayImageUrl, setStamp: (value: string) => { stamp = value; }, clearCache: () => { revision++; } };
}

it.each(["H5", "APP-ANDROID"])("resolves bundled avatars on the first frame on %s", platform => {
  const s = setup(platform);
  expect(s.api.imAvatarDisplayUrl("/static/avatar.png", 72)).toBe(platform === "H5" ? "/m/static/avatar.png" : "/static/avatar.png");
  expect(s.resolveDisplayImageUrl).not.toHaveBeenCalled();
});

it.each(["APP-ANDROID", "APP-HARMONY"])("shares one bitmap avatar across page sizes and refreshed access keys on %s", async platform => {
  const s = setup(platform);
  let finish!: (path: string) => void;
  s.resolveDisplayImageUrl.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = s.api.resolveImAvatarDisplay("/api/f/s3/a.png?ak=old", 72);
  const second = s.api.resolveImAvatarDisplay("https://app.test/api/f/s3/a.png?ak=new", 96);
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(1);
  expect(s.resolveDisplayImageUrl.mock.calls[0][0]).toBe("/api/f/s3/a.png?ak=old&w=192");
  finish("/cache/avatar.png");
  expect(await Promise.all([first, second])).toEqual(["/cache/avatar.png", "/cache/avatar.png"]);
  expect(s.api.imAvatarDisplayUrl("/api/f/s3/a.png?ak=new", 160)).toBe("/cache/avatar.png");
  s.clearCache();
  expect(s.api.imAvatarDisplayUrl("/api/f/s3/a.png?ak=new", 160)).not.toBe("/cache/avatar.png");
});

it.each(["APP-ANDROID", "APP-HARMONY"])("does not reuse an in-flight avatar from a previous session on %s", async platform => {
  const s = setup(platform);
  const finish: Array<(path: string) => void> = [];
  s.resolveDisplayImageUrl.mockImplementation(() => new Promise(resolve => { finish.push(resolve); }));
  const old = s.api.resolveImAvatarDisplay("/api/f/s3/a.png", 72);
  s.setStamp("session-b");
  const current = s.api.resolveImAvatarDisplay("/api/f/s3/a.png", 96);
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(2);
  finish[0]("/cache/old.png");
  expect(await old).toBe("");
  finish[1]("/cache/new.png");
  expect(await current).toBe("/cache/new.png");
  expect(s.api.imAvatarDisplayUrl("/api/f/s3/a.png", 72)).toBe("/cache/new.png");
});

it.each(["APP-ANDROID", "APP-IOS"])("keeps call avatars separate from list thumbnails on %s", async platform => {
  const s = setup(platform);
  s.resolveDisplayImageUrl.mockResolvedValueOnce("/cache/list.png").mockResolvedValueOnce("/cache/call.png");
  const url = "/api/f/s3/partner.png?ak=old";
  const refreshed = "https://app.test/api/f/s3/partner.png?ak=new";
  expect(await s.api.resolveImAvatarDisplay(url, 72)).toBe("/cache/list.png");
  expect(await s.api.resolveImAvatarDisplay(url, 208, 448)).toBe("/cache/call.png");
  expect(await s.api.resolveImAvatarDisplay(refreshed, 208, 448)).toBe("/cache/call.png");
  expect(s.api.imAvatarDisplayUrl(refreshed, 72)).toBe("/cache/list.png");
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(2);
  expect(s.resolveDisplayImageUrl).toHaveBeenLastCalledWith("/api/f/s3/partner.png?ak=old&w=448", 208, 208, "avatar");
});

it("resolves dynamic Harmony user avatars through the shared cache", async () => {
  const s = setup("APP-HARMONY");
  expect(await s.api.resolveImAvatarDisplay("/api/user/avatar/abc", 96)).toBe("/cache/avatar.png");
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledWith("/api/user/avatar/abc", 96, 96, "avatar");
});

it.each(["APP-ANDROID", "APP-HARMONY"])("keeps SVG rendering dimensions separate on %s", async platform => {
  const s = setup(platform);
  await s.api.resolveImAvatarDisplay("/api/f/s3/icon.svg", 72);
  await s.api.resolveImAvatarDisplay("/api/f/s3/icon.svg", 96);
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(2);
  expect(s.resolveDisplayImageUrl.mock.calls[0][0]).toBe("/api/f/s3/icon.svg");
});
