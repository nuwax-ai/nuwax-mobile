import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { ImForwardItem, ImForwardSession, isValidImForwardTargets } from "@/utils/im/imForwardSession";
import { parseImLocationCard } from "@/utils/im/imLocationCard";
import { parseImTaskLinks } from "@/utils/im/imTaskCard";
import { buildForwardSnapshot } from "@/pages/message/components/chat-view-model/forward-snapshot.uts";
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
