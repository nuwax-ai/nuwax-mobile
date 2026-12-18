import { afterEach, expect, it, vi } from "vitest";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { imChatPlusActions } from "@/utils/im/imCreationEntries";
import { parseImLocationCard } from "@/utils/im/imLocationCard";
import { distanceMeters, locationEnvelope, locationPoint, locationResults, systemLocationPoint } from "@/utils/im/imLocationPicker";
import { loadUtsClass } from "./runtimeHarness";

const state = vi.hoisted(() => ({ stamp: "A", counter: 0 }));
vi.mock("@/utils/im/imSessionScope", () => ({
  getImSessionStamp: () => state.stamp, IM_SESSION_CLEARED: "clear",
}));
vi.mock("@/utils/common", () => ({ generateUUID: () => "uuid-" + (++state.counter) }));
import { LocationPickSession, openLocationPicker, takeLocationPick } from "@/utils/im/imLocationPickSession";

afterEach(() => {
  state.stamp = "A";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const sample = locationPoint(30.53733344, 104.0989581, 'MOD·鼎冠 "A" & B', "成都\n吉龙一街");

it("单聊、群聊开放 App 位置入口，系统、机器人及不支持的平台不展示", () => {
  const menu = (type: number, agent: boolean, system: boolean, app: boolean) =>
    imChatPlusActions(type, type === 2, "", agent, false, false, system, true, true, app);
  expect(menu(1, false, false, true)).toContain("location");
  expect(menu(2, false, false, true)).toContain("location");
  expect(menu(1, true, false, true)).not.toContain("location");
  expect(menu(2, false, true, true)).not.toContain("location");
  expect(menu(1, false, false, false)).not.toContain("location");
});

it("构造可由聊天卡解码的 GCJ-02 消息，保留会话长整型及 JSON 转义", () => {
  const id = "9123456789012345678";
  const wire = locationEnvelope(id, "client", "device", sample);
  expect(wire).toContain('"convId":' + id + ',');
  const sent = JSON.parse(wire);
  expect(sent).toMatchObject({ msgType: "location", clientMsgId: "client", deviceId: "device", body: { provider: "amap" } });
  expect(parseImLocationCard(sent.body)).toEqual({ ...sample, latitude: 30.537333, longitude: 104.098958 });
  expect(locationEnvelope("12,3", "client", "dev", sample)).toBe("");
  expect(locationEnvelope(id, "client", "dev", { ...sample, latitude: NaN })).toBe("");
  expect(locationResults([{}, null, sample, { ...sample, latitude: "0" }])).toEqual([sample]);
});

it("只转换系统定位，境外不偏移，附近结果按实际距离度量", () => {
  const point = systemLocationPoint(39.908823, 116.39747);
  expect(point.latitude).toBeCloseTo(39.910226, 5);
  expect(point.longitude).toBeCloseTo(116.403714, 5);
  expect(systemLocationPoint(51.5, -0.12)).toMatchObject({ latitude: 51.5, longitude: -0.12 });
  expect(distanceMeters(sample, sample)).toBe(0);
  expect(distanceMeters(sample, locationPoint(sample.latitude + 0.001, sample.longitude, "", ""))).toBe(111);
});

it("位置页只接收一次性编号，双击、失败重试和切换账号均不会重复或跨会话发送", async () => {
  const navigateTo = vi.fn();
  vi.stubGlobal("uni", { navigateTo });
  const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  openLocationPicker(false, send);
  openLocationPicker(false, send);
  expect(navigateTo).toHaveBeenCalledTimes(1);
  const url = navigateTo.mock.calls[0][0].url;
  expect(url).toMatch(/^\/subpackages\/pages\/im-location\/pick\?id=\d+$/);
  const session = takeLocationPick(url.split("=")[1])!;
  expect(takeLocationPick(session.id)).toBeNull();
  const first = session.send(sample);
  expect(await session.send(sample)).toBe(false);
  expect(await first).toBe(false);
  expect(await session.send(sample)).toBe(true);
  expect(await session.send(sample)).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][1]).toBe(send.mock.calls[1][1]);
  const next = new LocationPickSession("2", false, send);
  state.stamp = "B";
  expect(await next.send(sample)).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
});

