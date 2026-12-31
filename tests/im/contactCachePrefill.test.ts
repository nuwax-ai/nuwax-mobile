import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function boot(stored: Record<string, string>, account = "first") {
  return loadUtsClass("utils/im/imListCache.uts", "({ readCachedContactItem })", {
    uni: { getStorageSync: (key: string) => stored[key] ?? null },
    getAuthSessionIdentity: () => account,
    apiResData: (res: any) => res?.data ?? null,
  }, "APP-IOS") as { readCachedContactItem: (userId: string) => any };
}

const items = [
  { userId: "23", status: "1", remark: "老同学", displayName: "老同学", userName: "fengfei", subjectType: 1 },
  { userId: "24", status: "1", displayName: "别人", userName: "other" },
];

it("首帧可从本地通讯录缓存取到对端整行（status/备注/用户名）", () => {
  const c = boot({ IM_LIST_CACHE_V1_CONTACTS: JSON.stringify({ v: 1, s: "first", at: Date.now(), items }) });
  expect(c.readCachedContactItem("23")).toMatchObject({
    status: "1", remark: "老同学", userName: "fengfei",
  });
  expect(c.readCachedContactItem("99")).toBeNull();
  expect(c.readCachedContactItem("")).toBeNull();
});

it("换账号或缓存过期不命中，避免串号", () => {
  const fresh = boot({ IM_LIST_CACHE_V1_CONTACTS: JSON.stringify({ v: 1, s: "first", at: Date.now(), items }) }, "second");
  expect(fresh.readCachedContactItem("23")).toBeNull();
  const stale = boot({
    IM_LIST_CACHE_V1_CONTACTS: JSON.stringify({ v: 1, s: "first", at: Date.now() - 25 * 60 * 60 * 1000, items }),
  });
  expect(stale.readCachedContactItem("23")).toBeNull();
});
