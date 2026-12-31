import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";

function fixture(platform: string, synced: string) {
  let stamp = "first";
  let cache: { userId: string, displayName: string, avatar: string } | null = null;
  let reject!: (reason: Error) => void;
  let finish!: (data: unknown) => void;
  const request = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const setCachedMyInfo = vi.fn();
  const storage = new Map([["access", stamp], ["NUWAX_IM_MY_USER_ID_TOKEN", stamp], ["NUWAX_IM_MY_USER_ID", synced]]);
  const getMyUserIdSync = loadUtsClass("utils/imNoticeBar.uts", "getMyUserIdSync", {
    ref: chatTimelineImports.ref, ACCESS_TOKEN: "access", uni: { getStorageSync: (key: string) => storage.get(key) },
  }, platform);
  const scope = {
    ...chatTimelineImports, getImSessionStamp: () => stamp,
    getCachedMyInfo: () => cache, getMyUserIdSync, setCachedMyInfo,
    apiUserInfo: () => request, SUCCESS_CODE: 200, apiResCode: () => 200, apiResData: (r: unknown) => r,
    readString: (o: Record<string, unknown>, k: string) => String(o[k] ?? ""),
  };
  const Session = loadUtsClass("pages/message/components/chat-view-runtime/chat-session.uts", "ChatSession", scope, platform);
  const Presentation = loadUtsClass("pages/message/components/chat-view-runtime/chat-presentation.uts", "ChatPresentation", scope, platform);
  const session = new Session({ media: { resolveChatAvatarUrl: vi.fn() } });
  const presentation = new Presentation({ session, messageActions: { pinInfoOf: () => null } });
  return {
    session, finish, setCachedMyInfo,
    side: (senderId: string, local = false) => presentation.rowCls({ senderId, local }),
    changeAccount() {
      stamp = "second";
      storage.set("access", stamp);
      return new Session({ media: { resolveChatAvatarUrl: vi.fn() } });
    },
    hydrate() { cache = { userId: "42", displayName: "me", avatar: "photo" }; },
    fail() { reject(new Error("offline")); },
  };
}

for (const platform of ["APP-ANDROID", "APP-IOS", "APP-HARMONY"]) {
  it(platform + " 冷启动读出同一登录态的 ID，资料未到或缺少 ID都不改变方向", async () => {
    const f = fixture(platform, "42");
    const pending = f.session.loadMyInfo();
    expect(f.side("42")).toBe("chat-row--mine");
    expect(f.side("43")).toBe("");
    f.finish({ nickName: "incomplete" });
    await pending;
    expect(f.side("42")).toBe("chat-row--mine");
    expect(f.setCachedMyInfo).not.toHaveBeenCalled();
  });

  it(platform + " 冷启动资料服务不可用时保留本人侧，换号后拒用旧登录 ID", async () => {
    const f = fixture(platform, "42");
    const pending = f.session.loadMyInfo();
    f.fail();
    await pending;
    expect(f.side("42")).toBe("chat-row--mine");
    const switched = fixture(platform, "42");
    const nextSession = switched.changeAccount();
    const other = nextSession.loadMyInfo();
    switched.fail();
    await other;
    expect(nextSession.myUserId.value).toBe("");
  });

  it(platform + " 资料请求失败时重查并发就绪的身份，未知发送者不误判为本人", async () => {
    const f = fixture(platform, "");
    const pending = f.session.loadMyInfo();
    expect(f.side("")).toBe("");
    expect(f.side("", true)).toBe("chat-row--mine");
    f.hydrate();
    f.fail();
    await pending;
    expect(f.side("42")).toBe("chat-row--mine");
    expect(f.side("43")).toBe("");
  });

  it(platform + " 切换登录后丢弃旧页面的迟到回包", async () => {
    const f = fixture(platform, "");
    const pending = f.session.loadMyInfo();
    f.changeAccount();
    f.finish({ id: 42, avatar: "old" });
    await pending;
    expect(f.side("42")).toBe("");
    expect(f.setCachedMyInfo).not.toHaveBeenCalled();
  });
}