it("聊天发送等待确认再插入一张卡，原会话变更后拒绝发送", async () => {
  let submit: (point: typeof sample, key: string) => Promise<boolean>;
  const send = vi.fn().mockResolvedValue({ code: "0000", data: { msgId: "1234", seq: 20, sendTime: 100 } });
  const buildConfirmedRow = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "buildConfirmedRow", { ImMsgRow });
  const rows: ImMsgRow[] = [];
  const Delivery = loadUtsClass("pages/message/components/chat-view-runtime/chat-delivery.uts", "ChatDelivery", {
    openLocationPicker: (_: boolean, callback: typeof submit) => { submit = callback; },
    ChatOutbox: class { replaceByClientMsgId(row: ImMsgRow) { rows.push(row); } },
    sendImPlace: send, SUCCESS_CODE: "0000", ImMsgRow, buildConfirmedRow,
    apiResCode: (res: { code: string }) => res.code, apiResData: (res: { data: unknown }) => res.data,
  }, "APP-ANDROID");
  const convId = { value: "9899" };
  const delivery = new Delivery({
    session: { convId, isChatCurrent: () => true },
    timeline: { messages: { value: rows }, maxSeq: () => 20, scrollToBottom: vi.fn() },
    realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn() },
    composer: { rejectIfMuted: () => false },
  });
  delivery.pickLocation();
  const first = submit!(sample, "key");
  expect(rows).toHaveLength(0);
  expect(await first).toBe(true);
  expect(await submit!(sample, "key")).toBe(true);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ locationValid: true, location: sample, msgType: "location", msgId: "1234", status: 1 });
  convId.value = "123";
  expect(await submit!(sample, "new")).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
});

it("地图选点和搜索走 IM 代理，关键词经过编码，返回坐标不会覆盖拖动落点", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce({ code: "0000", data: [sample, { name: "broken" }] })
    .mockResolvedValueOnce({ code: "0000", data: { name: "附近", address: "地址", latitude: 0, longitude: 0 } })
    .mockResolvedValueOnce({ code: "5000" });
  const api = loadUtsClass("servers/imLocation.uts", "({searchImPlaces,reverseImPlace})", {
    request, locationResults, locationPoint, SUCCESS_CODE: "0000",
    apiResData: (res: { data: unknown }) => res.data, apiResCode: (res: { code: string }) => res.code,
  });
  expect(await api.searchImPlaces("  ", null)).toEqual([]);
  expect(await api.searchImPlaces("A&B#C", sample)).toEqual([sample]);
  expect(request.mock.calls[0][0].url).toBe("/api/instant-message/location/search?keyword=A%26B%23C&lat=30.537333&lng=104.098958");
  expect(await api.reverseImPlace(sample)).toEqual({ ...sample, name: "附近", address: "地址" });
  await expect(api.searchImPlaces("A", null)).rejects.toThrow();
});

it("旧搜索、逆解析和首次定位晚到均不能改写新选择，取消不会发送", async () => {
  const { readFileSync } = await import("node:fs");
  const { transformSync } = await import("esbuild");
  const script = readFileSync("subpackages/pages/im-location/pick.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^import .*$/gm, "");
  const code = transformSync(script, { loader: "ts" }).code;
  const delayed = () => {
    let resolve!: (data: any) => void;
    const promise = new Promise<any>(ok => { resolve = ok; });
    return { promise, resolve };
  };
  const old = delayed();
  const reverse = delayed();
  let onLoad: (opts: any) => void;
  let locate: (opts: any) => void;
  const send = vi.fn();
  const back = vi.fn();
  const scope = {
    ref: (value: unknown) => ({ value }), computed: (getter: () => unknown) => ({ get value() { return getter(); } }),
    uni: { getWindowInfo: () => ({ windowHeight: 800 }), getLocation: (opts: { success: typeof locate }) => { locate = opts.success; }, navigateBack: back, hideKeyboard() {} },
    onLoad: (fn: typeof onLoad) => { onLoad = fn; }, onShow() {}, onUnload() {}, onBackPress() {},
    IM_SESSION_CLEARED: "clear", eventBus: { on() {} }, getImSessionStamp: () => "A",
    takeLocationPick: () => ({ stamp: "A", demo: false, send }),
    translate: (key: string) => key, emptyI18nParams: () => ({}), locationPoint, systemLocationPoint,
    pointKey: (point: typeof sample) => point.longitude + "," + point.latitude,
    searchImPlaces: (query: string) => query === "old" ? old.promise : Promise.resolve([sample]),
    reverseImPlace: () => reverse.promise,
  };
  vi.useFakeTimers();
  const picker = new Function(...Object.keys(scope), code + "\nreturn { input, results, select, pickPoint, cancel, canSend };")(...Object.values(scope));
  onLoad!({ id: "1" });
  picker.input({ detail: { value: "old" } });
  await vi.advanceTimersByTimeAsync(301);
  picker.pickPoint(locationPoint(30, 104, "", ""));
  await vi.advanceTimersByTimeAsync(221);
  picker.input({ detail: { value: "new" } });
  await vi.advanceTimersByTimeAsync(301);
  expect(picker.canSend.value).toBe(false);
  picker.select(0);
  old.resolve([]);
  reverse.resolve(locationPoint(30, 104, "old point", ""));
  locate!({ latitude: 1, longitude: 1 });
  await vi.advanceTimersByTimeAsync(10);
  expect(picker.results.value).toEqual([sample]);
  expect(picker.canSend.value).toBe(true);
  picker.cancel();
  expect(back).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});
