import { expect, it, vi } from "vitest";
import { localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";
import { loadUtsClass } from "./runtimeHarness";

const platforms = ["APP-ANDROID", "APP-IOS", "APP-HARMONY"];
const fallback = "/static/assets/avatar.png";

function fixture(platform: string) {
  let session = "session-a";
  let base = "https://app.test";
  let mine: { userId: string; displayName: string; avatar: string } | null = null;
  const store = new Map<string, string>();
  const files = new Map<string, string>();
  const user = (avatar: string) => ({ id: 42, avatar, phone: "private-phone", nickName: "private-name" });
  const apiUserInfo = vi.fn(async (): Promise<unknown> => null);
  const download = vi.fn(async (url: string) => {
    const path = "/data/avatar-" + files.size;
    files.set(localMediaResourceKey(url, base), path);
    return path;
  });
  function boot() {
    const getApiBaseUrl = () => base;
    const imageWidthVariant = loadUtsClass("utils/im/imageWidthVariant.uts", "imageWidthVariant", { getApiBaseUrl }, platform);
    let revision = 0;
    const cache = {
      getImSessionStamp: () => "epoch|" + session, getApiBaseUrl, localMediaResourceKey, imageWidthVariant, IMAGE_AVATAR_WIDTH: 192,
      isBundledStaticPath: (url: string) => url.startsWith("/static/"), resolveBundledStaticUrl: (url: string) => url,
      peekSavedAvatar: (url: string) => files.get(localMediaResourceKey(url, base)) ?? "",
      getLocalMediaCacheRevision: () => revision, resolveDisplayImageUrl: download,
      ensureMediaCacheIdentity: async () => {},
      invalidateLocalMediaFile: (request: string) => { revision++; files.delete(localMediaResourceKey(request, base)); },
      isRemoteSvgUrl: (url: string) => url.split("?")[0].endsWith(".svg"), isAuthProtectedFileUrl: () => false,
      resolveAuthProtectedFileFetchUrl: (url: string) => base + url,
    };
    const display = loadUtsClass("utils/imAvatarDisplay.uts", "({ initialImAvatarSource, cachedImAvatar, resolveImAvatarDisplay })", cache, platform);
    return loadUtsClass("hooks/useMyProfile.uts", "useMyProfile", {
      ...cache, ...display, getPersistentAuthSessionId: () => session,
      getCachedMyInfo: () => mine,
      setCachedMyInfo: (userId: string, displayName: string, avatar: string) => { mine = { userId, displayName, avatar }; },
      readStorageString: (k: string) => store.get(k) ?? "",
      uni: { setStorageSync: (k: string, v: string) => store.set(k, v), removeStorageSync: (k: string) => store.delete(k) },
      ref: (value: unknown) => ({ value }), onUnmounted: () => {},
      UserInfo: class { constructor(data: object) { Object.assign(this, data); } },
      apiUserInfo, apiResCode: () => 200, apiResData: (res: unknown) => res, SUCCESS_CODE: 200,
    }, platform);
  }
  return { boot, files, store, apiUserInfo, user, download,
    login: (id: string) => { session = id; mine = null; }, origin: (url: string) => { base = url; },
    prime: (avatar: string) => { mine = { userId: "42", displayName: "user", avatar }; } };
}

it.each(platforms)("%s 我的页和账号管理可在重启后的资料请求之前展示本地头像，换签不重下", async platform => {
  for (const path of ["/api/f/s3/icon/me.svg", "/api/f/s3/me.png", "/api/user/avatar/current"]) {
    const f = fixture(platform);
    const initial = f.boot()(fallback);
    expect(initial.currentAvatar.value).toBe("");
    f.apiUserInfo.mockResolvedValueOnce(JSON.stringify(f.user("https://app.test" + path + "?ak=secret")));
    await initial.fetchUserInfo();
    expect(initial.currentAvatar.value).toBe("/data/avatar-0");
    expect(f.download).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...f.store])).not.toMatch(/secret|private-|https:\/\/app.test\/api/);
    f.login("session-a");
    const reentry = f.boot()(fallback);
    expect(reentry.currentAvatar.value).toBe("/data/avatar-0");
    expect(reentry.userInfo.value).toBeNull();
    expect(f.apiUserInfo).toHaveBeenCalledTimes(1);
    f.apiUserInfo.mockResolvedValueOnce(f.user(path + "?ak=changed"));
    await reentry.fetchUserInfo();
    expect(reentry.currentAvatar.value).toBe("/data/avatar-0");
    expect(f.download).toHaveBeenCalledTimes(1);
  }
});

