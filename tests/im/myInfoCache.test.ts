import { expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function boot() {
  let stamp = "session-a";
  const mod = loadUtsClass("utils/im/myInfoCache.uts", "({ getCachedMyInfo, setCachedMyInfo })", {
    getImSessionStamp: () => stamp,
  });
  return { ...mod, switchAccount: (next: string) => { stamp = next; } };
}

it("setCachedMyInfo 保留 userName：只改头像的写入不冲掉账号，换号后清空", () => {
  const c = boot();
  c.setCachedMyInfo("u1", "昵称", "a.png", "fengfei");
  c.setCachedMyInfo("u1", "昵称", "b.png");
  expect(c.getCachedMyInfo()).toMatchObject({ userId: "u1", avatar: "b.png", userName: "fengfei" });
  c.setCachedMyInfo("u2", "别人", "c.png");
  expect(c.getCachedMyInfo()).toMatchObject({ userId: "u2", userName: "" });
});

it("换会话戳后缓存失效，重新写入才生效", () => {
  const c = boot();
  c.setCachedMyInfo("u1", "昵称", "a.png", "fengfei");
  c.switchAccount("session-b");
  expect(c.getCachedMyInfo()).toBeNull();
  c.setCachedMyInfo("u2", "别人", "c.png", "other");
  expect(c.getCachedMyInfo()).toMatchObject({ userId: "u2", userName: "other" });
});

it("空 userId 不写入", () => {
  const c = boot();
  c.setCachedMyInfo("", "x", "y", "z");
  expect(c.getCachedMyInfo()).toBeNull();
});
