import { expect, it, vi } from "vitest";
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
