import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { ImForwardItem, ImForwardSession, isValidImForwardTargets } from "@/utils/im/imForwardSession";
import { parseImLocationCard } from "@/utils/im/imLocationCard";
import { parseImTaskLinks } from "@/utils/im/imTaskCard";
import { buildForwardSnapshot, forwardMediaUrlOf } from "@/pages/message/components/chat-view-model/forward-snapshot.uts";
import { CachedMyInfo } from "@/utils/im/myInfoCache";
import { buildFavoriteForwardItems } from "@/utils/favoriteForward.uts";
import { FavoriteRow } from "@/utils/favorite.uts";
import { locationEnvelope } from "@/utils/im/imLocationPicker.uts";

vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => "s" }));
vi.mock("@/utils/system", () => ({ navigateToPageOnce: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: vi.fn() }));
vi.mock("@/utils/im/currentUserId", () => ({ resolveMyUserId: () => "", ensureMyUserIdReady: async () => "" }));
vi.mock("@/utils/i18n", () => ({ t: (key: string) => key, emptyI18nParams: () => new Map() }));

afterEach(() => vi.useRealTimers());

function locationForwardSession() {
  const open = vi.fn();
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ImForwardSession, buildForwardSnapshot, openImForward: open, parseImTaskLinks,
  }, "APP-ANDROID");
  const view = {
    session: {
      convId: { value: "100" },
      myUserId: { value: "1" },
      myDisplayName: { value: "我" },
      myAvatar: { value: "https://cdn/me.png" },
    },
    presentation: { isMine: () => false, isConfirmedRow: () => true, mergePreviewTextOf: () => "[位置]" },
    media: { chatMediaOrigins: new Map() },
  };
  const row = Object.assign(new ImMsgRow(), {
    msgId: "200", msgType: "location", senderId: "1", senderName: "发送人", sendTime: 123,
    status: 1, locationValid: true,
    location: parseImLocationCard({ latitude: 30.5, longitude: 104.1, name: "广场", address: "成都" }),
  });
  const actions = new Actions(view);
  actions.handleActionForward(row);
  return { actions, row, session: open.mock.calls[0]?.[0] as ImForwardSession, open };
}

it("位置长按转发保留源消息身份，坐标异常、撤回和未确认消息不提供转发", () => {
  const { actions, row, session, open } = locationForwardSession();
  expect(session).toMatchObject({ mode: "single", sourceConvId: "100", lockedConvId: "",
    items: [{ msgId: "200", msgType: "location" }] });
  for (const change of [{ locationValid: false }, { revoked: true }, { status: 0 }, { sendTime: 0 }]) {
    actions.handleActionForward({ ...row, ...change });
  }
  expect(open).toHaveBeenCalledOnce();
});

function submitLocation(session: ImForwardSession, failures: unknown[] = [], extra: Record<string, unknown> = {}) {
  const page = readFileSync("subpackages/pages/im-forward/im-forward.uvue", "utf8");
  const body = page.slice(page.indexOf("  async function handleSubmit()"), page.indexOf("\n  onLoad("));
  const forward = vi.fn(async () => ({ code: "0000", data: { failures } }));
  const createP2p = vi.fn(async () => ({ code: "0000", data: { convId: "400" } }));
  const notify = vi.fn();
  const toast = vi.fn();
  const state = {
    session: { value: session }, sending: { value: false },
    selectedKeys: { value: ["c:300", "u:2"] }, commentText: { value: "" }, notifiedConvIds: [],
    findRowByKey: (key: string) => key === "c:300" ? { kind: "conv", convId: "300", convType: 2 }
      : { kind: "user", userId: "2" },
    isValidImForwardTargets, apiImForwardMsg: forward, apiImCreateP2pConversation: createP2p,
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data, SUCCESS_CODE: "0000",
    readString: (obj: any, key: string) => String(obj[key] ?? ""),
    notifyConversationListRefresh: notify, uni: { showToast: toast }, t: (key: string) => key,
    grantForwardRepoDocs: vi.fn(), grantForwardRepoDocsForItems: vi.fn(),
    setTimeout, handleBack: vi.fn(),
    ...extra,
  };
  const code = transformSync(body, { loader: "ts" }).code;
  const submit = new Function(...Object.keys(state), code + ";return handleSubmit;")(...Object.values(state));
  return { submit, forward, createP2p, notify, toast };
}

