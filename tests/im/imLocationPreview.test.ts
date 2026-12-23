import { existsSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ stamp: "one" }));
vi.mock("@/utils/im/imSessionScope", () => ({
  getImSessionStamp: () => session.stamp, IM_SESSION_CLEARED: "session-cleared",
}));
import { locationMapUrl, openLocationPreview, openFavoriteLocationPreview, takeLocationPreview } from "@/utils/im/imLocationPreview";
import { ImLocationCard, imLocationMarkerUrl } from "@/utils/im/imLocationCard";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps locations out of routes, ignores double taps and expires stale or cross-account requests", () => {
  vi.useFakeTimers();
  const navigateTo = vi.fn();
  vi.stubGlobal("uni", { navigateTo });
  const point = Object.assign(new ImLocationCard(), { latitude: 30.537333, longitude: 104.098958, name: "Private place" });
  const id = (index: number) => {
    const url = navigateTo.mock.calls[index][0].url;
    expect(url).toMatch(/^\/subpackages\/pages\/im-location\/im-location\?id=\d+$/);
    return url.split("=")[1];
  };
  openLocationPreview(point, false);
  openLocationPreview(new ImLocationCard(), true);
  expect(navigateTo).toHaveBeenCalledTimes(1);
  expect(takeLocationPreview("bogus")).toBeNull();
  expect(takeLocationPreview(id(0))).toMatchObject({ point, demo: false });
  expect(takeLocationPreview(id(0))).toBeNull();
  openLocationPreview(point, false);
  session.stamp = "two";
  expect(takeLocationPreview(id(1))).toBeNull();
  openLocationPreview(point, false);
  vi.advanceTimersByTime(10001);
  expect(takeLocationPreview(id(2))).toBeNull();
});

it("跳转失败立即释放请求，过期回调和聊天行复用不会覆盖下一次预览", () => {
  vi.useFakeTimers();
  const navigateTo = vi.fn();
  vi.stubGlobal("uni", { navigateTo });
  const point = Object.assign(new ImLocationCard(), { name: "A" });
  openLocationPreview(point, false);
  const fail = navigateTo.mock.calls[0][0].fail;
  fail();
  openLocationPreview(point, false);
  fail();
  point.name = "B";
  const id = navigateTo.mock.calls[1][0].url.split("=")[1];
  expect(takeLocationPreview(id)?.point.name).toBe("A");
});

it("链接位置保留来源消息供收藏，但不把文本消息当作位置消息转发", () => {
  const navigateTo = vi.fn();
  vi.stubGlobal("uni", { navigateTo });
  openLocationPreview(new ImLocationCard(), false, "123", "", "456");
  const id = navigateTo.mock.calls[0][0].url.split("=")[1];
  expect(takeLocationPreview(id)).toMatchObject({ convId: "123", msgId: "", favoriteMsgId: "456" });
  openFavoriteLocationPreview(new ImLocationCard());
  const favoriteId = navigateTo.mock.calls[1][0].url.split("=")[1];
  expect(takeLocationPreview(favoriteId)).toMatchObject({ favorited: true, convId: "", msgId: "" });
  openLocationPreview(new ImLocationCard(), false, "123", "789", "789");
  const chatId = navigateTo.mock.calls[2][0].url.split("=")[1];
  expect(takeLocationPreview(chatId)).toMatchObject({ favorited: false, convId: "123", msgId: "789", favoriteMsgId: "789" });
});

const demoUrl = locationMapUrl(new ImLocationCard(), true);

it("演示使用本地标识，不传入消息地点，高德外链仅用于复制", () => {
  const point = Object.assign(new ImLocationCard(), { name: "A&key=x#B", address: "private", longitude: 104, latitude: 30 });
  const path = "/static/im-location.html?local=1#";
  expect(locationMapUrl(point, false)).toBe(path + "104.000000,30.000000");
  expect(locationMapUrl(point, true)).toBe(demoUrl);
  expect(demoUrl).toBe(path + "demo");
  const link = new URL(imLocationMarkerUrl(point));
  expect(link.origin + link.pathname).toBe("https://uri.amap.com/marker");
  expect(Object.fromEntries(link.searchParams)).toEqual({
    position: "104,30", name: point.name, coordinate: "gaode", callnative: "0", src: "nuwax-im",
  });
});

