import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
vi.mock("@/utils/i18n", () => ({ emptyI18nParams: () => ({}), t: () => "" }));
import { imVoteCardSelection, imVoteResultsHidden, parseImVoteCard } from "@/utils/im/imVoteCard";

it("隐藏结果的进行中投票不暴露票数，仍能改变选择", () => {
  const view = parseImVoteCard({ title: "测试", status: "ACTIVE", multiSelect: true, resultsVisibleBeforeEnd: false, myVote: [1], options: [{ no: 1, content: "A", count: 7 }, { no: 2, content: "B", count: 3 }] }, 1);
  expect(view.hidden).toBe(true);
  expect(view.options.map((o) => [o.count, o.percent, o.selected])).toEqual([[0, 0, true], [0, 0, false]]);
  expect(imVoteCardSelection(view, 2)).toEqual([1, 2]);
  expect(imVoteCardSelection(view, 1)).toEqual([]);
});

it("结束或过期后禁止投票，显示真实结果", () => {
  const view = parseImVoteCard({ status: "ENDED", resultsVisibleBeforeEnd: false, options: [{ no: 1, content: "A", count: 3 }, { no: 2, content: "B", count: 1 }] }, 1);
  expect(view.hidden).toBe(false);
  expect(view.options.map((o) => o.percent)).toEqual([75, 25]);
  expect(imVoteCardSelection(view, 1)).toEqual([]);
  expect(imVoteResultsHidden("ACTIVE", 200, false, 100)).toBe(true);
  expect(imVoteResultsHidden("ACTIVE", 100, false, 100)).toBe(false);
  expect(imVoteResultsHidden("ACTIVE", 200, null, 100)).toBe(false);
  expect(imVoteResultsHidden("ACTIVE", 200, 0, 100)).toBe(false);
});

it("投票详情链接只接收非空 HTTP(S) 地址", () => {
  expect(parseImVoteCard({ link: "  https://example.com/details  " }, 1).link).toBe("https://example.com/details");
  for (const link of ["", "   ", "javascript:alert(1)", "nuwax://todo?id=1", "/private", 1, null]) {
    expect(parseImVoteCard({ link }, 1).link).toBe("");
  }
});

it("真实卡片查看详情进入原生投票详情页，长按、非法参数和演示模式不会跳转", () => {
  const source = readFileSync("components/im-message-cards/chat-vote-ref-card.uvue", "utf8");
  const body = source.slice(source.indexOf("function openDetail()"), source.indexOf("function retry()"));
  const code = transformSync(body, { loader: "ts" }).code;
  const navigate = vi.fn();
  const emit = vi.fn();
  const props = { preview: null as object | null, canActivate: () => true, dataId: "123", convId: "456" };
  const api = new Function("props", "uni", "validateImVoteId", "emit", `
    let longPress = false;
    const loading = { value: false }, failed = { value: false };
    ${code}
    return { openDetail, setLongPress: (value) => { longPress = value; } };
  `)(props, { navigateTo: navigate }, (id: string) => /^[0-9]+$/.test(id), emit);
  api.openDetail();
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ url: "/subpackages/pages/im-vote-detail/im-vote-detail?voteId=123&convId=456" });
  api.setLongPress(true);
  api.openDetail();
  props.canActivate = () => false;
  api.openDetail();
  props.canActivate = () => true;
  props.convId = "bad";
  api.openDetail();
  expect(navigate).toHaveBeenCalledTimes(1);
  props.convId = "456";
  props.preview = {};
  api.openDetail();
  expect(emit).toHaveBeenCalledExactlyOnceWith("openLink");
  expect(navigate).toHaveBeenCalledTimes(1);
});