it("位置转发页对群和用户派发原消息，接收消息仍可解码为位置卡片", async () => {
  vi.useFakeTimers();
  const { session, row } = locationForwardSession();
  const flow = submitLocation(session);
  await flow.submit();
  expect(flow.createP2p).toHaveBeenCalledWith("2");
  expect(flow.forward.mock.calls).toEqual([["100", "200", ["300"]], ["100", "200", ["400"]]]);
  expect(flow.notify.mock.calls).toEqual([["300"], ["400"]]);
  expect(flow.toast).toHaveBeenCalledWith({ title: "Mobile.Message.forwardDone", icon: "none" });

  // The /forward contract copies msgType and body to each destination.
  const decode = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "decodeMessageRecord", {
    ImMsgRow, parseImLocationCard, applyChatRichText: () => {}, parseAgentStatusDetail: () => [],
    aggregateAgentStatus: () => ({ has: false }),
  });
  for (const convType of [1, 2]) {
    const received = decode({ convType, msgType: "location", body: row.location, originMsgId: row.msgId }, [], () => "");
    expect(received.locationValid).toBe(true);
    expect(received.location).toEqual(row.location);
  }
});

it("收藏位置转发给群和用户时发送真实 location 消息，接收端可渲染位置卡片", async () => {
  vi.useFakeTimers();
  const row = Object.assign(new FavoriteRow(), { id: "148", itemType: "location", title: "体育馆" });
  const session = new ImForwardSession();
  session.mode = "favorite";
  session.favorites = buildFavoriteForwardItems(row, { itemType: "location", source: "im", content: {
    lat: 30.5, lng: 104.1, coordType: "gcj02", name: "体育馆", address: "示例路",
  } });
  const request = vi.fn(async () => ({ code: "0000" }));
  const sendImPlace = loadUtsClass("servers/imLocation.uts", "sendImPlace", {
    request, locationEnvelope, getImDeviceId: () => "device",
  });
  const text = vi.fn();
  const flow = submitLocation(session, [], { sendImPlace, generateUUID: () => "client", apiImSendTextMsg: text });
  await flow.submit();
  expect(text).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(2);
  const decode = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "decodeMessageRecord", {
    ImMsgRow, parseImLocationCard, applyChatRichText: () => {}, parseAgentStatusDetail: () => [],
    aggregateAgentStatus: () => ({ has: false }),
  });
  expect(request.mock.calls.map(([options]) => JSON.parse(options.data).convId)).toEqual([300, 400]);
  for (const [options] of request.mock.calls) {
    expect(options.url).toBe("/api/instant-message/messages");
    const sent = JSON.parse(options.data);
    expect(sent).toMatchObject({ msgType: "location", body: {
      latitude: 30.5, longitude: 104.1, name: "体育馆", address: "示例路", provider: "amap",
    } });
    expect(decode(sent, [], () => "")).toMatchObject({ locationValid: true,
      location: { latitude: 30.5, longitude: 104.1, name: "体育馆", address: "示例路" } });
  }
  expect(flow.notify.mock.calls).toEqual([["300"], ["400"]]);
});

it("位置转发的单个目标失败时保留其他目标结果并提示部分失败", async () => {
  vi.useFakeTimers();
  const session = new ImForwardSession();
  session.sourceConvId = "100";
  session.items = [Object.assign(new ImForwardItem(), { msgId: "200", msgType: "location" })];
  const flow = submitLocation(session);
  flow.forward.mockResolvedValueOnce({ code: "0000", data: { failures: [{ convId: "300" }] } });
  await flow.submit();
  expect(flow.notify.mock.calls).toEqual([["400"]]);
  expect(flow.toast).toHaveBeenCalledWith({ title: "Mobile.Message.forwardPartialFail", icon: "none" });
});

it("合并转发快照与发送请求携带发言人 senderId、senderType", () => {
  const row = Object.assign(new ImMsgRow(), {
    msgId: "200", msgType: "text", bodyText: "你好", senderId: "12345", senderType: 2,
    senderName: "小屿", sendTime: 123, status: 1,
  });
  const snapshot = buildForwardSnapshot(row, new Map(), () => "你好");
  const page = readFileSync("subpackages/pages/im-forward/im-forward.uvue", "utf8");
  const helpers = page.slice(page.indexOf("  function isDecimalDigits"), page.indexOf("  /** 当前列表里按 key 找行"));
  const buildItemsJson = new Function(`${transformSync(helpers, { loader: "ts" }).code};return buildItemsJson;`)();
  const items = JSON.parse(buildItemsJson([snapshot]));
  expect(items[0]).toMatchObject({
    senderId: 12345, senderType: 2, senderName: "小屿", msgType: "text", text: "你好",
  });
});

