import { setImmediate as flushPromises } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const ref = (value: unknown) => ({ value });
const api = { apiResCode: response => response.code, apiResData: response => response.data, SUCCESS_CODE: 0 };

// Execute the page and service functions with controlled transport and UI dependencies.
function handlers(source: string, names: string[], scope: Record<string, unknown>) {
  const declarations = names.map(name => {
    const match = new RegExp("^([ ]*)(?:export )?((?:async )?function " + name + "\\()", "m").exec(source);
    if (!match) throw new Error("Missing handler " + name);
    const start = match.index + match[0].indexOf(match[2]);
    const end = source.indexOf("\n" + match[1] + "}", start) + match[1].length + 2;
    return source.slice(start, end);
  });
  return new Function(...Object.keys(scope), transformSync(declarations.join("\n"), {loader: "ts"}).code +
    "\nreturn {" + names.join(",") + "};")(...Object.values(scope));
}

it("refetches the same keyword after clearing, rejects a stale response, and retries errors", async () => {
  const State = loadUtsClass("subpackages/pages/im-search/search-request.uts", "SearchRequest", { ref });
  const message = new State();
  let resolveOld!: (response: unknown) => void;
  const search = vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
    .mockResolvedValueOnce({code: 0, rows: ["fresh"]}).mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({code: 0, rows: ["recovered"]});
  const scope = { ...api, keyword: ref(""), submittedKw: ref(""), activeTab: ref("messages"),
    searchSeq: 0, debounceTimer: 0, msgSearch: message, contactsSearch: new State(), convsSearch: new State(), msgAllSearch: new State(),
    msgRows: ref([]), msgAllRows: ref([]), contactRows: ref([]), convRows: ref([]), contactsDegraded: ref(false),
    ensureConvBriefs: vi.fn(), apiImSearchMessages: search, parseMsgItems: response => response.rows, MSG_PAGE_SIZE: 50 };
  const page = handlers(readFileSync("subpackages/pages/im-search/im-search.uvue", "utf8"), ["submitKeyword","handleClear","runSearch","fetchMessages"], scope);
  page.submitKeyword("same");
  page.handleClear();
  page.submitKeyword("same");
  await Promise.resolve();
  resolveOld({code: 0, rows: ["stale"]});
  await Promise.resolve();
  expect(scope.msgRows.value).toEqual(["fresh"]);
  page.handleClear();
  page.submitKeyword("same");
  await flushPromises();
  expect(message.failed.value).toBe(true);
  page.runSearch();
  await Promise.resolve();
  expect(scope.msgRows.value).toEqual(["recovered"]);
  expect(search).toHaveBeenCalledTimes(4);
});

it("finds the 101st group, deduplicates overlaps and rejects a repeating cursor", async () => {
  const first = Array.from({length: 100}, (_, i) => ({convId: String(i + 1)}));
  const fetch = vi.fn(async cursor => ({code: 0, data: cursor === "" ? {records: first, nextCursor: "p2"} :
    {records: [first[99], {convId: "101"}], nextCursor: ""}}));
  const {loadImGroupDirectory} = handlers(readFileSync("servers/imGroupDirectory.uts", "utf8"), ["loadImGroupDirectory"], {...api, getImSessionStamp: () => "s", apiImMyGroups: fetch});
  const ids: string[] = [];
  expect(await loadImGroupDirectory(() => true, rows => ids.push(...rows.map(row => row.convId)))).toBe(true);
  expect(ids).toEqual([...first.map(row => row.convId), "101"]);
  fetch.mockResolvedValue({code: 0, data: {records: first, nextCursor: "stalled"}});
  expect(await loadImGroupDirectory(() => true, vi.fn())).toBe(false);
});

