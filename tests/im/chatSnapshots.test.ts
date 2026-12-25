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
    "({ getCachedChatRecords, setCachedChatRecords, getCachedChatHasMore, setCachedChatScroll, getCachedChatScroll, invalidateCachedChatRecords, patchCachedChatReaction })",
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
  for (let i = 0; i < 17; i++) s.saveChatSnapshot("page", String(i), { records: [{ convId: "x", msgId: "1" }] });
  vi.runAllTimers();
  expect(s.readChatSnapshot("page", "0")).toBeNull();
  expect(s.readChatSnapshot("page", "16")).toBeTruthy();
  expect(chat().getCachedChatRecords("16")).toBeNull();
  expect(s.readChatSnapshot("vote", "1")).toEqual({ title: "latest" });
  s.saveChatSnapshot("vote", "1", { title: "x".repeat(25000) });
  vi.runAllTimers();
  expect(s.readChatSnapshot("vote", "1")).toBeNull();
  vi.advanceTimersByTime(86400001);
  expect(s.readChatSnapshot("page", "16")).toBeNull();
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

it("整屏预拉读写不淘汰已打开会话的锚点，写盘之前也可立即进入，撤回立即失效", () => {
  const c = chat();
  const page = (convId: string) => [{ convId, msgId: "1" }];
  for (const id of ["a", "b", "c"]) {
    c.setCachedChatRecords(id, page(id), true);
    c.setCachedChatScroll(id, { anchorId: "1", distBottom: 80 });
  }
  for (let i = 0; i < 11; i++) c.setCachedChatRecords(String(i), page(String(i)), false, true);
  expect(c.getCachedChatRecords("0", true)).toEqual(page("0"));
  c.invalidateCachedChatRecords("1");
  expect(c.getCachedChatRecords("1")).toBeNull();
  vi.runAllTimers();
  for (let i = 2; i < 11; i++) expect(c.getCachedChatRecords(String(i), true)).toEqual(page(String(i)));
  for (const id of ["a", "b", "c"]) expect(c.getCachedChatScroll(id)?.distBottom).toBe(80);
  expect(c.getCachedChatRecords("0")).toEqual(page("0"));
  expect(c.getCachedChatHasMore("0")).toBe(false);
  expect(c.getCachedChatScroll("a") == null).toBe(true);
});
