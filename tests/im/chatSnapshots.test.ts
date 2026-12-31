import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const disk = new Map<string, string>();
let owner = "";
function storage() {
  return loadUtsClass("utils/im/chatSnapshots.uts",
    "({ readChatSnapshot, saveChatSnapshot, clearChatSnapshots, dropChatSnapshot })", {
      getPersistentAuthSessionId: () => owner,
      readStorageString: (key: string) => disk.get(key) ?? "",
      uni: {
        getStorageInfoSync: () => ({ keys: [...disk.keys()] }),
        setStorageSync: (key: string, value: string) => disk.set(key, value),
        removeStorageSync: (key: string) => disk.delete(key),
      },
    });
}
function chat() {
  return loadUtsClass("utils/im/imChatCache.uts",
    "({ getCachedChatRecords, setCachedChatRecords, getCachedChatHasMore, invalidateCachedChatRecords, patchCachedChatReaction, cachedChatRecordsFromDisk })",
    { ...storage(), getImSessionStamp: () => owner });
}
beforeEach(() => {
  owner = "user-a";
  disk.clear();
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

it("重启后首屏保留完整一页和反应，撤回会取消尚未落盘的旧页", () => {
  const initial = chat();
  const records = Array.from({ length: 80 }, (_, n) => ({ convId: "c", msgId: String(80 - n) }));
  initial.setCachedChatRecords("c", records, false);
  initial.patchCachedChatReaction("c", "80", ["ok"]);
  vi.runAllTimers();
  const reload = chat();
  const page = reload.getCachedChatRecords("c");
  expect(page).toHaveLength(40);
  expect(page[0].reactions).toEqual(["ok"]);
  expect(reload.getCachedChatHasMore("c")).toBe(true);
  reload.setCachedChatRecords("c", records, true);
  reload.invalidateCachedChatRecords("c");
  vi.runAllTimers();
  expect(chat().getCachedChatRecords("c")).toBeNull();
});

it("进页能分清缓存来自内存还是磁盘快照，未命中不算磁盘", () => {
  const live = chat();
  live.setCachedChatRecords("c", [{ convId: "c", msgId: "1" }], false);
  live.getCachedChatRecords("c");
  expect(live.cachedChatRecordsFromDisk()).toBe(false);
  vi.runAllTimers();
  const restarted = chat();
  restarted.getCachedChatRecords("c");
  expect(restarted.cachedChatRecordsFromDisk()).toBe(true);
  restarted.getCachedChatRecords("c");
  expect(restarted.cachedChatRecordsFromDisk()).toBe(false);
  restarted.invalidateCachedChatRecords("c");
  expect(restarted.getCachedChatRecords("c")).toBeNull();
  expect(restarted.cachedChatRecordsFromDisk()).toBe(false);
});

it("跨会话不读取、不补写，登出清除所有聊天快照且不碰其他存储", () => {
  const s = storage();
  disk.set("other", "unrelated");
  s.saveChatSnapshot("task", "a", { title: "old" });
  vi.runAllTimers();
  s.saveChatSnapshot("vote", "a", { title: "queued" });
  owner = "user-b";
  vi.runAllTimers();
  expect(s.readChatSnapshot("task", "a")).toBeNull();
  expect(s.readChatSnapshot("vote", "a")).toBeNull();
  s.saveChatSnapshot("task", "b", {});
  s.clearChatSnapshots();
  vi.runAllTimers();
  expect([...disk]).toEqual([["other", "unrelated"]]);
});

it("淘汰旧会话不影响卡片，过期、超限或错误会话的消息按未命中处理", () => {
  const s = storage();
  s.saveChatSnapshot("vote", "1", { title: "first" });
  s.saveChatSnapshot("vote", "1", { title: "latest" });
  for (let i = 0; i < 7; i++) s.saveChatSnapshot("page", String(i), { records: [{ convId: "x", msgId: "1" }] });
  vi.runAllTimers();
  expect(s.readChatSnapshot("page", "0")).toBeNull();
  expect(s.readChatSnapshot("page", "6")).toBeTruthy();
  expect(chat().getCachedChatRecords("6")).toBeNull();
  expect(s.readChatSnapshot("vote", "1")).toEqual({ title: "latest" });
  s.saveChatSnapshot("vote", "1", { title: "x".repeat(25000) });
  vi.runAllTimers();
  expect(s.readChatSnapshot("vote", "1")).toBeNull();
  vi.advanceTimersByTime(86400001);
  expect(s.readChatSnapshot("page", "6")).toBeNull();
});

it("本地成员仅预填展示字段，不把旧名单作为已刷新名单或权限依据", () => {
  function members() {
    return loadUtsClass("utils/im/convMembersCache.uts",
      "({ readLocalConvMembers, getCachedConvMembers, setCachedConvMembers, invalidateCachedConvMembers })",
      { ...storage(), getImSessionStamp: () => owner });
  }
  const fields = { userId: "1", nickName: "群昵称", name: "用户", avatar: "/a.png" };
  members().setCachedConvMembers("group", [{ ...fields, role: "owner", phone: "private" }]);
  vi.runAllTimers();
  const reloaded = members();
  expect(reloaded.readLocalConvMembers("group")).toEqual([fields]);
  expect(reloaded.getCachedConvMembers("group")).toBeNull();
  reloaded.invalidateCachedConvMembers("group");
  expect(members().readLocalConvMembers("group")).toBeNull();
});

it("损坏的索引可恢复，旧登录没有随机会话号时不写入凭证", () => {
  const s = storage();
  const { getPersistentAuthSessionId } = loadUtsClass("utils/authSessionIdentity.uts",
    "({ getPersistentAuthSessionId })", { ACCESS_TOKEN: "token", readStorageString: (key: string) => key === "token" ? "sensitive" : "" });
  owner = getPersistentAuthSessionId();
  s.saveChatSnapshot("vote", "a", { id: "a" });
  vi.runAllTimers();
  expect(disk.size).toBe(0);
  owner = "restored";
  disk.set("IM_CHAT_V1_index", "{");
  s.saveChatSnapshot("vote", "a", { id: "a" });
  vi.runAllTimers();
  expect(storage().readChatSnapshot("vote", "a")).toEqual({ id: "a" });
});

it("投票热缓存跟随会话、撤销和过期失效，重复挂载不再读取存储", () => {
  const s = storage();
  s.saveChatSnapshot("vote", "v", { title: "已加载" });
  vi.runAllTimers();
  const get = vi.spyOn(disk, "get");
  try {
    expect(s.readChatSnapshot("vote", "v")).toEqual({ title: "已加载" });
    expect(get).not.toHaveBeenCalled();
    owner = "user-b";
    expect(s.readChatSnapshot("vote", "v")).toBeNull();
    owner = "user-a";
    vi.advanceTimersByTime(86400001);
    expect(s.readChatSnapshot("vote", "v")).toBeNull();
    s.saveChatSnapshot("vote", "v", { title: "更新" });
    vi.runAllTimers();
    s.dropChatSnapshot("vote", "v");
    expect(s.readChatSnapshot("vote", "v")).toBeNull();
  } finally { get.mockRestore(); }
});

it.each(["vote", "calendar", "task", "meeting"])("%s 在落盘前和重挂时均直接使用最新卡片，撤销后不再显示", kind => {
  const s = storage();
  s.saveChatSnapshot(kind, "1", { status: 2 });
  vi.runAllTimers();
  s.saveChatSnapshot(kind, "1", { status: 3 });
  const get = vi.spyOn(disk, "get");
  try {
    expect(s.readChatSnapshot(kind, "1")).toEqual({ status: 3 });
    expect(get).not.toHaveBeenCalled();
    vi.runAllTimers();
    const restarted = storage();
    expect(restarted.readChatSnapshot(kind, "1")).toEqual({ status: 3 });
    get.mockClear();
    expect(restarted.readChatSnapshot(kind, "1")).toEqual({ status: 3 });
    expect(get).not.toHaveBeenCalled();
    restarted.dropChatSnapshot(kind, "1");
    expect(restarted.readChatSnapshot(kind, "1")).toBeNull();
  } finally { get.mockRestore(); }
});

it("多种卡片共用内存上限，淘汰后仍能从当前会话的磁盘恢复", () => {
  const s = storage();
  s.saveChatSnapshot("vote", "1", { title: "投票" });
  for (let i = 0; i < 32; i++) s.saveChatSnapshot("task", String(i), { title: "任务" });
  vi.runAllTimers();
  const get = vi.spyOn(disk, "get");
  try {
    expect(s.readChatSnapshot("vote", "1")).toEqual({ title: "投票" });
    expect(get).toHaveBeenCalledTimes(1);
    expect(s.readChatSnapshot("task", "1")).toEqual({ title: "任务" });
    expect(get).toHaveBeenCalledTimes(1);
  } finally { get.mockRestore(); }
});

it("群信息重进复用最近网格，截断的预览不覆盖全量名单，切账号及失效后不再展示", () => {
  const api = loadUtsClass("utils/im/convMembersCache.uts",
    "({ readMemberGridPreview, saveMemberGridPreview, invalidateCachedConvMembers, setCachedConvMembers, getCachedConvMembers })",
    { ...storage(), getImSessionStamp: () => owner });
  const records = Array.from({ length: 100 }, (_, i) =>
    ({ userId: String(i), avatar: "/api/user/avatar/" + i, name: "A", nickName: "B", role: 3 }));
  api.saveMemberGridPreview("g", records, 19, owner);
  expect(api.readMemberGridPreview("g", 19)).toHaveLength(19);
  expect(api.readMemberGridPreview("g", 15)[0]).toEqual({ userId: "0", avatar: "/api/user/avatar/0", name: "A", nickName: "B" });
  expect(api.getCachedConvMembers("g")).toBeNull();
  expect(api.readMemberGridPreview("other", 19)).toEqual([]);
  api.setCachedConvMembers("g", records.slice(1));
  expect(api.readMemberGridPreview("g", 15)[0].userId).toBe("1");
  api.saveMemberGridPreview("g", records, 19, owner);
  expect(api.getCachedConvMembers("g")).toHaveLength(99);
  api.invalidateCachedConvMembers("g");
  expect(api.readMemberGridPreview("g", 19)).toEqual([]);
  api.saveMemberGridPreview("g", records, 19, owner);
  vi.advanceTimersByTime(300001);
  expect(api.readMemberGridPreview("g", 19)).toEqual([]);
  api.saveMemberGridPreview("g", records, 19, owner);
  owner = "user-b";
  api.saveMemberGridPreview("g", records, 19, "user-a");
  expect(api.readMemberGridPreview("g", 19)).toEqual([]);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("退出只整库清一次并取消待写，单独切站仍删旧快照 %s", platform => {
  const uni = {
    getStorageInfoSync: vi.fn(() => ({ keys: [...disk.keys()] })),
    getStorageSync: (key: string) => disk.get(key),
    setStorageSync: (key: string, value: string) => disk.set(key, value),
    removeStorageSync: vi.fn((key: string) => disk.delete(key)),
    clearStorageSync: vi.fn(() => disk.clear()),
  };
  const snapshots = loadUtsClass("utils/im/chatSnapshots.uts", "({saveChatSnapshot, clearChatSnapshots, readChatSnapshot})",
    { uni, getPersistentAuthSessionId: () => owner, readStorageString: (key: string) => disk.get(key) ?? "" }, platform);
  const clearLists = loadUtsClass("utils/im/imListCache.uts", "clearImListCache", { uni }, platform);
  const scoped = loadUtsClass("utils/installScopedStorage.uts", "({snapshotInstallScopedStorage, restoreInstallScopedStorage})", { uni }, platform);
  const invalidateImSession = loadUtsClass("utils/im/imSessionScope.uts", "invalidateImSession", {
    clearNativePushSession: vi.fn(),
    eventBus: { emit: (_event: string, clearing: boolean) => {
      snapshots.clearChatSnapshots(clearing);
      clearLists(clearing);
    } },
  }, platform);
  disk.set("NUWAX_API_BASE_URL", "https://site.test");
  disk.set("im_notify_permission_asked", "1");
  const logout = loadUtsClass("constants/config.uts", "clearStoragePreservingApiBaseUrl", { uni, ...scoped, invalidateImSession }, platform);
  for (let i = 0; i < 10000; i++) disk.set("IM_CHAT_V1_old_" + i, "data");
  disk.set("ACCESS_TOKEN", "old");
  snapshots.saveChatSnapshot("task", "a", { title: "old" });
  logout();
  vi.runAllTimers();
  expect(uni.clearStorageSync).toHaveBeenCalledOnce();
  expect(uni.getStorageInfoSync).not.toHaveBeenCalled();
  expect(uni.removeStorageSync).not.toHaveBeenCalled();
  expect(snapshots.readChatSnapshot("task", "a")).toBeNull();
  expect(Object.fromEntries(disk)).toEqual({ NUWAX_API_BASE_URL: "https://site.test", im_notify_permission_asked: "1" });
  disk.set("IM_CHAT_V1_page_1", "stale");
  disk.set("IM_LIST_CACHE_V1_CONTACTS", "stale");
  invalidateImSession();
  expect(disk.size).toBe(2);
  expect(uni.clearStorageSync).toHaveBeenCalledOnce();
});