it("合并转发快照对我方本地行的空发送者回落当前用户资料", () => {
  const row = Object.assign(new ImMsgRow(), {
    msgId: "local-c1", msgType: "image", imageUrl: "https://cdn/x.png", senderId: "",
    senderName: "", senderAvatar: "", sendTime: 123, status: 1, local: true,
  });
  const snapshot = buildForwardSnapshot(row, new Map(), () => "[图片]", "我", "https://cdn/me.png", "99");
  expect(snapshot).toMatchObject({
    senderId: "99", senderName: "我", senderAvatar: "https://cdn/me.png", msgType: "image",
  });
});

it("合并转发遇到不可跨设备的头像时回落服务端头像，保留可用的历史头像", () => {
  const localAvatar = "file:///data/storage/me.png";
  const row = Object.assign(new ImMsgRow(), { senderName: "原昵称", senderAvatar: localAvatar });
  const fallback = "https://cdn/me.png";
  expect(buildForwardSnapshot(row, new Map(), () => "", "新昵称", fallback)).toMatchObject({
    senderName: "原昵称", senderAvatar: fallback,
  });
  const origins = new Map([[localAvatar, "https://cdn/old.png"]]);
  expect(buildForwardSnapshot(row, origins, () => "", "新昵称", fallback).senderAvatar).toBe("https://cdn/old.png");
});

it.each(["first-forward", "cancel", "switch-account"])("刚回复后混选合并转发时处理 %s", async (result) => {
  const open = vi.fn();
  let complete!: () => void;
  const refreshMyUserInfoCache = vi.fn();
  const apiImMsgDetail = vi.fn(async () => {
    await new Promise<void>((resolve) => { complete = resolve; });
    return { code: "0000", data: { msgId: "1", convId: "100", senderType: 1,
      senderId: "99", senderName: "本人", senderAvatar: "https://cdn/me.png" } };
  });
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ImForwardSession, buildForwardSnapshot, forwardMediaUrlOf, openImForward: open, parseImTaskLinks, CachedMyInfo,
    getCachedMyInfo: () => null, getMyUserIdSync: () => "98", refreshMyUserInfoCache, apiImMsgDetail,
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data, SUCCESS_CODE: "0000",
    readString: (obj: any, key: string) => String(obj[key] ?? ""),
  }, "APP-HARMONY");
  const row = (msgId: string, msgType: string, senderId: string, fields = {}) => Object.assign(new ImMsgRow(), {
    msgId, msgType, senderId, sendTime: 123, status: 1, ...fields,
  });
  const isChatCurrent = vi.fn(() => true);
  const actions = new Actions({
    session: { convId: { value: "100" }, myUserId: { value: "" }, myDisplayName: { value: "" },
      myAvatar: { value: "" }, pageVisible: true, isChatCurrent },
    gestures: { pageTapSwallowed: () => false },
    presentation: { isConfirmedRow: () => true, mergePreviewTextOf: () => "" },
    media: { chatMediaOrigins: new Map() },
    timeline: { refreshNewMsgTipCount: vi.fn(), messages: { value: [
      row("1", "text", "98", { local: true }), row("2", "image", "", { local: true }),
      row("3", "rich_text", "98", { local: true, senderName: "暂存名称", senderAvatar: "https://cdn/stale.png" }),
      row("4", "text", "77", { senderName: "对方", senderAvatar: "https://cdn/peer.png" }),
      row("5", "text", "99", { senderName: "智能体", senderType: 2 }),
    ] } },
  });
  actions.multiSelectMode.value = true;
  actions.multiSelectedIds.value = ["5", "4", "3", "2", "1"];
  const pending = actions.handleMultiForward("merge");
  await actions.handleMultiForward("merge");
  expect(apiImMsgDetail).toHaveBeenCalledExactlyOnceWith("100", "1", 4000);
  expect(refreshMyUserInfoCache).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  if (result === "cancel") actions.exitMultiSelect();
  if (result === "switch-account") isChatCurrent.mockReturnValue(false);
  complete();
  await pending;
  if (result !== "first-forward") {
    expect(open).not.toHaveBeenCalled();
    return;
  }
  expect(open).toHaveBeenCalledOnce();
  const items = open.mock.calls[0][0].items as ImForwardItem[];
  expect(items.map(({ senderId, senderName, senderAvatar }) => [senderId, senderName, senderAvatar])).toEqual([
    ["99", "本人", "https://cdn/me.png"], ["99", "本人", "https://cdn/me.png"], ["99", "本人", "https://cdn/me.png"],
    ["77", "对方", "https://cdn/peer.png"], ["99", "智能体", ""],
  ]);
});