it.each(platforms)("%s 首次打开复用聊天已加载的头像，切服务、切账号和文件丢失不复用旧图", async platform => {
  const f = fixture(platform);
  const avatar = "/api/f/s3/me.svg";
  f.prime(avatar);
  f.files.set(avatar + "?w=192", "/data/local.svg");
  const page = f.boot()(fallback);
  const owner = page.avatarEpoch.value;
  expect(page.currentAvatar.value).toBe("/data/local.svg");
  f.apiUserInfo.mockResolvedValueOnce(f.user(avatar));
  await page.fetchUserInfo();
  expect(page.avatarEpoch.value).toBe(owner);
  f.login("session-a");
  f.origin("https://other.test");
  expect(f.boot()(fallback).currentAvatar.value).toBe("");
  f.origin("https://app.test");
  f.login("session-b");
  page.restoreProfile();
  expect(page.avatarEpoch.value).not.toBe(owner);
  expect(page.currentAvatar.value).toBe("");
  expect(page.userInfo.value).toBeNull();
  expect(f.boot()(fallback).currentAvatar.value).toBe("");
  f.login("session-a");
  f.files.clear();
  expect(f.boot()(fallback).currentAvatar.value).toBe("");
  expect(f.download).not.toHaveBeenCalled();
});

it("成功换图后，返回我的页不会被另一个页面的旧资料回包或空回包覆盖", async () => {
  const f = fixture("APP-HARMONY");
  const open = f.boot();
  const mine = open(fallback);
  const account = open(fallback);
  let finish!: (value: unknown) => void;
  f.apiUserInfo.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = mine.fetchUserInfo();
  await account.handleAvatarUpdated("/api/f/s3/new.png", "");
  finish(f.user("/api/f/s3/old.png"));
  await pending;
  mine.restoreProfile();
  await mine.fetchUserInfo();
  expect(mine.currentAvatar.value).toBe("/data/avatar-0");
  expect(f.download).toHaveBeenCalledTimes(1);
  f.apiUserInfo.mockResolvedValueOnce(f.user(""));
  await mine.fetchUserInfo();
  expect(mine.currentAvatar.value).toBe(fallback);
  expect(f.boot()(fallback).currentAvatar.value).not.toBe("/data/avatar-0");
});

it("换号后丢弃旧会话下载结果，不持久化外站或含未知签名的地址", async () => {
  const f = fixture("APP-IOS");
  const page = f.boot()(fallback);
  let finish!: (value: string) => void;
  f.download.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = page.handleAvatarUpdated("/api/f/s3/old.png", "");
  f.login("session-b");
  page.restoreProfile();
  finish("/data/old.png");
  await pending;
  expect(page.currentAvatar.value).toBe("");
  expect(f.boot()(fallback).currentAvatar.value).toBe("");
  await page.handleAvatarUpdated("https://other.test/api/f/s3/x.png?ak=secret", "");
  await page.handleAvatarUpdated("/api/f/s3/x.png?token=secret", "");
  expect(JSON.stringify([...f.store])).not.toMatch(/secret|other.test|x.png/);
});

it("切换账号时丢弃进行中的资料请求，不用旧头像刷新新账号的索引", async () => {
  const f = fixture("APP-ANDROID");
  const page = f.boot()(fallback);
  f.apiUserInfo.mockResolvedValueOnce(f.user("/api/f/s3/prior.svg"));
  const pending = page.fetchUserInfo();
  f.login("session-new");
  await pending;
  expect(page.userInfo.value).toBeNull();
  expect(f.store.size).toBe(0);
  expect(f.download).not.toHaveBeenCalled();
});