it("retains the group-member cursor after a rejected request and resumes without duplicates", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({code: 0, data: {records: [{userId: "1"}, {userId: "2"}], nextCursor: ""}});
  const {apiImConvMembersPage} = handlers(readFileSync("servers/im.uts", "utf8"), ["apiImConvMembersPage"], {...api, apiImConvMembers: fetch, ImConvMembersPage: class { records = []; nextCursor = ""; }});
  const saved = vi.fn();
  const members = ref([{userId: "1"}]);
  const chainFailed = ref(false), chainRunning = ref(false);
  const scope = {apiImConvMembersPage, members, chainFailed, chainRunning, membersSession: 1, convId: ref("g"),
    chainCursor: "", chainRawRecords: [], copyMembers: rows => rows.slice(), parseMemberRow: row => row,
    applyContactStates: vi.fn(), resolveRowAvatars: vi.fn(), writeMembersCache: saved};
  const page = handlers(readFileSync("subpackages/pages/im-group-members/im-group-members.uvue", "utf8"), ["chainMembers", "handleChainRetry"], scope);
  await page.chainMembers(1, "page2");
  expect(chainFailed.value).toBe(true);
  expect(chainRunning.value).toBe(false);
  expect(saved).not.toHaveBeenCalled();
  page.handleChainRetry();
  await flushPromises();
  expect(saved).toHaveBeenCalledOnce();
  expect(members.value).toEqual([{userId:"1"}, {userId:"2"}]);
  expect(fetch.mock.calls).toEqual([["g", "page2"], ["g", "page2"]]);
  expect(chainFailed.value).toBe(false);
});

it("matches search rows by conversation id and type, and never borrows a personal avatar for a group", () => {
  const convBriefs = ref([]);
  const scope = { convBriefs, ConvBrief: class {}, readString: (obj, key) => obj[key] ?? "",
    readNumber: (obj, key, fallback) => obj[key] ?? fallback,
    conversationAvatarUrl: loadUtsClass("utils/im/listAvatar.uts", "conversationAvatarUrl", {}, "APP-ANDROID") };
  const page = handlers(readFileSync("subpackages/pages/im-search/im-search.uvue", "utf8"),
    ["readBriefs", "briefOf", "briefAvatar", "convAvatar", "msgAvatarSrc", "groupAvatar", "contactAvatar"], scope);
  const row = {convId: "1", convType: 1, avatarRaw: "", name: "taskagent1110"};
  expect(page.convAvatar(row)).toBe("");
  convBriefs.value = page.readBriefs([
    {convId: "1", peerName: row.name, peerAvatar: "flower", avatar: "generic"},
    {convId: "2", name: row.name, convType: 2, peerAvatar: "wrong", avatar: "group"},
  ]);
  expect(page.convAvatar(row)).toBe("flower");
  expect(page.contactAvatar({avatarRaw: "", p2pConvId: "1"})).toBe("flower");
  expect(page.msgAvatarSrc(row)).toBe("flower");
  expect(page.convAvatar({...row, avatarRaw: "new"})).toBe("new");
  expect(page.groupAvatar({...row, kind: "group"})).toBe("");
  expect(page.groupAvatar({...row, kind: "group", convId: "2"})).toBe("group");
  expect(page.groupAvatar({...row, kind: "team", convId: "2"})).toBe("");
});

it("shows a cached search avatar immediately and ignores the previous row's late result", async () => {
  let finish!: (path: string) => void;
  const resolve = vi.fn(() => new Promise<string>(done => { finish = done; }));
  const avatars = { cached: raw => raw === "flower" ? "/cache/flower" : "", blocked: raw => raw === "missing", resolve };
  const display = ref(""), failed = ref(false), props = {source: "rabbit"};
  const {bind} = handlers(readFileSync("subpackages/pages/im-search/search-avatar.uvue", "utf8"), ["bind"],
    { avatars, props, display, failed, version: 0 });
  bind(props.source);
  props.source = "flower";
  bind(props.source);
  expect(display.value).toBe("/cache/flower");
  finish("/cache/rabbit");
  await flushPromises();
  expect(display.value).toBe("/cache/flower");
  props.source = "missing";
  bind(props.source);
  expect(display.value).toBe("");
  expect(failed.value).toBe(true);
  bind("");
  expect(failed.value).toBe(false);
  expect(resolve).toHaveBeenCalledExactlyOnceWith("rabbit");
});
