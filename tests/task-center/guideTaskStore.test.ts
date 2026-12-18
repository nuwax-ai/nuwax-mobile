import { expect, it, vi } from "vitest";
import { taskField } from "@/utils/taskExecution.uts";
import { loadUtsClass } from "../im/runtimeHarness";

const defaults = ["一", "二", "三", "四", "五", "六"];
const success = (records: unknown[]) => ({ code: "0000", data: { records } });

function harness() {
  const api = vi.fn();
  const diagnostic = vi.fn();
  let now = 0;
  const { GuideTaskStore, guideTaskBatch } = loadUtsClass("utils/guideTaskStore.uts", "({ GuideTaskStore, guideTaskBatch })", {
    taskField, Date: { now: () => now }, GUIDE_BIZ_TASK: "Task", apiGuideConfigPage: api, trackDiagnostic: diagnostic,
    isApiSuccess: (res: any) => res.code === "0000", apiResData: (res: any) => res.data,
  });
  return { store: new GuideTaskStore(), batch: guideTaskBatch, api, diagnostic, elapse: (ms: number) => { now += ms; } };
}

it("后台名称只供展示，点击用完整提示词，去重后补足两批且不替换已打开的示例", async () => {
  const { store, batch, api } = harness();
  api.mockResolvedValueOnce(success([
    { name: "日报", prompt: " 每天汇总昨日进度 " }, { prompt: "每天汇总昨日进度" }, { name: "空" },
  ]));
  const pending = store.prefetch("A");
  const opened = store.snapshot("A", defaults);
  await pending;
  expect(batch(opened, 0).map(item => item.prompt)).toEqual(defaults.slice(0, 3));
  const next = store.snapshot("A", defaults);
  expect(api).toHaveBeenCalledExactlyOnceWith("Task", 1, 100);
  expect(next).toHaveLength(6);
  expect(next[0]).toMatchObject({ name: "日报", prompt: "每天汇总昨日进度" });
  expect(batch(next, 3).map(item => item.prompt)).toEqual(["三", "四", "五"]);
  expect(batch(next, 6)).toEqual(batch(next, 0));
});

it("同名项按真实来源记录，缓存到期重拉失败后本会话继续用兜底", async () => {
  const { store, batch, api, diagnostic, elapse } = harness();
  api.mockResolvedValueOnce(success([{ name: "一", prompt: "配置专用提示词" }]))
    .mockRejectedValueOnce(new Error("offline"));
  await store.prefetch("会话A");
  for (let i = 0; i < 2; i++) {
    expect(batch(store.snapshot("会话A", defaults), 0)[0].prompt).toBe("配置专用提示词");
    expect(diagnostic).toHaveBeenLastCalledWith("guide.task.batch", { fields: "configured=1 fallback=2" });
  }
  expect(api).toHaveBeenCalledOnce();
  elapse(300001);
  await store.prefetch("会话A");
  expect(diagnostic).toHaveBeenLastCalledWith("guide.task.fetch", { durationMs: 0, fields: "result=failed rows=0" });
  batch(store.snapshot("会话A", defaults), 0);
  expect(diagnostic).toHaveBeenLastCalledWith("guide.task.batch", { fields: "configured=0 fallback=3" });
  expect(api).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/配置专用提示词|会话A/);
});

it("切换会话丢弃旧配置，配置超过 600 毫秒仍使用本地示例", async () => {
  const { store, api, elapse } = harness();
  api.mockResolvedValueOnce(success([{ prompt: "旧会话" }])).mockResolvedValueOnce(success([{ prompt: "新会话" }]));
  const old = store.prefetch("A");
  const current = store.prefetch("B");
  await Promise.all([old, current]);
  expect(store.snapshot("B", defaults)[0].prompt).toBe("新会话");
  api.mockResolvedValueOnce(success([{ prompt: "已迟到" }]));
  const late = store.prefetch("C");
  elapse(601);
  await late;
  expect(store.snapshot("C", defaults).map(item => item.prompt)).toEqual(defaults);
  expect(api).toHaveBeenCalledTimes(3);
});