it("换图后不再使用已删除的头像，内置头像重启后直接展示", async () => {
  const f = fixture("APP-HARMONY");
  const page = f.boot()(fallback);
  await page.handleAvatarUpdated("/api/f/s3/old.png", "");
  const asset = "/static/images/bot-avatars/mine.svg";
  await page.handleAvatarUpdated(asset, "");
  expect(f.boot()(fallback).currentAvatar.value).toBe(asset);
  f.login("");
  expect(f.boot()(fallback).currentAvatar.value).toBe("");
});

it.each(platforms)("%s 保存后新图还在下载，立即返回我的仍展示所选图片，临时路径不落盘", async platform => {
  const f = fixture(platform);
  const open = f.boot();
  const mine = open(fallback);
  const account = open(fallback);
  f.apiUserInfo.mockResolvedValue(f.user("/api/f/s3/old.png"));
  await mine.fetchUserInfo();
  await account.fetchUserInfo();
  f.download.mockRejectedValueOnce(new Error("cdn not ready"));
  const saving = account.handleAvatarUpdated("/api/f/s3/new.png", "/tmp/selected.jpg");
  expect(account.currentAvatar.value).toBe("/tmp/selected.jpg");
  mine.restoreProfile();
  expect(mine.currentAvatar.value).toBe("/tmp/selected.jpg");
  await saving;
  expect(account.currentAvatar.value).toBe("/tmp/selected.jpg");
  expect(JSON.stringify([...f.store])).not.toContain("/tmp/");
  f.login("session-b");
  mine.restoreProfile();
  expect(mine.currentAvatar.value).toBe("");
});

it.each(platforms)("%s 换头像从原图到预览再到缓存文件，每次解码完成前保留已显示的图片", async platform => {
  const f = fixture(platform);
  const account = f.boot()(fallback);
  const State = loadUtsClass("utils/im/bufferedAvatar.uts", "BufferedAvatarState", {}, platform);
  const images = new State();
  const owner = account.avatarEpoch.value;
  function render() {
    expect(account.avatarEpoch.value).toBe(owner);
    const src = account.currentAvatar.value;
    images.update(src, src, false);
    return images.layers[images.layers.length - 1].id;
  }
  f.apiUserInfo.mockResolvedValueOnce(f.user("/api/f/s3/old.png"));
  await account.fetchUserInfo();
  images.imageLoaded(render());
  const saving = account.handleAvatarUpdated("/api/f/s3/new.png", "/tmp/new.jpg");
  const preview = render();
  expect(images.layers[0]).toMatchObject({ loaded: true, url: "/data/avatar-0" });
  images.imageLoaded(preview);
  await saving;
  const saved = render();
  expect(images.layers[0]).toMatchObject({ loaded: true, url: "/tmp/new.jpg" });
  images.imageLoaded(saved);
  expect(images.layers).toHaveLength(1);
  expect(images.layers[0]).toMatchObject({ loaded: true, url: "/data/avatar-1" });
});

