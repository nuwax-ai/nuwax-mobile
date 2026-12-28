import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { ImRowOffsets, ImRowWindow } from "@/utils/im/rowWindow.uts";
import { utsForPlatform } from "./runtimeHarness";

function partnerPage(platform = "APP-HARMONY") {
  const source = readFileSync("subpackages/pages/im-new-partner/im-new-partner.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^\s*import[^;]*;/gm, "");
  const { code } = transformSync(utsForPlatform(source, platform), { loader: "ts" });
  const resolve = vi.fn(async (raw: string) => 'local/' + raw);
  const items = Array.from({ length: 500 }, (_, i) => ({
    userId: String(i), displayName: "A", avatar: String(i), status: i % 5 === 0 ? 2 : 1,
    applyMsg: i % 7 === 0 ? "附言" : "", time: new Date(2024, 0, 15 - Math.floor(i / 100), 12).getTime() - i,
  }));
  const scope = {
    ImRowOffsets, ImRowWindow, useReleaseDetachedDom: vi.fn(), onResize: vi.fn(), onLoad: vi.fn(),
    onUnmounted: vi.fn(), getCurrentInstance: () => null, watch: vi.fn(),
    ref: (value: unknown) => ({ value }), computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    uni: { getWindowInfo: () => ({ windowHeight: 780, windowWidth: 360 }) },
    apiImContacts: async () => ({ items }), SUCCESS_CODE: 0, apiResCode: () => 0, apiResData: (r: unknown) => r,
    translateFn: (s: string) => s, emptyI18nParams: vi.fn(), toI18nParams: vi.fn(),
    defaultAvatarInitial: () => "A", imAvatarDisplayUrl: () => "", resolveImAvatarDisplay: resolve,
  };
  const api = new Function(...Object.keys(scope), code +
    ";return { loadRecords, visibleDays, pendingCount, onRecordScroll, keyword, resetSearch, recordsFailed };")(...Object.values(scope));
  return { api, resolve, scroll: (scrollTop: number) => api.onRecordScroll({ detail: { scrollTop } }) };
}

it.each(["APP-IOS", "APP-ANDROID", "APP-HARMONY"])("%s 只挂载窗口内的伙伴记录，同一天跨屏不重复日期，往返滚动不重复解析头像", async (platform) => {
  const { api, resolve, scroll } = partnerPage(platform);
  await api.loadRecords();
  expect(api.recordsFailed.value).toBe(false);
  expect(api.pendingCount.value).toBe(100);
  const first = api.visibleDays.value[0];
  expect(first.rows.length).toBeLessThan(40);
  expect(first.showTitle && first.continues).toBe(true);
  expect(resolve).toHaveBeenCalledTimes(first.rows.length);
  scroll(3000);
  expect(api.visibleDays.value[0].showTitle).toBe(false);
  const seen = new Set<string>();
  for (let y = 0; y <= 30000; y += 450) {
    scroll(y);
    for (const group of api.visibleDays.value) {
      for (const row of group.rows) seen.add(row.userId);
    }
  }
  expect(seen.size).toBe(500);
  expect(api.visibleDays.value.at(-1).rows.at(-1).userId).toBe("499");
  expect(api.visibleDays.value.at(-1).continues).toBe(false);
  api.keyword.value = "A";
  scroll(0);
  expect(api.visibleDays.value.at(-1).rows.at(-1).userId).toBe("499");
  api.keyword.value = "";
  api.resetSearch();
  expect(api.visibleDays.value[0].rows[0].userId).toBe("0");
  expect(resolve).toHaveBeenCalledTimes(500);
});
