import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";

function drawer(inTaskPage: boolean, currentPath: string) {
  const source = readFileSync("components/project-task-drawer/project-task-drawer.uvue", "utf8");
  const method = source.match(/  function handleQuickNewTask\(\): void \{[\s\S]*?\n  \}/)?.[0];
  if (method == null) throw new Error("缺少侧边栏新建任务入口");
  const close = vi.fn();
  const navigateTo = vi.fn();
  const dismiss = vi.fn();
  const code = transformSync(`${method}\nhandleQuickNewTask;`, { loader: "ts" }).code;
  const open = runInNewContext(code, {
    props: { inTaskPage },
    getCurrentPagePath: () => currentPath,
    uni: { navigateTo },
    close,
    scheduleDismissAfterNavigation: dismiss,
    shouldIgnoreDrawerClick: () => false,
  }) as () => void;
  return { open, close, navigateTo, dismiss };
}

it("从发现页侧边栏打开独立任务页，保留返回页面栈", () => {
  const view = drawer(false, "/pages/tab-shell/tab-shell");
  view.open();
  expect(view.navigateTo).toHaveBeenCalledWith({ url: "/pages/index/index" });
  expect(view.dismiss).toHaveBeenCalledOnce();
});

it("已经在新建任务页时只收起侧边栏", () => {
  const view = drawer(true, "/pages/tab-shell/tab-shell");
  view.open();
  expect(view.close).toHaveBeenCalledOnce();
  expect(view.navigateTo).not.toHaveBeenCalled();
});
