import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function loadStore(apiSystemGuideConfigPage: (...args: any[]) => Promise<any>) {
  return loadUtsClass(
    "utils/guideLightAppStore.uts",
    "({ lightAppPromptFor, loadGuideLightApps, readCachedGuideLightApps, prefetchGuideLightApps })",
    {
      apiSystemGuideConfigPage,
      GUIDE_BIZ_LIGHT_APP: "LightApp",
      SUCCESS_CODE: "0000",
      apiResCode: (res: any) => res?.code ?? "",
      apiResData: (res: any) => res?.data ?? null,
    },
  );
}

it("解析 LightApp 配置，展示 name/description/icon 并保留完整名称", async () => {
  const api = vi.fn(async () => ({
    code: "0000",
    data: {
      records: [
        { id: 7, bizType: "LightApp", name: "记账小应用", description: "随手记一笔", prompt: "x", icon: null },
        { id: 8, bizType: "LightApp", name: " 旅行行程单 ", description: null, icon: "https://example.com/a.png" },
        { id: 9, bizType: "LightApp", name: "  ", description: "空名忽略", icon: null },
      ],
    },
  }));
  const store = loadStore(api);
  const list = await store.loadGuideLightApps();
  expect(api).toHaveBeenCalledWith("LightApp", 1, 100);
  expect(list).toHaveLength(2);
  expect(list[0].name).toBe("记账小应用");
  expect(list[0].description).toBe("随手记一笔");
  expect(list[0].icon).toBe("");
  expect(list[1].name).toBe("旅行行程单");
  expect(list[1].description).toBe("");
  expect(list[1].icon).toBe("https://example.com/a.png");
  expect(store.lightAppPromptFor("旅行行程单")).toBe("做一个旅行行程单的小应用。");
  const again = await store.loadGuideLightApps();
  expect(again).toHaveLength(2);
  expect(api).toHaveBeenCalledTimes(1);
});

it("接口失败不写缓存，下次调用可重试", async () => {
  const api = vi.fn()
    .mockResolvedValueOnce({ code: "0001", data: null })
    .mockResolvedValueOnce({ code: "0000", data: { records: [{ name: "周报生成器", description: "填三件事", icon: null }] } });
  const store = loadStore(api);
  expect(await store.loadGuideLightApps()).toEqual([]);
  expect(store.readCachedGuideLightApps()).toBeNull();
  const retried = await store.loadGuideLightApps();
  expect(retried.map((item: any) => item.name)).toEqual(["周报生成器"]);
  expect(store.readCachedGuideLightApps()?.length).toBe(1);
});
