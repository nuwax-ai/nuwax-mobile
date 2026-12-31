import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";

function setup(platform: string) {
  let stamp = "session-a";
  let revision = 0;
  const base = "https://app.test";
  const imageWidthVariant = loadUtsClass("utils/im/imageWidthVariant.uts", "imageWidthVariant", { getApiBaseUrl: () => base }, platform);
  const resolveDisplayImageUrl = vi.fn(async (_url: string) => "/cache/avatar.png");
  const peekSavedAvatar = vi.fn((_request: string) => "");
  const api = loadUtsClass("utils/imAvatarDisplay.uts", "({ imAvatarDisplayUrl, initialImAvatarSource, resolveImAvatarDisplay, imAvatarDecodeScope })", {
    peekSavedAvatar, resolveDisplayImageUrl, imageWidthVariant, IMAGE_AVATAR_WIDTH: 192, localMediaResourceKey,
    getApiBaseUrl: () => base, getLocalMediaCacheRevision: () => revision,
    getImSessionStamp: () => stamp,
    isBundledStaticPath: (url: string) => url.startsWith("/static/"),
    resolveBundledStaticUrl: (url: string) => platform === "H5" ? `/m${url}` : url,
    isRemoteSvgUrl: (url: string) => url.split("?")[0].endsWith(".svg"),
    isAuthProtectedFileUrl: (url: string) => url.includes("/api/f/"),
    resolveAuthProtectedFileFetchUrl: (url: string) => base + url,
  }, platform);
  return { api, peekSavedAvatar, resolveDisplayImageUrl, setStamp: (value: string) => { stamp = value; }, clearCache: () => { revision++; } };
}

it.each(["H5", "APP-ANDROID"])("resolves bundled avatars on the first frame on %s", platform => {
  const s = setup(platform);
  expect(s.api.imAvatarDisplayUrl("/static/avatar.png", 72)).toBe(platform === "H5" ? "/m/static/avatar.png" : "/static/avatar.png");
  expect(s.resolveDisplayImageUrl).not.toHaveBeenCalled();
});

it("iOS 切换列表复用已解码缩略图的作用域，清缓存与切账号均失效", () => {
  const s = setup("APP-IOS");
  const initial = s.api.imAvatarDecodeScope();
  expect(initial).not.toContain("session-a");
  expect(s.api.imAvatarDecodeScope()).toBe(initial);
  s.clearCache();
  const cleared = s.api.imAvatarDecodeScope();
  expect(cleared).not.toBe(initial);
  s.setStamp("session-b");
  expect(s.api.imAvatarDecodeScope()).not.toBe(cleared);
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

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 同源 SVG 与消息列表共用文件，跨页面换签不直连", async platform => {
  const s = setup(platform);
  const raw = "/api/f/s3/icon.svg";
  expect(s.api.initialImAvatarSource(raw, 72)).toBe("");
  s.resolveDisplayImageUrl.mockResolvedValueOnce("/cache/icon.svg");
  await s.api.resolveImAvatarDisplay(raw, 72);
  expect(await s.api.resolveImAvatarDisplay(raw + "?ak=new", 96)).toBe("/cache/icon.svg");
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledExactlyOnceWith(raw + "?w=192", 72, 72, "avatar");
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 头像失败冷却期内其他页面已写入文件，优先命中并在清理后失效", async platform => {
  const s = setup(platform);
  const raw = "/api/user/avatar/1/v1";
  s.resolveDisplayImageUrl.mockRejectedValueOnce(new Error("offline"));
  expect(await s.api.resolveImAvatarDisplay(raw, 72)).toBe("");
  s.peekSavedAvatar.mockReturnValueOnce("/cache/1.bin");
  expect(await s.api.resolveImAvatarDisplay(raw, 92)).toBe("/cache/1.bin");
  expect(s.api.initialImAvatarSource(raw, 92)).toBe("/cache/1.bin");
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(1);
  s.clearCache();
  expect(s.api.initialImAvatarSource(raw, 92)).toBe("");
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 可缓存头像首帧不直连，异步失败也不重复请求", async platform => {
  const s = setup(platform);
  const url = "/api/user/avatar/1/v1";
  expect(s.api.imAvatarDisplayUrl(url, 72)).toBe("");
  expect(s.api.initialImAvatarSource("/api/f/s3/x.jpg?ak=old", 72)).toBe("");
  expect(s.api.imAvatarDisplayUrl("https://cdn.test/x.jpg", 72)).toBe("https://cdn.test/x.jpg");
  expect(await s.api.resolveImAvatarDisplay(url, 72)).toBe("/cache/avatar.png");
  expect(s.api.initialImAvatarSource(url, 88)).toBe("/cache/avatar.png");
  s.clearCache();
  s.resolveDisplayImageUrl.mockResolvedValueOnce(url);
  expect(await s.api.resolveImAvatarDisplay(url, 88)).toBe("");
  expect(await s.api.resolveImAvatarDisplay(url, 72)).toBe("");
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(2);
});

