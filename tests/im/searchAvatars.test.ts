import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";

const raw = "/api/f/s3/flower.jpg";
const platforms = ["APP-ANDROID", "APP-IOS", "APP-HARMONY"];

function setup(platform: string) {
  let session = "a", revision = 0;
  const getApiBaseUrl = () => "https://app.test";
  const widths = loadUtsClass("utils/im/imageWidthVariant.uts", "({ imageWidthVariant, IMAGE_AVATAR_WIDTH })", { getApiBaseUrl });
  const cached = vi.fn(async () => "/user/nuwax-media/image.jpg");
  const download = vi.fn(async () => "/local/source");
  const sign = vi.fn(async () => "https://signed.test/file");
  const release = vi.fn();
  const thumbnail = vi.fn(async () => "/local/thumb");
  const pool = loadUtsClass("utils/im/conversationAvatarThumbnails.uts", "ConversationAvatarThumbnails", {
    prepareChatImageThumbnail: thumbnail, releaseChatImageThumbnail: release,
  });
  const lib = loadUtsClass("utils/im/listAvatar.uts",
    "({ ListAvatarCache, currentListAvatars, iconResolveFallbackIsFailure, showFirstListAvatar })", {
      ...widths, getApiBaseUrl, localMediaResourceKey, getImSessionStamp: () => session, getLocalMediaCacheRevision: () => revision,
      resolveCachedDisplayImageUrl: cached, resolveDisplayImageUrl: download, fetchAuthProtectedFileAkUrl: sign,
      releaseDisplayImageUrl: release, isAuthProtectedFileUrl: url => url.startsWith("/api/f/"),
      isRemoteSvgUrl: url => url.endsWith(".svg"), resolveAuthProtectedFileFetchUrl: url => url,
      ConversationAvatarThumbnails: pool, uni: { env: { USER_DATA_PATH: "/user" } },
    }, platform);
  const list = new lib.ListAvatarCache();
  list.shareWithSearch();
  const failures = { until: vi.fn(() => 0), loaded: vi.fn() };
  const cachedImAvatar = vi.fn(() => "");
  const Search = loadUtsClass("subpackages/pages/im-search/search-avatars.uts", "SearchAvatars",
    { ...lib, cachedImAvatar, getAvatarFailures: () => failures, releaseDisplayImageUrl: release }, platform);
  return { list, cachedImAvatar, search: new Search(), lib, cached, download, sign, thumbnail, release, failures,
    switchUser: () => { session = "b"; }, clearMedia: () => { revision++; } };
}

it.each(platforms)("%s 搜索冷启动优先本地头像，单行解码失败后仍保留兜底", platform => {
  const s = setup(platform);
  s.failures.until.mockReturnValue(Date.now() + 10000);
  s.cachedImAvatar.mockReturnValue("/user/nuwax-media/image.jpg");
  expect(s.search.cached(raw)).toBe("/user/nuwax-media/image.jpg");
  s.search.imageFailed(raw);
  expect(s.search.cached(raw)).toBe("");
  expect(s.download).not.toHaveBeenCalled();
});

it.each(platforms)("borrows the mounted list's hits and pending work without releasing its files on %s", async platform => {
  const s = setup(platform);
  s.list.resolved.set(raw, "/local/flower.jpg");
  expect(s.search.cached(raw)).toBe("/local/flower.jpg");
  s.list.requests.set("rabbit", Promise.resolve("/local/rabbit.jpg"));
  expect(await s.search.resolve("rabbit")).toBe("/local/rabbit.jpg");
  s.search.dispose();
  expect(s.list.resolved.get(raw)).toBe("/local/flower.jpg");
  expect(s.release).not.toHaveBeenCalled();
  expect(s.download).not.toHaveBeenCalled();
  expect(s.cached).not.toHaveBeenCalled();
  expect(s.lib.showFirstListAvatar("/user/nuwax-media/image.jpg")).toBe(true);
  expect(s.lib.showFirstListAvatar("https://app.test/api/user/avatar/1/v1")).toBe(false);
  s.list.dispose();
  expect(s.lib.currentListAvatars()).toBeNull();
});

it.each(platforms)("shares a single list-sized lookup across categories and reuses the result on %s", async platform => {
  const s = setup(platform);
  const [one, two] = await Promise.all([s.search.resolve(raw), s.search.resolve(raw)]);
  expect(one).toBe(two);
  expect(s.search.cached(raw)).toBe(one);
  expect(s.sign).not.toHaveBeenCalled();
  if (platform === "APP-HARMONY") {
    expect(s.download).toHaveBeenCalledExactlyOnceWith(raw + "?w=192", 48, 48, "avatar");
    expect(s.thumbnail).toHaveBeenCalledExactlyOnceWith("/local/source", 192);
    expect(one).toBe("/local/thumb");
  } else {
    expect(s.cached).toHaveBeenCalledExactlyOnceWith(raw + "?w=192", 48, 48, "avatar");
    expect(one).toBe("/user/nuwax-media/image.jpg");
    expect(s.download).not.toHaveBeenCalled();
  }
  s.clearMedia();
  expect(s.search.cached(raw)).toBe("");
});

it.each(platforms)("rejects late results and old list hits after a session change on %s", async platform => {
  const s = setup(platform);
  s.list.resolved.set("another", "stale");
  const pending = s.search.resolve(raw);
  s.switchUser();
  expect(await pending).toBe("");
  expect(s.search.cached("another")).toBe("");
  expect(s.lib.currentListAvatars()).toBeNull();
});

it.each(["APP-ANDROID", "APP-IOS"])("keeps the signed fallback and honors failed avatar cooldown on %s", async platform => {
  const s = setup(platform);
  s.cached.mockResolvedValue("");
  s.failures.until.mockReturnValueOnce(Date.now() + 60000);
  expect(await s.search.resolve(raw)).toBe("");
  expect(s.cached).not.toHaveBeenCalled();
  expect(await s.search.resolve(raw)).toBe("https://signed.test/file");
  expect(s.sign).toHaveBeenCalledExactlyOnceWith(raw + "?w=192");
  s.search.imageFailed(raw);
  expect(s.search.cached(raw)).toBe("");
  expect(s.search.blocked(raw + "?ak=new")).toBe(false);
});
