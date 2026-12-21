import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function stack() {
  const pages: Array<{route: string; options?: {convId: string}}> = [{route:"pages/message/chat"}];
  const uni = { navigateBack: vi.fn(), navigateTo: vi.fn() };
  const state = { session: "one" };
  const api = loadUtsClass("utils/im/imVoteChatStack.uts",
    "({registerVoteChatPage,openSentGroupChat,isTopChatPage})", {
      getCurrentPages: () => pages, getImSessionStamp: () => state.session, uni, recordDiagnosticMeasurements() {},
    });
  return { ...api, pages, uni, state };
}

it("鸿蒙栈项缺少 options 时从投票详情返回原群，退栈失败也不重开群聊", () => {
  const view = stack();
  view.registerVoteChatPage("123");
  expect(view.isTopChatPage("123")).toBe(true);
  view.pages.push({route:"im-vote-list"}, {route:"im-vote-detail"});
  view.openSentGroupChat("123");
  const action = view.uni.navigateBack.mock.calls[0][0];
  expect(action.delta).toBe(2);
  action.fail();
  expect(view.uni.navigateTo).not.toHaveBeenCalled();
});

it("相同深度的旧页卸载不能误删新页，换账号后不得退回上一会话", () => {
  const view = stack();
  const releaseOld = view.registerVoteChatPage("123");
  const releaseNew = view.registerVoteChatPage("456");
  releaseOld();
  expect(view.isTopChatPage("456")).toBe(true);
  view.state.session = "two";
  view.pages.push({route:"im-vote-list"});
  view.openSentGroupChat("456");
  expect(view.uni.navigateBack).not.toHaveBeenCalled();
  expect(view.uni.navigateTo).toHaveBeenCalledWith({url:"/pages/message/chat?convId=456&convType=2"});
  releaseNew();
  view.pages.pop();
  expect(view.isTopChatPage("456")).toBe(false);
});