it.each(platforms)("%s 换图后新发的资料请求仍返回旧图时，不回滚新头像，也不挡后续跨端更新", async platform => {
  const f = fixture(platform);
  const open = f.boot();
  const account = open(fallback);
  const old = "/api/f/s3/old.jpg";
  const next = "/api/f/s3/new.jpg";
  f.apiUserInfo.mockResolvedValueOnce(f.user(old));
  await account.fetchUserInfo();
  await account.handleAvatarUpdated(next, "/tmp/new.jpg");
  // 其他页面的资料请求也可能在换图之后才把旧地址写回进程内的本人资料。
  f.prime(old);
  const mine = open(fallback);
  expect(mine.currentAvatar.value).toBe("/data/avatar-1");
  f.apiUserInfo.mockResolvedValueOnce({ ...f.user(old + "?ak=renewed"), nickName: "updated" });
  await mine.fetchUserInfo();
  expect(mine.currentAvatar.value).toBe("/data/avatar-1");
  expect(mine.userInfo.value.nickName).toBe("updated");
  expect(mine.userInfo.value.avatar).toBe(next);
  expect(f.boot()(fallback).currentAvatar.value).toBe("/data/avatar-1");
  f.apiUserInfo.mockResolvedValueOnce(f.user(next + "?ak=confirmed"));
  await mine.fetchUserInfo();
  f.apiUserInfo.mockResolvedValueOnce(f.user(old));
  await mine.fetchUserInfo();
  expect(mine.currentAvatar.value).toBe("/data/avatar-0");
});

it("显式换图返回同一个资源键时，只刷新该头像，普通重进继续复用", async () => {
  const f = fixture("APP-ANDROID");
  const url = "/api/user/avatar/current";
  f.prime(url);
  f.files.set(url, "/data/previous.png");
  f.files.set("/api/f/s3/someone.png?w=192", "/data/someone.png");
  f.apiUserInfo.mockResolvedValue(f.user(url));
  const page = f.boot()(fallback);
  await page.fetchUserInfo();
  expect(f.download).not.toHaveBeenCalled();
  await page.handleAvatarUpdated(url + "?ak=refresh", "/tmp/mine.png");
  expect(page.currentAvatar.value).not.toBe("/data/previous.png");
  await page.fetchUserInfo();
  expect(f.download).toHaveBeenCalledTimes(1);
  expect(f.files.get("/api/f/s3/someone.png?w=192")).toBe("/data/someone.png");
  expect(f.boot()(fallback).currentAvatar.value).toBe(page.currentAvatar.value);
});

it("连续换两次，第一次的图片和换图前的资料都不能覆盖最后一次保存", async () => {
  const f = fixture("APP-HARMONY");
  const open = f.boot();
  const account = open(fallback);
  f.apiUserInfo.mockResolvedValue(f.user("/api/f/s3/original.png"));
  await account.fetchUserInfo();
  let finish!: (path: string) => void;
  f.download.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = account.handleAvatarUpdated("/api/f/s3/first.png", "/tmp/first.png");
  await account.handleAvatarUpdated("/api/f/s3/second.png", "/tmp/second.png");
  finish("/data/first.png");
  await first;
  expect(account.currentAvatar.value).toBe("/data/avatar-1");
  const mine = open(fallback);
  await mine.fetchUserInfo();
  expect(mine.currentAvatar.value).toBe("/data/avatar-1");
  expect(f.boot()(fallback).currentAvatar.value).toBe("/data/avatar-1");
});

it("服务端已确认但新头像暂不可读时，继续使用已保存的本地预览", async () => {
  const f = fixture("APP-IOS");
  const open = f.boot();
  const raw = "/api/f/s3/new.png";
  f.download.mockRejectedValueOnce(new Error("cdn not ready"));
  await open(fallback).handleAvatarUpdated(raw, "/tmp/selected.jpg");
  const mine = open(fallback);
  f.apiUserInfo.mockResolvedValue(f.user(raw));
  await mine.fetchUserInfo();
  expect(mine.currentAvatar.value).toBe("/tmp/selected.jpg");
  expect(f.boot()(fallback).currentAvatar.value).toBe("");
});

it("短暂保护期结束后允许服务端重新使用旧头像", async () => {
  const f = fixture("APP-ANDROID");
  const page = f.boot()(fallback);
  f.apiUserInfo.mockResolvedValue(f.user("/api/f/s3/old.png"));
  await page.fetchUserInfo();
  await page.handleAvatarUpdated("/api/f/s3/new.png", "/tmp/new.png");
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
  try {
    await page.fetchUserInfo();
    expect(page.currentAvatar.value).toBe("/data/avatar-0");
  } finally {
    now.mockRestore();
  }
});
