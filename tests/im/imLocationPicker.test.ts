import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { imChatPlusActions } from "@/utils/im/imCreationEntries";
import { parseImLocationCard } from "@/utils/im/imLocationCard";
import { distanceMeters, nearbyPlaces, locationEnvelope, locationPoint, locationResults, systemLocationPoint } from "@/utils/im/imLocationPicker";
import { loadUtsClass, utsForPlatform } from "./runtimeHarness";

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

it("App 所有会话页面均展示位置入口，不支持的平台不展示", () => {
  const menu = (type: number, agent: boolean, system: boolean, app: boolean) =>
    imChatPlusActions(type, type === 2, "", agent, false, false, system, true, true, app);
  expect(menu(1, false, false, true)).toContain("location");
  expect(menu(2, false, false, true)).toContain("location");
  expect(menu(1, true, false, true)).toContain("location");
  expect(menu(2, false, true, true)).toContain("location");
  expect(menu(1, false, false, false)).not.toContain("location");
});

it("构造可由聊天卡解码的 GCJ-02 消息，保留会话长整型及 JSON 转义", () => {
  const id = "9123456789012345678";
  const wire = locationEnvelope(id, "client", "device", sample);
  expect(wire).toContain('"convId":' + id + ',');
  const sent = JSON.parse(wire);
  expect(sent).toMatchObject({ msgType: "location", clientMsgId: "client", deviceId: "device", body: { provider: "amap" } });
  expect(parseImLocationCard(sent.body)).toEqual({ ...sample, latitude: 30.537333, longitude: 104.098958 });
  const unnamed = JSON.parse(locationEnvelope(id, "client", "device", locationPoint(30.5, 104.1, "", "  ")));
  expect(unnamed.body).toEqual({ latitude: 30.5, longitude: 104.1, provider: "amap" });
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

it("附近候选保留落点、合并重复项、按直线距离排序并过滤三公里外的地点", () => {
  const anchor = locationPoint(30, 104, "地铁站", "站外");
  const duplicate = locationPoint(30.0005, 104, "地铁站", "站内");
  const building = locationPoint(30.002, 104, "写字楼", "");
  const residential = locationPoint(30.01, 104, "小区", "");
  const distant = locationPoint(30.03, 104, "商场", "");
  expect(nearbyPlaces(anchor, [distant, residential, building, duplicate, { ...building, name: "别名" }, anchor]))
    .toEqual([anchor, building, residential]);
});

it("分类查询部分出错仍返回有效地点，全部失败时向页面报告失败", async () => {
  const request = vi.fn().mockRejectedValue(new Error("offline"))
    .mockResolvedValueOnce({ code: "0000", data: [sample] });
  const search = loadUtsClass("servers/imLocation.uts", "searchImNearby", {
    request, locationResults, SUCCESS_CODE: "0000",
    apiResData: (res: any) => res.data, apiResCode: (res: any) => res.code,
  });
  expect(await search(sample)).toEqual([sample]);
  expect(new Set(request.mock.calls.map(([opts]) => opts.url)).size).toBeGreaterThan(1);
  await expect(search(sample)).rejects.toThrow();
});

it("Android 首次只申请前台定位，拒绝后不尝试系统定位，已有权限不重复申请", async () => {
  const requestSystemPermission = vi.fn((_activity, _perms, _ok, denied) => denied(false, []));
  const checkSystemPermissionGranted = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  const ensure = loadUtsClass("utils/im/imLocationPermission.uts", "ensurePickLocationPermission", {
    UTSAndroid: { getUniActivity: () => ({}), checkSystemPermissionGranted, requestSystemPermission },
  }, "APP-ANDROID");
  expect(await ensure()).toBe(false);
  expect(requestSystemPermission.mock.calls[0][1]).toEqual(["android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"]);
  expect(await ensure()).toBe(true);
  expect(requestSystemPermission).toHaveBeenCalledOnce();
});

function setupPicker(platform: "APP-ANDROID" | "APP-IOS" | "APP-HARMONY" = "APP-ANDROID") {
  let script = readFileSync("subpackages/pages/im-location/pick.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^import .*$/gm, "");
  script = utsForPlatform(script, platform);
  const code = transformSync(script, { loader: "ts" }).code;
  const delayed = () => {
    let resolve!: (data: any) => void;
    const promise = new Promise<any>(ok => { resolve = ok; });
    return { promise, resolve };
  };
  const old = delayed();
  const reverse = delayed();
  let onLoad: (opts: any) => void;
  let ready: () => void;
  let show: () => void;
  let locate: (opts: any) => void;
  let locationFailure: (error: { errCode: number }) => void;
  let locationOptions: any;
  const permission = vi.fn().mockResolvedValue(true);
  const searchImNearby = vi.fn().mockResolvedValue([sample]);
  const send = vi.fn();
  const back = vi.fn();
  const showModal = vi.fn();
  const openAppAuthorizeSetting = vi.fn();
  const getAppAuthorizeSetting = vi.fn().mockReturnValue({ locationAuthorized: "denied" });
  const getSystemSetting = vi.fn().mockReturnValue({ locationEnabled: true });
  const scope = {
    ref: (value: unknown) => ({ value }), computed: (getter: () => unknown) => ({ get value() { return getter(); } }),
    uni: { getWindowInfo: () => ({ windowHeight: 800 }), getLocation: (opts: { success: typeof locate; fail: typeof locationFailure }) => { locationOptions = opts; locate = opts.success; locationFailure = opts.fail; }, navigateBack: back, hideKeyboard() {}, showModal, openAppAuthorizeSetting, getAppAuthorizeSetting, getSystemSetting },
    onReady: (fn: typeof ready) => { ready = fn; }, ensurePickLocationPermission: permission,
    onLoad: (fn: typeof onLoad) => { onLoad = fn; }, onShow: (fn: typeof show) => { show = fn; }, onUnload() {}, onBackPress() {},
    IM_SESSION_CLEARED: "clear", eventBus: { on() {} }, getImSessionStamp: () => "A",
    takeLocationPick: () => ({ stamp: "A", demo: false, send }),
    translate: (key: string) => key, emptyI18nParams: () => ({}), locationPoint, systemLocationPoint,
    pointKey: (point: typeof sample) => point.longitude + "," + point.latitude,
    searchImPlaces: (query: string) => query === "old" ? old.promise : Promise.resolve([sample]),
    reverseImPlace: () => reverse.promise, searchImNearby, nearbyPlaces, distanceMeters,
  };
  vi.useFakeTimers();
  const picker = new Function(...Object.keys(scope), code + "\nreturn { input, results, select, pickPoint, cancel, canSend, locate, notice, dragSheet, finishSheetDrag, sheetHeight, sheetExpanded, keyboard, resize };")(...Object.values(scope));
  onLoad!({ id: "1" });
  return { picker, permission, ready: ready!, show: show!, showModal, openAppAuthorizeSetting, getAppAuthorizeSetting, getSystemSetting, locationOptions: () => locationOptions, locationCallback: () => locate, locationFailure: () => locationFailure, send, back, old, reverse, searchImNearby };
}

it("选点面板跟随拖动并保持地图空间，键盘打开时恢复原高度", () => {
  const { picker } = setupPicker();
  expect(picker.sheetHeight.value).toBe("46%");
  picker.dragSheet(-50);
  expect(parseFloat(picker.sheetHeight.value)).toBeCloseTo(418);
  picker.dragSheet(-1000);
  expect(parseFloat(picker.sheetHeight.value)).toBeCloseTo(560);
  picker.sheetExpanded.value = true;
  picker.finishSheetDrag();
  expect(picker.sheetHeight.value).toBe("70%");
  picker.dragSheet(1000);
  expect(parseFloat(picker.sheetHeight.value)).toBeCloseTo(368);
  picker.resize({ detail: { height: 250 } });
  expect(picker.sheetHeight.value).toBe("46%");
  picker.dragSheet(-50);
  expect(picker.sheetHeight.value).toBe("46%");
  picker.resize({ detail: { height: 0 } });
  expect(picker.sheetHeight.value).toBe("70%");
});

it("鸿蒙请求高精度定位并留出授权时间，超时后不接受迟到结果", async () => {
  const { picker, ready, locationOptions, locationCallback, searchImNearby, reverse } = setupPicker("APP-HARMONY");
  ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(locationOptions()).toMatchObject({ provider: "system", type: "wgs84", isHighAccuracy: true, highAccuracyExpireTime: 6000 });
  await vi.advanceTimersByTimeAsync(10001);
  expect(picker.notice.value).toBe("Mobile.Location.locating");
  await vi.advanceTimersByTimeAsync(20000);
  expect(picker.notice.value).toBe("Mobile.Location.manual");
  reverse.resolve(sample);
  locationCallback()(sample);
  await vi.advanceTimersByTimeAsync(0);
  expect(searchImNearby).not.toHaveBeenCalled();
  expect(picker.canSend.value).toBe(false);
});

it("鸿蒙拒绝高精度权限时提示设置，重试获准后可以选点", async () => {
  const { picker, ready, locationFailure, locationCallback, showModal, reverse } = setupPicker("APP-HARMONY");
  ready();
  await vi.advanceTimersByTimeAsync(0);
  locationFailure()({ errCode: 1505800 });
  expect(picker.notice.value).toBe("Mobile.Location.permissionDenied");
  expect(showModal).toHaveBeenCalledOnce();
  expect(picker.canSend.value).toBe(false);
  await picker.locate();
  reverse.resolve(sample);
  locationCallback()(sample);
  await vi.advanceTimersByTimeAsync(0);
  expect(picker.canSend.value).toBe(true);
});

it("系统定位总开关关闭时直接提示，不发起授权或定位请求", async () => {
  const { picker, ready, permission, getSystemSetting, locationCallback } = setupPicker();
  getSystemSetting.mockReturnValue({ locationEnabled: false });
  ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(picker.notice.value).toBe("Mobile.Location.systemDisabled");
  expect(permission).not.toHaveBeenCalled();
  expect(locationCallback()).toBeUndefined();
});

it("iOS 系统开关预检查不阻断定位，并按实际定位错误提示", async () => {
  const { picker, ready, permission, getSystemSetting, locationCallback, locationFailure } = setupPicker("APP-IOS");
  getSystemSetting.mockReturnValue({ locationEnabled: false });
  ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(getSystemSetting).not.toHaveBeenCalled();
  expect(permission).toHaveBeenCalledOnce();
  expect(locationCallback()).toBeDefined();
  locationFailure()({ errCode: 1505003 });
  expect(picker.notice.value).toBe("Mobile.Location.systemDisabled");
});

it("系统定位关闭时提示开启系统设置，其他定位失败保留手动选点提示", async () => {
  const { picker, ready, locationFailure } = setupPicker();
  ready();
  await vi.advanceTimersByTimeAsync(0);
  locationFailure()({ errCode: 1505003 });
  expect(picker.notice.value).toBe("Mobile.Location.systemDisabled");
  await picker.locate();
  locationFailure()({ errCode: 1505701 });
  expect(picker.notice.value).toBe("Mobile.Location.engineUnavailable");
  await picker.locate();
  locationFailure()({ errCode: 1505602 });
  expect(picker.notice.value).toBe("Mobile.Location.manual");
});

it("拒绝定位后可以跳过，前往设置并授权返回时自动重试", async () => {
  const { picker, permission, ready, show, showModal, openAppAuthorizeSetting, getAppAuthorizeSetting, locationCallback } = setupPicker();
  permission.mockResolvedValueOnce(false);
  ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(showModal).toHaveBeenCalledOnce();
  showModal.mock.calls[0][0].success({ confirm: false });
  expect(openAppAuthorizeSetting).not.toHaveBeenCalled();
  expect(picker.notice.value).toBe("Mobile.Location.permissionDenied");
  permission.mockResolvedValueOnce(false);
  await picker.locate();
  showModal.mock.calls[1][0].success({ confirm: true });
  expect(openAppAuthorizeSetting).toHaveBeenCalledOnce();
  getAppAuthorizeSetting.mockReturnValue({ locationAuthorized: "authorized" });
  show();
  await vi.advanceTimersByTimeAsync(0);
  expect(locationCallback()).toBeDefined();
});

it("页面就绪后申请，拒绝和定位超时均保留手动入口，迟到的坐标不触发查询", async () => {
  const { picker, permission, ready, locationCallback, searchImNearby, reverse } = setupPicker();
  permission.mockResolvedValueOnce(false);
  expect(permission).not.toHaveBeenCalled();
  ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(locationCallback()).toBeUndefined();
  expect(picker.notice.value).toBe("Mobile.Location.permissionDenied");
  expect(picker.canSend.value).toBe(false);
  await picker.locate();
  await vi.advanceTimersByTimeAsync(10001);
  expect(picker.notice.value).toBe("Mobile.Location.manual");
  reverse.resolve(sample);
  locationCallback()(sample);
  await vi.advanceTimersByTimeAsync(0);
  expect(searchImNearby).not.toHaveBeenCalled();
  expect(picker.canSend.value).toBe(false);
});

it("首次授权完成后自动定位并刷新附近列表", async () => {
  const { picker, permission, ready, locationCallback, searchImNearby, reverse } = setupPicker();
  let allow!: (granted: boolean) => void;
  permission.mockImplementationOnce(() => new Promise<boolean>(resolve => { allow = resolve; }));
  ready();
  expect(locationCallback()).toBeUndefined();
  allow(true);
  await vi.advanceTimersByTimeAsync(0);
  reverse.resolve(sample);
  locationCallback()(sample);
  await vi.advanceTimersByTimeAsync(0);
  expect(searchImNearby).toHaveBeenCalledOnce();
  expect(picker.results.value.length).toBeGreaterThan(0);
  expect(picker.canSend.value).toBe(true);
});

it("小幅拖图复用附近结果且保持新落点置顶，跨出缓存范围后重新查询", async () => {
  const { picker, reverse, searchImNearby } = setupPicker();
  reverse.resolve(null);
  for (const offset of [0, 0.001, 0.003]) {
    const point = locationPoint(sample.latitude + offset, sample.longitude, "落点", "");
    picker.pickPoint(point);
    await vi.advanceTimersByTimeAsync(230);
    expect(picker.results.value[0]).toEqual(point);
    expect(picker.canSend.value).toBe(true);
    expect(searchImNearby).toHaveBeenCalledTimes(offset < 0.003 ? 1 : 2);
  }
});

it("选择搜索结果时补全详细地址，保留结果名称和坐标；切换搜索后忽略迟到的地址", async () => {
  const { picker, reverse } = setupPicker();
  picker.input({ detail: { value: "new" } });
  await vi.advanceTimersByTimeAsync(301);
  picker.select(0);
  expect(picker.canSend.value).toBe(false);
  reverse.resolve(locationPoint(0, 0, "附近其他地点", "四川省成都市高新区吉龙一街645号"));
  await vi.advanceTimersByTimeAsync(0);
  expect(picker.results.value[0]).toEqual({ ...sample, address: "四川省成都市高新区吉龙一街645号 成都\n吉龙一街" });
  expect(picker.canSend.value).toBe(true);

  const next = setupPicker();
  next.picker.input({ detail: { value: "new" } });
  await vi.advanceTimersByTimeAsync(301);
  next.picker.select(0);
  next.picker.input({ detail: { value: "other" } });
  next.reverse.resolve(locationPoint(0, 0, "旧地点", "旧地址"));
  await vi.advanceTimersByTimeAsync(301);
  expect(next.picker.results.value).toEqual([sample]);
  expect(next.picker.canSend.value).toBe(false);
});

it("搜索结果无法逆解析时保留原始地址并允许发送", async () => {
  const { picker, reverse } = setupPicker();
  picker.input({ detail: { value: "new" } });
  await vi.advanceTimersByTimeAsync(301);
  picker.select(0);
  reverse.resolve(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(picker.results.value).toEqual([sample]);
  expect(picker.canSend.value).toBe(true);
});

it("旧搜索、逆解析和首次定位晚到均不能改写新选择，取消不会发送", async () => {
  const { picker, ready, locationCallback, send, back, old, reverse } = setupPicker();
  ready();
  await vi.advanceTimersByTimeAsync(0);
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
  locationCallback()({ latitude: 1, longitude: 1 });
  await vi.advanceTimersByTimeAsync(10);
  expect(picker.results.value).toEqual([sample]);
  expect(picker.canSend.value).toBe(true);
  picker.cancel();
  expect(back).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});
