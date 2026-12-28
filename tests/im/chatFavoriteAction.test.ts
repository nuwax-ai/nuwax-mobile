import { expect, it, vi } from "vitest";
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => "s", IM_SESSION_CLEARED: "session-cleared" }));
vi.mock("@/utils/system", () => ({ navigateToPageOnce: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: vi.fn() }));
vi.mock("@/utils/im/currentUserId", () => ({ resolveMyUserId: () => "", ensureMyUserIdReady: async () => "" }));
vi.mock("@/utils/i18n", () => ({ t: (key: string) => key, emptyI18nParams: () => new Map() }));
import { parseImTaskLinks } from "@/utils/im/imTaskCard";
import { loadUtsClass } from "./runtimeHarness";
import { parseFavoriteListData } from "@/utils/favorite.uts";
import { extractFavoriteLocation } from "@/utils/favoriteDetail.uts";
import { ImLocationCard } from "@/utils/im/imLocationCard";
import { openFavoriteLocationPreview, takeLocationPreview } from "@/utils/im/imLocationPreview";

function actionsWithScope() {
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    parseImTaskLinks,
  }, "APP-ANDROID");
  return new Actions({
    session: { convId: { value: "conv" } },
    presentation: { isConfirmedRow: () => true },
  });
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    msgId: "100",
    msgType: "text",
    bodyText: "hello",
    status: 1,
    revoked: false,
    cardTodo: false,
    cardKind: "",
    bizType: "",
    ...overrides,
  };
}

it("投票/日程/待办/轻应用/任务气泡不提供收藏", () => {
  const actions = actionsWithScope();
  const unsupported = [
    row({ msgType: "vote" }),
    row({ msgType: "schedule" }),
    row({ msgType: "todo" }),
    row({ msgType: "card", cardKind: "todo", cardTodo: true }),
    row({ msgType: "card", cardKind: "lightApp" }),
    row({ msgType: "text", bizType: "Vote" }),
    row({ msgType: "text", bizType: "Calendar" }),
    row({ msgType: "rich_text", bizType: "Todo" }),
    row({ msgType: "text", bizType: "lightApp" }),
    row({ msgType: "text", bizType: "Task" }),
    row({ msgType: "text", bodyText: "https://example.com/home/chat/12/34" }),
    row({ msgType: "rich_text", bodyText: "/app/chat/34/12" }),
  ];
  for (const candidate of unsupported) {
    expect(actions.canFavoriteMsg(candidate)).toBe(false);
  }
});

it("普通消息、链接卡片与撤回/未确认行保持原有收藏判定", () => {
  const actions = actionsWithScope();
  expect(actions.canFavoriteMsg(row())).toBe(true);
  expect(actions.canFavoriteMsg(row({ msgType: "image" }))).toBe(true);
  expect(actions.canFavoriteMsg(row({ msgType: "card", cardKind: "link" }))).toBe(true);
  expect(actions.canFavoriteMsg(row({ revoked: true }))).toBe(false);
  expect(actions.canFavoriteMsg(row({ status: 2 }))).toBe(false);
  expect(actions.canFavoriteMsg(row({ msgType: "system" }))).toBe(false);
});

it("合并转发消息收藏仍走按消息收藏接口，不传 chat_record", async () => {
  const add = vi.fn(async () => ({ code: "0000", data: null }));
  const addChatRecord = vi.fn(async () => ({ code: "0000", data: null }));
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (read: () => unknown) => ({ get value() { return read(); } }),
    parseImTaskLinks, apiFavoriteAddImMessage: add, apiFavoriteAddChatRecord: addChatRecord,
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data, SUCCESS_CODE: "0000",
    uni: { showToast: vi.fn() }, t: (key: string) => key,
  }, "APP-ANDROID");
  const actions = new Actions({ session: { convId: { value: "100" }, isChatCurrent: () => true },
    presentation: { isConfirmedRow: () => true, isMine: () => true } });
  await actions.handleActionFavorite(row({ msgId: "200", msgType: "merge_forward", mergeAllItems: [{ text: "hi" }] }));
  expect(add).toHaveBeenCalledWith("100", "200");
  expect(addChatRecord).not.toHaveBeenCalled();
});

it("会话位置长按收藏调用来源消息接口，收藏列表和详情沿用原位置", async () => {
  const point = Object.assign(new ImLocationCard(), { latitude: 30.5, longitude: 104.1, name: "广场", address: "成都" });
  const add = vi.fn(async () => ({ code: "0000", data: null }));
  const toast = vi.fn();
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }), computed: (read: () => unknown) => ({ get value() { return read(); } }),
    parseImTaskLinks, apiFavoriteAddImMessage: add,
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data, SUCCESS_CODE: "0000",
    uni: { showToast: toast }, t: (key: string) => key,
  }, "APP-ANDROID");
  const actions = new Actions({ session: { convId: { value: "100" }, isChatCurrent: () => true },
    presentation: { isConfirmedRow: () => true } });
  const message = row({ msgId: "200", msgType: "location", bodyText: "", locationValid: true, location: point });
  expect(actions.canFavoriteMsg(message)).toBe(true);
  await actions.handleActionFavorite(message);
  expect(add).toHaveBeenCalledWith("100", "200");
  expect(toast).toHaveBeenCalledWith({ title: "Mobile.Message.favoriteSuccess", icon: "none" });
  const favorite = { id: "300", source: "im", itemType: "location", sourceRef: "100",
    content: { lat: point.latitude, lng: point.longitude, coordType: "gcj02", name: point.name,
      address: point.address, origin: { senderId: "1", senderName: "发送人" } } };
  const listRow = parseFavoriteListData({ items: [favorite] }, new Date()).rows[0];
  expect(listRow).toMatchObject({ location: point, isNote: false, itemType: "location" });
  expect(extractFavoriteLocation(favorite)).toEqual(point);
  const navigateTo = vi.fn();
  vi.stubGlobal("uni", { navigateTo });
  try {
    openFavoriteLocationPreview(listRow.location!);
    const id = navigateTo.mock.calls[0][0].url.split("=")[1];
    expect(takeLocationPreview(id)).toMatchObject({ point, favorited: true });
  } finally {
    vi.unstubAllGlobals();
  }
});
