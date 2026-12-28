import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function loadStore(apiGuideConfigPage: (...args: any[]) => Promise<any>) {
  return loadUtsClass(
    "utils/guideLightAppStore.uts",
    "({ loadGuideLightApps, readCachedGuideLightApps })",
    {
      apiGuideConfigPage,
      GUIDE_BIZ_LIGHT_APP: "LightApp",
      SUCCESS_CODE: "0000",
      apiResCode: (res: any) => res?.code ?? "",
      apiResData: (res: any) => res?.data ?? null,
    },
  );
}

it("读取轻应用配置的提示词，缺少提示词时使用完整名称生成", async () => {
  const api = vi.fn(async () => ({
    code: "0000",
    data: {
      records: [
        { name: "记账小应用", prompt: " 帮我做一个可以按月汇总收支的记账工具。 ", icon: " https://example.com/app.png " },
        { name: " 多人共享并支持预算和行程提醒的旅行计划工具 ", prompt: "  ", icon: null },
        { name: "  ", prompt: "空名称忽略" },
      ],
    },
  }));
  const store = loadStore(api);
  const list = await store.loadGuideLightApps();
  expect(api).toHaveBeenCalledWith("LightApp", 1, 100);
  expect(list).toEqual([
    { name: "记账小应用", prompt: "帮我做一个可以按月汇总收支的记账工具。", icon: "https://example.com/app.png" },
    { name: "多人共享并支持预算和行程提醒的旅行计划工具", prompt: "做一个多人共享并支持预算和行程提醒的旅行计划工具的小应用。", icon: "" },
  ]);
  const again = await store.loadGuideLightApps();
  expect(again).toHaveLength(2);
  expect(api).toHaveBeenCalledTimes(1);
});

it("接口失败不写缓存，下次调用可重试", async () => {
  const api = vi.fn()
    .mockResolvedValueOnce({ code: "0001", data: null })
    .mockResolvedValueOnce({ code: "0000", data: { records: [{ name: "周报生成器" }] } });
  const store = loadStore(api);
  expect(await store.loadGuideLightApps()).toEqual([]);
  expect(store.readCachedGuideLightApps()).toBeNull();
  const retried = await store.loadGuideLightApps();
  expect(retried).toEqual([{ name: "周报生成器", prompt: "做一个周报生成器的小应用。", icon: "" }]);
  expect(store.readCachedGuideLightApps()?.length).toBe(1);
});
