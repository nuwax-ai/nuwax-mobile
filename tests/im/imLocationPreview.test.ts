import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ stamp: "one" }));
vi.mock("@/utils/im/imSessionScope", () => ({
  getImSessionStamp: () => session.stamp, IM_SESSION_CLEARED: "session-cleared",
}));
import { locationDemoMapUrl, openLocationPreview, takeLocationPreview } from "@/utils/im/imLocationPreview";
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

it("单点只传位置标注参数，多点演示只含三个固定样例", () => {
  const point = Object.assign(new ImLocationCard(), { name: "A&key=x#B", address: "private", longitude: 104, latitude: 30 });
  const single = new URL(imLocationMarkerUrl(point));
  const multi = new URL(locationDemoMapUrl());
  for (const url of [single, multi]) {
    expect(url.origin + url.pathname).toBe("https://uri.amap.com/marker");
    expect(url.searchParams.get("callnative")).toBe("0");
  }
  expect(Object.fromEntries(single.searchParams)).toEqual({
    position: "104,30", name: point.name, coordinate: "gaode", callnative: "0", src: "nuwax-im",
  });
  expect(multi.searchParams.get("markers")?.split("|").map(m => m.split(",")[2])).toEqual(["A", "B", "C"]);
});

function mountMap() {
  const script = readFileSync(new URL("../../subpackages/pages/im-location/location-web-map.uvue", import.meta.url), "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^import .*$/gm, "");
  const hooks: Record<string, () => void> = {};
  const map = vm.runInNewContext(stripTypeScriptTypes(script) + "\n;({loaded,loadError,failed})", {
    defineProps: () => ({ source: locationDemoMapUrl() }),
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
  map.loadError({ detail: { fullUrl: "https://example.com/tile" } });
  vi.advanceTimersByTime(1);
  expect(map.failed.value).toBe(false);
  map.loadError({ detail: { fullUrl: locationDemoMapUrl() } });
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
