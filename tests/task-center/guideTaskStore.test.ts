import { setImmediate as flushPromises } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { taskField } from "@/utils/taskExecution.uts";
import { loadUtsClass, utsForPlatform } from "../im/runtimeHarness";

const success = (records: unknown[]) => ({ code: "0000", data: { records } });

function harness(random = Math.random) {
  const api = vi.fn();
  const diagnostic = vi.fn();
  let now = 0;
  const { GuideTaskStore, guideTaskBatch } = loadUtsClass("utils/guideTaskStore.uts", "({ GuideTaskStore, guideTaskBatch })", {
    taskField, Date: { now: () => now }, GUIDE_BIZ_TASK: "Task", apiGuideConfigPage: api, trackDiagnostic: diagnostic,
    Math: { min: Math.min, floor: Math.floor, random },
    isApiSuccess: (res: any) => res.code === "0000", apiResData: (res: any) => res.data,
  });
  return { GuideTaskStore, guideTaskBatch, api, diagnostic, elapse: (ms: number) => { now += ms; } };
}

it("预取和首次打开共享慢请求，刷新不足一批时也复用已加载的配置", async () => {
  const { GuideTaskStore, guideTaskBatch, api, diagnostic, elapse } = harness();
  let respond!: (res: unknown) => void;
  api.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
  const props = { taskContext: "会话A", visible: false, bizType: "Task" };
  const watchers: Array<() => void> = [];
  const scope = {
    GuideTaskStore, guideTaskBatch, GUIDE_BIZ_TASK: "Task",
    GUIDE_BIZ_INSPIRATION: "Inspiration", GUIDE_BIZ_LIGHT_APP: "LightApp",
    defineProps: () => props, defineEmits: () => vi.fn(),
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    getCurrentInstance: () => null, onUnmounted: vi.fn(),
    watch: (read: () => unknown, run: (value: unknown) => void, options?: { immediate: boolean }) => {
      let last = read();
      if (options?.immediate) run(last);
      watchers.push(() => {
        const next = read();
        if (last !== next) run(next);
        last = next;
      });
    },
  };
  const source = readFileSync("components/guide-prompt-sheet/guide-prompt-sheet.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^\s*import .*;\s*$/gm, "");
  const code = transformSync(utsForPlatform(source, "APP-ANDROID"), { loader: "ts" }).code;
  const sheet = new Function(...Object.keys(scope), `${code}; return { shownTasks, taskLoading, listStyle, handleRefreshTap };`)(...Object.values(scope));
  expect(api).toHaveBeenCalledExactlyOnceWith("Task", 1, 100);
  props.visible = true;
  watchers.forEach(run => run());
  elapse(1200);
  expect(sheet.taskLoading.value).toBe(true);
  expect(sheet.shownTasks.value).toEqual([]);
  const loadingHeight = parseFloat(sheet.listStyle.value.slice("height: ".length));
  expect(loadingHeight).toBeGreaterThan(1);
  respond(success([{ name: "日报", prompt: " 汇总昨日进度 " }, { prompt: "汇总昨日进度" }, { name: "空" }]));
  await flushPromises();
  expect(sheet.taskLoading.value).toBe(false);
  expect(sheet.shownTasks.value).toEqual([{ name: "日报", prompt: "汇总昨日进度" }]);
  const loadedHeight = parseFloat(sheet.listStyle.value.slice("height: ".length));
  expect(loadedHeight).toBeGreaterThan(1);
  expect(loadedHeight).toBeLessThan(loadingHeight);
  expect(api).toHaveBeenCalledOnce();
  expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/汇总昨日进度|会话A/);
  sheet.handleRefreshTap();
  expect(sheet.taskLoading.value).toBe(false);
  expect(sheet.shownTasks.value[0]?.name).toBe("日报");
  expect(parseFloat(sheet.listStyle.value.slice("height: ".length))).toBe(loadedHeight);
  expect(api).toHaveBeenCalledOnce();
});

it("仅复用有效期内的非空配置，超期、离线、接口报错及空结果后同一会话可立即重试", async () => {
  const { GuideTaskStore, api, elapse } = harness();
  const store = new GuideTaskStore();
  api.mockResolvedValueOnce(success([{ prompt: "旧配置" }]))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ code: "4030", data: null })
    .mockResolvedValueOnce(success([]))
    .mockResolvedValueOnce(success([{ prompt: "新配置" }]));
  expect(await store.load("")).toEqual([]);
  await store.load("A");
  expect((await store.load("A"))[0].prompt).toBe("旧配置");
  expect(api).toHaveBeenCalledOnce();
  elapse(300001);
  for (let i = 0; i < 3; i++) expect(await store.load("A")).toEqual([]);
  expect((await store.load("A"))[0].prompt).toBe("新配置");
  expect(api).toHaveBeenCalledTimes(5);
});

it("切换聊天或返回原页面时，旧请求不能覆盖当前配置或清掉新请求", async () => {
  const { GuideTaskStore, api } = harness();
  const store = new GuideTaskStore();
  let respond!: (res: unknown) => void;
  api.mockResolvedValueOnce(success([{ prompt: "旧会话" }]))
    .mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
  const old = store.load("A:0");
  const current = store.load("B:0");
  expect(await old).toEqual([]);
  expect(store.load("B:0")).toBe(current);
  respond(success([{ prompt: "新会话" }]));
  expect((await current)[0].prompt).toBe("新会话");
  expect((await store.load("B:0"))[0].prompt).toBe("新会话");
  api.mockResolvedValueOnce(success([{ prompt: "回页后" }]));
  expect((await store.load("B:1"))[0].prompt).toBe("回页后");
  expect(api).toHaveBeenCalledTimes(3);
});

it("多页配置跨页去重，同批随机抽取最多十条且不改变原列表", async () => {
  const random = vi.fn().mockReturnValueOnce(0.999).mockReturnValueOnce(0.999).mockReturnValueOnce(0)
    .mockReturnValue(0);
  const { GuideTaskStore, guideTaskBatch, api } = harness(random);
  const records = Array.from({ length: 100 }, (_, i) => ({ prompt: String(i) }));
  api.mockResolvedValueOnce({ code: "0000", data: { records, total: 102 } })
    .mockResolvedValueOnce(success([{ prompt: "99" }, { prompt: "100" }]));
  const list = await new GuideTaskStore().load("A");
  expect(api).toHaveBeenLastCalledWith("Task", 2, 100);
  expect(list).toHaveLength(101);
  expect(guideTaskBatch(list).map(item => item.prompt)).toEqual(["100", "99", "0", "1", "2", "3", "4", "5", "6", "7"]);
  expect(guideTaskBatch(list).map(item => item.prompt)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  expect(list).toHaveLength(101);
});
