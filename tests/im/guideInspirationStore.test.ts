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

it("按 categoryName 分组灵感提示词，空分类归入其他且忽略空 prompt", async () => {
  const api = vi.fn(async () => ({
    code: "0000",
    data: {
      records: [
        { id: 1, bizType: "Inspiration", prompt: " 写周报 ", categoryName: "办公" },
        { id: 2, bizType: "Inspiration", prompt: "做旅行计划", categoryName: null },
        { id: 3, bizType: "Inspiration", prompt: "   ", categoryName: "办公" },
        { id: 4, bizType: "Inspiration", prompt: "整理会议纪要", categoryName: "办公" },
      ],
    },
  }));
  const store = loadStore(api);
  const categories = await store.loadGuideInspiration();
  expect(api).toHaveBeenCalledWith("Inspiration", 1, 100);
  expect(categories.map((c: any) => c.name)).toEqual(["办公", "其他"]);
  expect(categories[0].items.map((i: any) => i.prompt)).toEqual(["写周报", "整理会议纪要"]);
  expect(categories[1].items.map((i: any) => i.prompt)).toEqual(["做旅行计划"]);
  // 缓存命中不再发请求
  const again = await store.loadGuideInspiration();
  expect(again).toHaveLength(2);
  expect(api).toHaveBeenCalledTimes(1);
});

it("接口失败不写缓存，下次调用可重试", async () => {
  const api = vi.fn()
    .mockResolvedValueOnce({ code: "4030", data: null })
    .mockResolvedValueOnce({ code: "0000", data: { records: [{ prompt: "复盘", categoryName: "办公" }] } });
  const store = loadStore(api);
  expect(await store.loadGuideInspiration()).toEqual([]);
  expect(store.readCachedGuideInspiration()).toBeNull();
  const retried = await store.loadGuideInspiration();
  expect(retried.map((c: any) => c.name)).toEqual(["办公"]);
  expect(store.readCachedGuideInspiration()?.length).toBe(1);
});
