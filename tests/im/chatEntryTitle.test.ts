import { expect, it, vi } from "vitest";
import { chatTimelineImports, loadUtsClass } from "./runtimeHarness";

function fixture(platform: string) {
  let account = "first";
  const records = [
    { convId: "other", name: "无关会话" },
    { convId: "group", name: "缓存群名" },
    { convId: "direct", peerName: "昵称", peerUserId: "23", peerTag: "LocalAssistant" },
  ];
  const storage = vi.fn(() => JSON.stringify({ v: 1, s: "first", at: Date.now(), records }));
  const cache = loadUtsClass("utils/im/imListCache.uts", "({ readImConvCache, readString, readNumber, readBool })", {
    uni: { getStorageSync: storage }, getAuthSessionIdentity: () => account,
  }, platform);
  const Session = loadUtsClass("pages/message/components/chat-view-runtime/chat-session.uts", "ChatSession", {
    ...chatTimelineImports, ...cache, getImSessionStamp: () => account,
    getCachedContactRemarks: () => new Map([["23", "我的备注"]]),
    apiImConvDetail: async () => ({ code: 0, data: { name: "最新群名" } }),
    apiResCode: res => res.code, apiResData: res => res.data, SUCCESS_CODE: 0,
    readChatPeerAgentId: () => 0, bindChatMuteState: vi.fn(),
  }, platform);
  function open(convId: string, name = "", peerTag = "") {
    const session = new Session({});
    session.prefetchChatGuides = session.applyGroupMemberCount = session.scheduleMuteExpiry = vi.fn();
    session.applyEntryIdentity({ convId, name, peerTag, convType: convId === "group" ? "2" : "1" });
    return session;
  }
  return { storage, open, switchAccount: () => { account = "second"; } };
}

it.each(["APP-IOS", "APP-ANDROID", "APP-HARMONY"])("%s 缺名时以当前账号的会话缓存补标题，允许详情更新", async platform => {
  const f = fixture(platform);
  const group = f.open("group");
  expect(group.titleName.value).toBe("缓存群名");
  expect(f.storage).toHaveBeenCalledTimes(1);
  await group.loadConvInfo();
  expect(group.titleName.value).toBe("最新群名");
  const direct = f.open("direct");
  expect(direct.titleName.value).toBe("我的备注");
  expect(direct.peerTag.value).toBe("LocalAssistant");
  expect(f.open("missing").titleName.value).toBe("");
  f.switchAccount();
  expect(f.open("group").titleName.value).toBe("");
});

it("正常列表入口保留名称和角色，只有明确刷新才覆盖", async () => {
  const f = fixture("APP-IOS");
  const session = f.open("group", "列表群名", "tag");
  expect(f.storage).not.toHaveBeenCalled();
  await session.loadConvInfo();
  expect(session.titleName.value).toBe("列表群名");
  await session.loadConvInfo(true);
  expect(session.titleName.value).toBe("最新群名");
});
