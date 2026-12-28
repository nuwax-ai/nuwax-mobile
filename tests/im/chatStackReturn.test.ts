import { expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function load(pages: Array<{ route: string; options?: Record<string, string> }>) {
  return loadUtsClass("utils/im/chatStackReturn.uts", "({chatReturnDelta})", {
    getCurrentPages: () => pages,
  }) as { chatReturnDelta: (conv: string) => number };
}

it("从群信息页进入的会话内搜索一次退回聊天页", () => {
  const pages = [
    { route: "pages/tab-shell/tab-shell" },
    { route: "pages/message/chat", options: { convId: "100" } },
    { route: "subpackages/pages/im-group-info/im-group-info", options: { convId: "100" } },
    { route: "subpackages/pages/im-chat-search/im-chat-search", options: { convId: "100" } },
  ];
  expect(load(pages).chatReturnDelta("100")).toBe(2);
});

it("从聊天页抽屉直接进入的会话内搜索退回 1 页", () => {
  const pages = [
    { route: "pages/message/chat", options: { convId: "100" } },
    { route: "subpackages/pages/im-chat-search/im-chat-search", options: { convId: "100" } },
  ];
  expect(load(pages).chatReturnDelta("100")).toBe(1);
});

it("跳过其他会话的聊天页，只认本会话", () => {
  const pages = [
    { route: "pages/message/chat", options: { convId: "100" } },
    { route: "pages/message/chat", options: { convId: "200" } },
    { route: "subpackages/pages/im-user-info/im-user-info", options: { convId: "200" } },
    { route: "subpackages/pages/im-chat-search/im-chat-search", options: { convId: "200" } },
  ];
  expect(load(pages).chatReturnDelta("200")).toBe(2);
  expect(load(pages).chatReturnDelta("100")).toBe(3);
});

it("鸿蒙栈项缺少 options 时仍按路由识别聊天页", () => {
  const pages = [
    { route: "pages/message/chat" },
    { route: "subpackages/pages/im-group-info/im-group-info" },
    { route: "subpackages/pages/im-chat-search/im-chat-search" },
  ];
  expect(load(pages).chatReturnDelta("100")).toBe(2);
});

it("栈中找不到聊天页时返回 -1 交由调用方兜底", () => {
  const pages = [
    { route: "pages/tab-shell/tab-shell" },
    { route: "subpackages/pages/im-chat-search/im-chat-search", options: { convId: "100" } },
  ];
  expect(load(pages).chatReturnDelta("100")).toBe(-1);
  expect(load([{ route: "subpackages/pages/im-chat-search/im-chat-search" }]).chatReturnDelta("100")).toBe(-1);
});