it("超出 256 项时仍保留同一账号正在解析的头像", async () => {
  const s = setup("APP-IOS");
  const loads = Array.from({length: 270}, (_, i) => s.api.resolveImAvatarDisplay("/api/user/avatar/" + i, 88));
  loads.push(s.api.resolveImAvatarDisplay("/api/user/avatar/1", 72));
  expect(new Set(await Promise.all(loads))).toEqual(new Set(["/cache/avatar.png"]));
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(270);
});

it("外站同名路径不附加本站凭证，临时失败后下次进页可重试", async () => {
  const s = setup("APP-ANDROID");
  const external = "https://app.test.cdn.test/api/f/s3/a.png";
  expect(await s.api.resolveImAvatarDisplay(external, 72)).toBe(external);
  expect(s.resolveDisplayImageUrl).not.toHaveBeenCalled();
  const raw = "/api/user/avatar/2/v2";
  vi.useFakeTimers();
  try {
    s.resolveDisplayImageUrl.mockRejectedValueOnce(new Error("offline"));
    expect(await s.api.resolveImAvatarDisplay(raw, 72)).toBe("");
    expect(await s.api.resolveImAvatarDisplay(raw, 72)).toBe("");
    vi.advanceTimersByTime(11000);
    expect(await s.api.resolveImAvatarDisplay(raw, 72)).toBe("/cache/avatar.png");
    expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("行复用或组件退出后忽略旧头像回填", async () => {
  const s = setup("APP-IOS");
  let change!: (raw: string) => void, dispose!: () => void;
  let raw = "/api/user/avatar/old";
  const useAvatar = loadUtsClass("hooks/useImAvatarSource.uts", "useImAvatarSource", {
    ...s.api, IMAGE_AVATAR_WIDTH: 192, ref: value => ({ value }),
    watch: (source, callback) => { change = callback; change(source()); },
    onUnmounted: callback => { dispose = callback; },
  }, "APP-IOS");
  let finish!: (value: string) => void;
  s.resolveDisplayImageUrl.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const display = useAvatar(() => raw, 72);
  expect(display.value).toBe("");
  change(raw = "/static/new.jpg");
  finish("/cache/old.jpg");
  await s.api.resolveImAvatarDisplay("/api/user/avatar/old", 72);
  expect(display.value).toBe("/static/new.jpg");
  change(raw = "/api/user/avatar/other");
  dispose();
  await s.api.resolveImAvatarDisplay(raw, 72);
  expect(display.value).toBe("");
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 群信息、分享及选人共用同一头像，主机大小写和签名变化不影响首帧", async platform => {
  const s = setup(platform);
  const raw = "https://APP.test/api/f/s3/photo/A.jpg?ak=old";
  expect(s.api.initialImAvatarSource(raw, 108)).toBe("");
  const paths = await Promise.all([s.api.resolveImAvatarDisplay(raw, 108),
    s.api.resolveImAvatarDisplay("/api/f/s3/photo/A.jpg?ak=new", 104)]);
  expect(paths).toEqual(["/cache/avatar.png", "/cache/avatar.png"]);
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledExactlyOnceWith(raw + "&w=192", 108, 108, "avatar");
  expect(s.api.initialImAvatarSource("/api/f/s3/photo/A.jpg", 88)).toBe(paths[0]);
  expect(s.api.initialImAvatarSource("/api/f/s3/photo/a.jpg", 88)).toBe("");
  expect(s.api.initialImAvatarSource("https://APP.test.evil/api/f/s3/photo/A.jpg", 88)).toBe("https://APP.test.evil/api/f/s3/photo/A.jpg");
});

it("日程与待办按原退避时间重试，同一轮只解析一次，成功后其他页面同步命中", async () => {
  const s = setup("APP-HARMONY");
  const raw = "/api/user/avatar/42";
  s.resolveDisplayImageUrl.mockRejectedValueOnce(new Error("offline"));
  expect(await s.api.resolveImAvatarDisplay(raw, 56)).toBe("");
  expect(await s.api.resolveImAvatarDisplay(raw, 88)).toBe("");
  const retry = (size: number) => s.api.resolveImAvatarDisplay(raw, size, 192, true);
  expect(await Promise.all([retry(56), retry(72)])).toEqual(["/cache/avatar.png", "/cache/avatar.png"]);
  expect(s.resolveDisplayImageUrl).toHaveBeenCalledTimes(2);
  expect(s.api.initialImAvatarSource(raw, 108)).toBe("/cache/avatar.png");
});

it("H5 相同鉴权位图在不同尺寸间复用，切换登录后重新解析", async () => {
  const s = setup("H5");
  const raw = "/api/f/s3/avatar.png";
  s.resolveDisplayImageUrl.mockResolvedValueOnce("blob:avatar");
  expect(await s.api.resolveImAvatarDisplay(raw, 108)).toBe("blob:avatar");
  expect(s.api.initialImAvatarSource(raw, 80)).toBe("blob:avatar");
  s.setStamp("other");
  expect(s.api.initialImAvatarSource(raw, 80)).toBe("");
});
