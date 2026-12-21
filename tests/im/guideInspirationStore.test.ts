import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function loadStore(apiGuideConfigPage: (...args: any[]) => Promise<any>) {
  return loadUtsClass(
    "utils/guideInspirationStore.uts",
    "({ loadGuideInspiration, readCachedGuideInspiration, prefetchGuideInspiration })",
    {
      apiGuideConfigPage,
      GUIDE_BIZ_INSPIRATION: "Inspiration",
      SUCCESS_CODE: "0000",
      apiResCode: (res: any) => res?.code ?? "",
      apiResData: (res: any) => res?.data ?? null,
    },
  );
}

it("按分类保留灵感名称和对应提示词，过滤缺少名称或提示词的配置", async () => {
  const api = vi.fn(async () => ({
    code: "0000",
    data: {
      records: [
        { name: " 本周总结 ", prompt: " 写周报 ", categoryName: "办公" },
        { name: "出游安排", prompt: "做旅行计划", categoryName: null },
        { name: "无提示词", prompt: "   ", categoryName: "办公" },
        { name: "   ", prompt: "没有名称", categoryName: "办公" },
        { name: "会后跟进", prompt: "整理会议纪要", categoryName: "办公" },
      ],
    },
  }));
  const store = loadStore(api);
  const categories = await store.loadGuideInspiration();
  expect(api).toHaveBeenCalledWith("Inspiration", 1, 100);
  expect(categories.map((c: any) => c.name)).toEqual(["办公", "其他"]);
  expect(categories[0].items.map(({ name, prompt }: any) => [name, prompt])).toEqual([
    ["本周总结", "写周报"],
    ["会后跟进", "整理会议纪要"],
  ]);
  expect(categories[1].items.map(({ name, prompt }: any) => [name, prompt])).toEqual([["出游安排", "做旅行计划"]]);
  // 缓存命中不再发请求
  const again = await store.loadGuideInspiration();
  expect(again).toHaveLength(2);
  expect(api).toHaveBeenCalledTimes(1);
});

it("接口失败不写缓存，下次调用可重试", async () => {
  const api = vi.fn()
    .mockResolvedValueOnce({ code: "4030", data: null })
    .mockResolvedValueOnce({ code: "0000", data: { records: [{ name: "复盘模板", prompt: "复盘", categoryName: "办公" }] } });
  const store = loadStore(api);
  expect(await store.loadGuideInspiration()).toEqual([]);
  expect(store.readCachedGuideInspiration()).toBeNull();
  const retried = await store.loadGuideInspiration();
  expect(retried.map((c: any) => c.name)).toEqual(["办公"]);
  expect(store.readCachedGuideInspiration()?.length).toBe(1);
});

it("失效缓存后重新拉取，旧在途回包不覆盖新缓存", async () => {
  let resolveFirst: (value: any) => void = () => {};
  const first = new Promise<any>((resolve) => { resolveFirst = resolve; });
  const api = vi.fn()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce({ code: "0000", data: { records: [{ name: "新名称", prompt: "新灵感", categoryName: "办公" }] } });
  const store = loadStore(api);
  const stale = store.loadGuideInspiration();
  expect(store.readCachedGuideInspiration()).toBeNull();

  // 失效后强制预取：立即发新请求并写入新数据
  store.prefetchGuideInspiration(true);
  await Promise.resolve();
  await Promise.resolve();
  const cached = store.readCachedGuideInspiration();
  expect(cached?.map((c: any) => c.name)).toEqual(["办公"]);
  expect(cached?.[0].items[0].prompt).toBe("新灵感");
  expect(api).toHaveBeenCalledTimes(2);

  // 旧请求晚到：仍返回给自己调用方，但缓存保持新数据且不影响后续命中
  resolveFirst({ code: "0000", data: { records: [{ name: "旧名称", prompt: "旧灵感", categoryName: "办公" }] } });
  await stale;
  expect(store.readCachedGuideInspiration()?.[0].items[0].prompt).toBe("新灵感");
  const again = await store.loadGuideInspiration();
  expect(again[0].items[0].prompt).toBe("新灵感");
  expect(api).toHaveBeenCalledTimes(2);
});
