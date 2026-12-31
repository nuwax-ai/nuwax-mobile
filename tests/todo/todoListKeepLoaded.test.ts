import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";

const source = readFileSync("pages/todo/todo.uvue", "utf8");
const slice = (from: string, to: string) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`Missing ${from}`);
  return source.slice(start, end);
};
const names = ["mine", "created", "open", "done"];
const code = transformSync([
  slice("class TodoFace", "const t = "),
  slice("let mineToken", "function readText"),
  slice("/** 追加分页行", "/**\n   * 拉取我要办的列表"),
  slice("/** 我要办的列表触底加载", "/**\n   * 量 Tab 行内容宽"),
  slice("onShow(() => {", "/**\n   * from 标识来源列表"),
].join("\n"), { loader: "ts" }).code;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount(total: number) {
  const server = { total, fail: false, version: "v1", calls: [] as string[] };
  const writes: number[] = [];
  const state: Record<string, { value: any }> = {};
  for (const name of names) {
    for (const key of ["Items", "Total", "LoadingMore", "Loaded", "Refreshing", "Loading"]) {
      state[name + key] = { value: key === "Items" ? [] : key === "Total" ? 0 : false };
    }
  }
  let rows: any[] = [];
  state.mineItems = { get value() { return rows; }, set value(next) { rows = next; writes.push(next.length); } };
  let show = () => {};
  const fetch = async (page: number, size: number) => {
    server.calls.push(`${page}/${size}`);
    if (server.fail && page === 1 && size > 30) return null;
    const records = [];
    for (let i = (page - 1) * size; i < Math.min(page * size, server.total); i++) records.push(String(i));
    return { records, total: server.total, pages: Math.ceil(server.total / size) };
  };
  const context = {
    ...state,
    pageIndex: { value: 0 }, groupMode: { value: false }, pageInstance: null, LIST_PREFETCH_PX: 480,
    createSheetRef: { value: null }, launchCustomCreate: false,
    readText: (obj: any, key: string) => (obj[key] == null ? "" : String(obj[key])),
    ensureMyUserIdReady: async () => "1",
    fetchMinePage: fetch, fetchCreatedPage: async () => ({ records: [], total: 0, pages: 0 }),
    fetchGroupPage: (_kind: number, page: number, size: number) => fetch(page, size),
    onShow: (callback: () => void) => { show = callback; },
    refreshCloudAssistantState() {},
    version: () => server.version,
  };
  const api = new Function(...Object.keys(context), `
    function mapRows(records) { return records.map((id) => Object.assign(new TodoRow(), { id, title: version() })); }
    ${code}
    return { loadMoreMine, onTodoScrollLower };`)(...Object.values(context));
  return { server, writes, state, api, show: async () => { show(); await flush(); } };
}

async function loadedThreePages() {
  const list = mount(200);
  await list.show();
  await list.api.loadMoreMine();
  await list.api.loadMoreMine();
  list.server.calls = [];
  list.writes.length = 0;
  return list;
}

describe("返回待办列表时保留已加载分页", () => {
  it("用已加载条数作为 pageSize 一次取回，之后从下一页继续加载", async () => {
    const list = await loadedThreePages();
    list.server.version = "v2";
    await list.show();
    expect(list.server.calls).toEqual(["1/90"]);
    expect(list.writes).toEqual([90]);
    expect(list.state.mineItems.value[89].title).toBe("v2");
    await list.api.loadMoreMine();
    expect(list.server.calls.at(-1)).toBe("2/90");
  });

  it("数据未变化时不替换列表", async () => {
    const list = await loadedThreePages();
    await list.show();
    expect(list.writes).toEqual([]);
  });

  it("数据减少后停在最后一页", async () => {
    const list = await loadedThreePages();
    list.server.total = 45;
    await list.show();
    expect(list.server.calls).toEqual(["1/90"]);
    expect(list.writes).toEqual([45]);
    expect(list.state.mineTotal.value).toBe(45);
  });

  it("刷新失败时保留原列表，仍可继续加载", async () => {
    const list = await loadedThreePages();
    list.server.fail = true;
    await list.show();
    expect(list.writes).toEqual([]);
    list.server.fail = false;
    await list.api.loadMoreMine();
    expect(list.server.calls.at(-1)).toBe("4/30");
    expect(list.writes).toEqual([120]);
  });
});
