import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";

function taskTabs() {
  const page = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const source = [
    page.slice(page.indexOf("function selectTab("), page.indexOf("async function loadContext(")),
    page.slice(page.indexOf("function onTaskRefresh("), page.indexOf("async function openLatest(")),
    page.slice(page.indexOf("function onEmptyCreate("), page.indexOf("function openEdit(")),
    page.slice(page.indexOf("function onRunClick("), page.indexOf("let runTouchY")),
    ";({ selectTab, onTaskSwiperChange, onTaskRefresh, onTaskScrollLower, onEmptyCreate, onRuleClick, onRunClick });",
  ].join("\n");
  let now = 1000;
  const ctx = {
    tab: { value: 0 }, menuRuleId: { value: "menu" }, refreshing: { value: true }, runMenuOpen: { value: false },
    taskPaneIndexes: [0, 1], taskSwipeBlockUntil: 0, Date: { now: () => now },
    pullExample: vi.fn(), loadMore: vi.fn(), openCreate: vi.fn(), openLatest: vi.fn(), openRun: vi.fn(),
  };
  const api = runInNewContext(transformSync(source, { loader: "ts" }).code, ctx);
  return { ...api, ctx, advance: (ms: number) => { now += ms; } };
}

it("横滑双向切换页签，页签点击和无效页码保持同步", () => {
  const { ctx, onTaskSwiperChange, selectTab } = taskTabs();
  onTaskSwiperChange({ detail: { current: 1 } });
  expect(ctx.tab.value).toBe(1);
  expect(ctx.menuRuleId.value).toBe("");
  expect(ctx.refreshing.value).toBe(false);
  onTaskSwiperChange({ detail: { current: 0 } });
  expect(ctx.tab.value).toBe(0);
  onTaskSwiperChange({ detail: { current: 2 } });
  expect(ctx.tab.value).toBe(0);
  selectTab(1);
  onTaskSwiperChange({ detail: { current: 1 } });
  expect(ctx.tab.value).toBe(1);
});

it("横滑落点不会误打开详情或新建，短暂保护后点击仍可用", () => {
  const { ctx, advance, onTaskSwiperChange, onEmptyCreate, onRuleClick, onRunClick } = taskTabs();
  const row = { id: "task" };
  onTaskSwiperChange({ detail: { current: 1 } });
  onRuleClick(row);
  onEmptyCreate();
  onRunClick(row);
  expect(ctx.openLatest).not.toHaveBeenCalled();
  expect(ctx.openCreate).not.toHaveBeenCalled();
  expect(ctx.openRun).not.toHaveBeenCalled();
  advance(251);
  onRuleClick(row);
  onEmptyCreate();
  onRunClick(row);
  expect(ctx.openLatest).toHaveBeenCalledWith(row);
  expect(ctx.openCreate).toHaveBeenCalledOnce();
  expect(ctx.openRun).toHaveBeenCalledWith(row);
});

it("两个列表同时挂载时，仅当前页允许下拉刷新和执行任务分页", () => {
  const { ctx, selectTab, onTaskRefresh, onTaskScrollLower } = taskTabs();
  onTaskRefresh(1);
  onTaskScrollLower(1);
  expect(ctx.pullExample).not.toHaveBeenCalled();
  expect(ctx.loadMore).not.toHaveBeenCalled();
  onTaskRefresh(0);
  onTaskScrollLower(0);
  expect(ctx.pullExample).toHaveBeenCalledOnce();
  expect(ctx.loadMore).toHaveBeenCalledOnce();
  selectTab(1);
  onTaskRefresh(0);
  onTaskScrollLower(0);
  onTaskRefresh(1);
  expect(ctx.pullExample).toHaveBeenCalledTimes(2);
  expect(ctx.loadMore).toHaveBeenCalledOnce();
});