it("地图入口复用已有桥接脚本，全部资源位于 iOS WebView 允许读取的目录", () => {
  const html = readFileSync("static/im-location.html", "utf8");
  const entry = new URL("file:///bundle/static/im-location.html?local=1#pick/104,30/1");
  const base = new URL(html.match(/<base href="([^"]+)">/)![1], entry);
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((match) => new URL(match[1], base));
  expect(scripts.map((url) => url.pathname)).toEqual([
    "/bundle/static/uni.webview.1.5.5.js",
    "/bundle/static/app/im-location/vue.runtime.global.prod.js",
    "/bundle/static/app/im-location/map.js",
  ]);
  expect(scripts.every((url) => url.pathname.startsWith("/bundle/static/"))).toBe(true);
  expect(existsSync("static/uni.webview.1.5.5.js")).toBe(true);
  expect(scripts.some((url) => url.pathname.includes("offline-h5"))).toBe(false);
  expect(new URL("pin.svg", base).pathname).toBe("/bundle/static/app/im-location/pin.svg");
});

function mountMap() {
  const script = readFileSync(new URL("../../subpackages/pages/im-location/location-web-map.uvue", import.meta.url), "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^import .*$/gm, "");
  const hooks: Record<string, () => void> = {};
  const map = vm.runInNewContext(stripTypeScriptTypes(script) + "\n;({loaded,loadError,failed})", {
    defineEmits: () => vi.fn(),
    defineProps: () => ({ source: demoUrl }),
    ref: (value: unknown) => ({ value }),
    onMounted: (fn: () => void) => { hooks.mount = fn; },
    onUnmounted: (fn: () => void) => { hooks.unmount = fn; },
    setTimeout, clearTimeout,
  });
  hooks.mount();
  return { ...map, unmount: hooks.unmount };
}

it("忽略瓦片错误，入口失败或超时显示兜底，刷新后旧定时器不会影响新页面", () => {
  vi.useFakeTimers();
  const map = mountMap();
  map.loadError({ detail: { url: "https://example.com/tile", fullUrl: demoUrl } });
  vi.advanceTimersByTime(1);
  expect(map.failed.value).toBe(false);
  map.loadError({ detail: { url: "file:///bundle/static/im-location.html?local=1", fullUrl: "file:///bundle/" } });
  vi.advanceTimersByTime(1);
  expect(map.failed.value).toBe(true);
  map.unmount();
  const timeout = mountMap();
  const closed = mountMap();
  closed.unmount();
  const retry = mountMap();
  retry.loaded();
  vi.advanceTimersByTime(15001);
  expect(timeout.failed.value).toBe(true);
  expect(closed.failed.value).toBe(false);
  expect(retry.failed.value).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("三人共享按秒更新头像，隐藏页面、切回单点和异常输入停止更新", () => {
  const script = readFileSync(new URL("../../static/app/im-location/map.js", import.meta.url), "utf8");
  const location = { hash: "#104.098958,30.537333" };
  vi.useFakeTimers();
  vi.setSystemTime(0);
  let update = () => {};
  let visibility = () => {};
  const page = {
    hidden: false,
    getElementById: () => ({ clientWidth: 380, clientHeight: 520 }),
    addEventListener: (_name: string, fn: () => void) => { visibility = fn; },
  };
  let render: () => any;
  vm.runInNewContext(script, {
    location,
    document: page, navigator: { language: "zh-CN" }, Date, setInterval, clearInterval,
    ResizeObserver: class { observe() {} },
    window: { addEventListener: (name: string, fn: () => void) => { if (name === "hashchange") update = fn; } },
    Vue: {
      ref: (value: unknown) => ({ value }),
      createApp: (component: any) => ({ mount: () => { render = component.setup(); } }),
      h: (tag: string, props: unknown, children: unknown) => ({ tag, props, children }),
      onMounted: (fn: () => void) => fn(), onUnmounted: () => {},
    },
  });
  const pins = () => render().children.filter((node: any) => node?.tag === "span");
  expect(pins()).toHaveLength(1);
  location.hash = "#" + demoUrl.split("#")[1];
  update();
  expect(pins()).toHaveLength(3);
  expect(pins()[0].props.style).toEqual({ left: "190px", top: "260px" });
  const transforms = () => pins().map((pin: any) => pin.children.props.style.transform);
  const first = transforms();
  // At t=0 the local avatar is 40px west of its anchor. Locate must center
  // the moving participant, rather than the original sample coordinate.
  render!().children.find((node: any) => node?.tag === "button").props.onClick();
  expect(pins()[0].props.style.left).toBe("230px");
  vi.advanceTimersByTime(1000);
  expect(transforms().every((value: string, i: number) => value !== first[i])).toBe(true);
  page.hidden = true;
  visibility();
  expect(vi.getTimerCount()).toBe(0);
  page.hidden = false;
  visibility();
  expect(vi.getTimerCount()).toBe(1);
  location.hash = "#104.098958,30.537333";
  update();
  expect(pins()).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
  location.hash = "#104,30;105,30;106,30";
  update();
  expect(pins().every((pin: any) => pin.props.class === "pin")).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  location.hash = "#999,30;bad";
  update();
  expect(render!()).toBeNull();
});

it("选点地图双指和按钮缩放不误触选点，缩放后仍能拖动选点", () => {
  const script = readFileSync(new URL("../../static/app/im-location/map.js", import.meta.url), "utf8");
  const messages: any[] = [];
  let render: () => any;
  vm.runInNewContext(script, {
    location: { hash: "#pick/104,30/1" },
    document: { hidden: false, getElementById: () => ({ clientWidth: 380, clientHeight: 520 }), addEventListener() {} },
    navigator: { language: "zh-CN" }, Date, setInterval, clearInterval,
    ResizeObserver: class { observe() {} },
    window: { addEventListener() {}, uni: { webView: { postMessage: (msg: any) => messages.push(msg.data) } } },
    Vue: {
      ref: (value: unknown) => ({ value }),
      createApp: (component: any) => ({ mount: () => { render = component.setup(); } }),
      h: (tag: string, props: unknown, children: unknown) => ({ tag, props, children }),
      onMounted: (fn: () => void) => fn(), onUnmounted: () => {},
    },
  });
  const zoom = () => Number(new URL(render!().children.find((n: any) => n?.tag === "img").props.src).searchParams.get("z"));
  const event = (pointerId: number, clientX: number, clientY: number, type = "pointerup") => ({
    pointerId, clientX, clientY, type, target: { closest: () => null }, currentTarget: { setPointerCapture() {} },
  });
  const send = (name: string, e: any) => render!().props[name](e);
  const controls = () => render!().children.find((n: any) => n?.props?.class === "controls").children;
  expect(zoom()).toBe(16);
  controls()[0].props.onClick();
  expect(zoom()).toBe(17);
  controls()[1].props.onClick();
  expect(zoom()).toBe(16);
  send("onPointerdown", event(1, 100, 100));
  send("onPointerdown", event(2, 200, 100));
  send("onPointermove", event(2, 300, 100));
  expect(zoom()).toBe(17);
  send("onPointerup", event(2, 300, 100));
  send("onPointermove", event(1, 130, 100));
  send("onPointerup", event(1, 130, 100));
  expect(messages).toEqual([]);
  expect(render!().children.find((n: any) => n?.props?.class === "spot").props.style).toEqual({ left: "50%", top: "50%" });
  send("onPointerdown", event(3, 100, 100));
  send("onPointermove", event(3, 120, 100));
  send("onPointerup", event(3, 120, 100));
  expect(messages.map(message => message.type)).toEqual(["moving", "point"]);
});
