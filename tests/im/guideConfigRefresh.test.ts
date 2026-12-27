import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const guides = [
  {
    bizType: "LightApp",
    create: (scope: Record<string, unknown>) => loadUtsClass("utils/guideLightAppStore.uts", "({ invalidate: invalidateGuideLightApps, prefetch: prefetchGuideLightApps, load: loadGuideLightApps })", scope),
    expected: [{ name: "日程助理", prompt: "新提示词", icon: "https://example.com/new.png" }],
  },
  {
    bizType: "BotScene",
    create: (scope: Record<string, unknown>) => loadUtsClass("utils/guidePromptStore.uts", "({ invalidate: invalidateGuidePrompts, prefetch: prefetchGuidePrompts, load: loadGuidePrompts })", scope),
    expected: [{ name: "日程助理", prompt: "新提示词" }],
  },
];

it.each(guides)("$bizType 重新进页预取最新配置，旧请求回包不会覆盖", async ({ bizType, create, expected }) => {
  const response = (name: string, prompt: string, icon: string) => ({
    code: "0000",
    data: { records: [{ name, prompt, icon }] },
  });
  const stale = Promise.withResolvers<ReturnType<typeof response>>();
  const apiGuideConfigPage = vi.fn()
    .mockResolvedValueOnce(response("旧应用", "旧配置", ""))
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(response("日程助理", "新提示词", "https://example.com/new.png"));
  const guides = create({
    apiGuideConfigPage,
    GUIDE_BIZ_LIGHT_APP: "LightApp",
    SUCCESS_CODE: "0000",
    apiResCode: (res: { code: string }) => res.code,
    apiResData: (res: { data: unknown }) => res.data,
  });

  await guides.load(bizType);
  guides.invalidate();
  guides.prefetch(bizType);
  const previousLoad = guides.load(bizType);
  guides.invalidate();
  guides.prefetch(bizType);
  expect(await guides.load(bizType)).toEqual(expected);

  stale.resolve(response("旧应用", "延迟返回的旧配置", ""));
  await previousLoad;
  expect(await guides.load(bizType)).toEqual(expected);
  expect(apiGuideConfigPage.mock.calls).toEqual(Array.from({ length: 3 }, () => [bizType, 1, 100]));
});
