import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadUtsClass, utsForPlatform } from "../im/runtimeHarness";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("keeps the visible message at its reading position when older history is inserted", () => {
  let scrollTop = 50;
  let insertedHeight = 0;
  const body = {
    get scrollTop() { return scrollTop; },
    set scrollTop(value: number) { scrollTop = value; },
    get scrollHeight() { return 1200 + insertedHeight; },
    getBoundingClientRect: () => ({ top: 100, height: 400 }),
  };
  const oldOffscreen = { getBoundingClientRect: () => ({ top: -100 + insertedHeight - scrollTop, height: 100 }) };
  const visible = { getBoundingClientRect: () => ({ top: 170 + insertedHeight - scrollTop, height: 100 }) };
  const elements: Record<string, unknown> = { "msg-list": body, "msg-wrapper-old_1": oldOffscreen, "msg-wrapper-visible_2": visible };
  const uni = { getElementById: (id: string) => elements[id] ?? null };
  const preserve = loadUtsClass("uni_modules/nuwax-virtual-list/core/scroll-anchor.uts", "preserveImPrependAnchor", {
    uni, requestAnimationFrame: (cb: () => void) => setTimeout(cb, 16), cancelAnimationFrame: clearTimeout,
  }, "H5");
  const source = readFileSync("subpackages/pages/chat-conversation-component/layers/ScrollManager.uts", "utf8")
    .replace(/^import .*;\s*$/gm, "").replace("export default class", "class");
  const code = transformSync(utsForPlatform(source, "H5"), { loader: "ts" }).code;
  const ScrollManager = new Function("uni", "nextTick", "preserveImPrependAnchor", code + "; return ScrollManager;")(
    uni, (cb: () => void) => cb(), preserve,
  );
  const data = { scrollWithAnimation: { value: true }, messageList: { value: [{ id: "old", index: 1 }, { id: "visible", index: 2 }] } };
  const manager = new ScrollManager(data);
  const oldTop = visible.getBoundingClientRect().top;
  expect(manager.prepareHistoryPrependAnchor()).toBe(true);
  expect(data.scrollWithAnimation.value).toBe(false);
  insertedHeight = 1000;
  vi.advanceTimersByTime(150);
  expect(visible.getBoundingClientRect().top).toBe(oldTop);
  expect(scrollTop).toBe(1050);
  manager.dispose();
});

it("installs the iOS anchor after the response and before committing the older page", async () => {
  const source = readFileSync("subpackages/pages/chat-conversation-component/layers/AgentDetailService.uts", "utf8");
  const start = source.indexOf("  private historyPrefetch:");
  const end = source.indexOf("\n  }", source.indexOf("  async handleLoadMoreMessages("));
  const code = transformSync(`class Service { ${source.slice(start, end + 4)} }; return Service;`, { loader: "ts" }).code;
  let finish!: (response: unknown) => void;
  const api = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const Service = new Function("apiAgentConversationMessageList", "apiResCode", "apiResData", "SUCCESS_CODE", "parseMessageList", "adaptHistoryMessage", "handleMessageProcess", "generateUniqueId", "reconcileAcpPermissionStatusesInMessageList", "ConversationMessageListParams", "MESSAGE_LIST_SIZE", code)(
    api, (r: any) => r.code, (r: any) => r.data, "0000", (v: unknown) => v, (v: unknown) => v,
    (v: unknown) => v, () => "generated", (v: unknown) => v, class {}, 10,
  );
  const service = new Service();
  const previous = { id: "current", index: 10, text: "current" };
  service.data = {
    conversationId: { value: 1 }, isLoadingMoreMessages: { value: false }, hasMoreMessages: { value: true },
    messageList: { value: [previous] },
  };
  let readingPosition = 10;
  const anchor = vi.fn(() => {
    expect(service.data.messageList.value).toEqual([previous]);
    expect(readingPosition).toBe(40);
  });
  service.prefetchOlderMessages();
  service.prefetchOlderMessages();
  expect(api).toHaveBeenCalledOnce();
  expect(service.data.messageList.value).toEqual([previous]);
  expect(service.data.isLoadingMoreMessages.value).toBe(false);
  const pending = service.handleLoadMoreMessages(anchor);
  expect(anchor).not.toHaveBeenCalled();
  readingPosition = 40; // The user moved while the request was in flight.
  finish({ code: "0000", data: [{ id: "older", index: 9, text: "older" }] });
  await pending;
  expect(anchor).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledOnce();
  expect(service.data.messageList.value.map((row: any) => row.id)).toEqual(["older", "current"]);

  service.data.hasMoreMessages.value = true;
  const retry = service.handleLoadMoreMessages(() => { throw new Error("anchor unavailable"); });
  finish({ code: "0000", data: [{ id: "earliest", index: 8, text: "earliest" }] });
  await retry;
  expect(service.data.messageList.value.map((row: any) => row.id)).toEqual(["earliest", "older", "current"]);
  service.data.hasMoreMessages.value = true;
  service.prefetchOlderMessages();
  const stale = service.handleLoadMoreMessages(anchor);
  service.data.conversationId.value = 2;
  finish({ code: "0000", data: [{ id: "stale", index: 7 }] });
  await stale;
  expect(anchor).toHaveBeenCalledOnce();
  expect(service.data.messageList.value[0].id).toBe("earliest");
});
