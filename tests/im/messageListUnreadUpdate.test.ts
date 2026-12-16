import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const IM_OP = {
  CONNECT_ACK: 1001, CONNECT_REJECT: 1002, MSG_RECV: 3002, MSG_REVOKE: 3004, MSG_EDIT: 3005,
  MSG_AGENT_STATUS: 3006, MSG_CUSTOM_EVENT: 3007, MSG_REACTION: 3008,
  READ_NOTIFY: 4001, READ_NOTIFY_AGG: 4002, CONV_UPDATE: 6000, CONV_UNREAD: 6001,
  CONTACT_UPDATE: 8000, KICK: 9000, ERROR: 9001,
};

function loadBridge() {
  const emitted: Array<{ event: string; payload: any }> = [];
  const api = loadUtsClass(
    "utils/im/imWsEventBridge.uts",
    "({ dispatchImEnvelope, IM_EVENT })",
    {
      eventBus: { emit: (event: string, payload: any) => emitted.push({ event, payload }) },
      IM_OP,
      imFormatId: (value: any) => `${value ?? ""}`,
      isRetryableRejectCode: () => false,
      trackDiagnostic: () => {},
    },
  );
  return { ...api, emitted };
}

const source = readFileSync("pages/message/message-content.uvue", "utf8");
function extractFn(name: string): string {
  const start = source.indexOf(`  function ${name}(`);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

function loadMessageReceivedHandler(options: { viewedSeq?: Record<string, number> } = {}) {
  const viewed = options.viewedSeq ?? {};
  let conversations = {
    value: [
      { convId: "c1", lastMsgSeq: 10, lastMsgAt: 100, lastMsgDigest: "旧消息", unreadCount: 0, topFlag: false },
      { convId: "c2", lastMsgSeq: 5, lastMsgAt: 50, lastMsgDigest: "另一个会话", unreadCount: 2, topFlag: false },
    ],
  };
  const code = transformSync(
    `${extractFn("insertConvRowPromoted")}\n${extractFn("handleImMessageReceived")}\nreturn handleImMessageReceived;`,
    { loader: "ts" },
  ).code;
  const scheduleConvRefresh = vi.fn();
  const fn = new Function(
    "conversations", "messagePageDisposed", "messagePageVisible", "isAppInBackground",
    "seenMessageIds", "seenMessageOrder", "convRevision", "scheduleConvRefresh",
    "findConvRowById", "cloneConvRow", "unreadAfterLocalView", "chatDraftHasContent",
    "readString", "readNumber",
    code,
  )(
    conversations as any,
    false,
    { value: true },
    () => false,
    new Set<string>(),
    [] as string[],
    0,
    scheduleConvRefresh,
    (convId: string) => (conversations.value as any[]).find((row) => row.convId === convId) ?? null,
    (row: any) => ({ ...row }),
    (_convId: string, unread: number, latestSeq: number) =>
      (viewed[_convId] != null && latestSeq <= viewed[_convId] ? 0 : unread),
    () => false,
    (obj: any, key: string) => `${obj[key] ?? ""}`,
    (obj: any, key: string, fallback: number) => (typeof obj[key] === "number" ? obj[key] : fallback),
  );
  return { fn, conversations, scheduleConvRefresh };
}

describe("IM WS unread 契约透传", () => {
  it("MSG_RECV 透传服务端按设备渲染的 convDigest.unreadCount 与 lastMsgSeq", () => {
    const bridge = loadBridge();
    bridge.dispatchImEnvelope({
      op: IM_OP.MSG_RECV,
      reqId: "",
      body: {
        msgId: 9, convId: 7, seq: 11, digest: "新消息", sendTime: 200,
        convDigest: { convId: 7, lastMsgSeq: 11, unreadCount: 3 },
      },
    } as any);
    const payload = bridge.emitted.find((e) => e.event === bridge.IM_EVENT.MessageReceived)?.payload;
    expect(payload.convDigestUnread).toBe(3);
    expect(payload.convDigestLastMsgSeq).toBe(11);
  });

  it("MSG_RECV 的 convDigest.unreadCount 缺省时保持 null（不能用 0 伪造）", () => {
    const bridge = loadBridge();
    bridge.dispatchImEnvelope({
      op: IM_OP.MSG_RECV,
      reqId: "",
      body: { msgId: 9, convId: 7, seq: 11, convDigest: { convId: 7, lastMsgSeq: 11 } },
    } as any);
    const payload = bridge.emitted.find((e) => e.event === bridge.IM_EVENT.MessageReceived)?.payload;
    expect(payload.convDigestUnread).toBeNull();
    expect(payload.convDigestLastMsgSeq).toBe(11);
  });

  it("CONV_UNREAD 透传 lastMsgSeq，供列表丢弃乱序旧帧", () => {
    const bridge = loadBridge();
    bridge.dispatchImEnvelope({
      op: IM_OP.CONV_UNREAD,
      reqId: "",
      body: { convId: 7, unreadCount: 0, readSeq: 11, lastMsgSeq: 11 },
    } as any);
    const payload = bridge.emitted.find((e) => e.event === bridge.IM_EVENT.ConversationUnread)?.payload;
    expect(payload.unreadCount).toBe(0);
    expect(payload.lastMsgSeq).toBe(11);
  });
});

describe("消息列表收到新消息时的行未读更新", () => {
  it("直接采用 convDigest.unreadCount 更新行角标，并同步摘要/时间/置顶", () => {
    const h = loadMessageReceivedHandler();
    h.fn({ convId: "c1", msgId: "m1", seq: 11, sendTime: 200, digest: "新消息", convDigestUnread: 3, convDigestLastMsgSeq: 11 });
    expect(h.conversations.value[0]).toMatchObject({
      convId: "c1", lastMsgSeq: 11, lastMsgAt: 200, lastMsgDigest: "新消息", unreadCount: 3,
    });
  });

  it("unreadCount 缺省（服务端没算）时保持本地值", () => {
    const h = loadMessageReceivedHandler();
    h.fn({ convId: "c2", msgId: "m2", seq: 6, sendTime: 200, digest: "新消息", convDigestLastMsgSeq: 6 });
    const row = h.conversations.value.find((item: any) => item.convId === "c2");
    expect(row.unreadCount).toBe(2);
    expect(row.lastMsgSeq).toBe(6);
  });

  it("本地已查看水位覆盖旧消息未读，但更新的消息仍保留未读", () => {
    const viewed = loadMessageReceivedHandler({ viewedSeq: { c1: 11 } });
    viewed.fn({ convId: "c1", msgId: "m3", seq: 11, sendTime: 200, digest: "已看", convDigestUnread: 1, convDigestLastMsgSeq: 11 });
    expect(viewed.conversations.value[0].unreadCount).toBe(0);

    const fresh = loadMessageReceivedHandler({ viewedSeq: { c1: 10 } });
    fresh.fn({ convId: "c1", msgId: "m4", seq: 11, sendTime: 200, digest: "新消息", convDigestUnread: 1, convDigestLastMsgSeq: 11 });
    expect(fresh.conversations.value[0].unreadCount).toBe(1);
  });
});

describe("角标与列表未读对账 / 隐藏期联系人更新欠账", () => {
  function loadBadgeReconcile(options: { badge: number; rows: any[]; loaded?: boolean }) {
    const code = transformSync(
      `${extractFn("badgeUnreadMissingInList")}\n${extractFn("reconcileListUnreadWithBadge")}\n` +
      "return { badgeUnreadMissingInList, reconcileListUnreadWithBadge };",
      { loader: "ts" },
    ).code;
    const scheduleConvRefresh = vi.fn();
    const api = new Function(
      "conversations", "imUnreadCount", "convLoaded", "messagePageDisposed",
      "messagePageVisible", "isAppInBackground", "scheduleConvRefresh",
      code,
    )(
      { value: options.rows },
      { value: options.badge },
      { value: options.loaded !== false },
      false,
      { value: true },
      () => false,
      scheduleConvRefresh,
    );
    return { ...api, scheduleConvRefresh };
  }

  it("角标 > 0 但已加载列表没有未免打扰未读时触发静默刷新", () => {
    const h = loadBadgeReconcile({ badge: 1, rows: [
      { convId: "c1", unreadCount: 0, dnd: false },
      { convId: "c2", unreadCount: 2, dnd: true },
    ] });
    expect(h.badgeUnreadMissingInList()).toBe(true);
    h.reconcileListUnreadWithBadge();
    expect(h.scheduleConvRefresh).toHaveBeenCalledTimes(1);
  });

  it("列表已有未免打扰未读或角标为 0 时不刷", () => {
    const hasUnread = loadBadgeReconcile({ badge: 1, rows: [{ convId: "c1", unreadCount: 1, dnd: false }] });
    expect(hasUnread.badgeUnreadMissingInList()).toBe(false);
    const noBadge = loadBadgeReconcile({ badge: 0, rows: [] });
    expect(noBadge.badgeUnreadMissingInList()).toBe(false);
    const notLoaded = loadBadgeReconcile({ badge: 1, rows: [], loaded: false });
    expect(notLoaded.badgeUnreadMissingInList()).toBe(false);
  });

  it("隐藏/后台不触发对账刷新", () => {
    const code = transformSync(
      `${extractFn("badgeUnreadMissingInList")}\n${extractFn("reconcileListUnreadWithBadge")}\n` +
      "return reconcileListUnreadWithBadge;",
      { loader: "ts" },
    ).code;
    const scheduleConvRefresh = vi.fn();
    const run = new Function(
      "conversations", "imUnreadCount", "convLoaded", "messagePageDisposed",
      "messagePageVisible", "isAppInBackground", "scheduleConvRefresh",
      code,
    )(
      { value: [] }, { value: 1 }, { value: true }, false,
      { value: false }, () => false, scheduleConvRefresh,
    );
    run();
    expect(scheduleConvRefresh).not.toHaveBeenCalled();
  });

  it("CONTACT_UPDATE 在页面隐藏时记 convRefreshOwed（而非直接丢弃）", () => {
    const code = transformSync(
      `${extractFn("handleImContactUpdated")}\nreturn handleImContactUpdated;`,
      { loader: "ts" },
    ).code;
    const scheduleConvRefresh = vi.fn();
    const loadConversations = vi.fn();
    const loadContactNames = vi.fn();
    const visible = { value: false };
    const fn = new Function(
      "messagePageVisible", "isAppInBackground", "scheduleConvRefresh",
      "loadConversations", "loadContactNames",
      code,
    )(visible, () => false, scheduleConvRefresh, loadConversations, loadContactNames);
    fn({});
    expect(scheduleConvRefresh).toHaveBeenCalledTimes(1);
    expect(loadConversations).not.toHaveBeenCalled();
    visible.value = true;
    fn({});
    expect(loadConversations).toHaveBeenCalledTimes(1);
    expect(loadContactNames).toHaveBeenCalledWith(true);
  });
});
