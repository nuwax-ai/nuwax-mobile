import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ stamp: "one" }));
vi.mock("@/utils/im/imSessionScope", () => ({
  getImSessionStamp: () => session.stamp, IM_SESSION_CLEARED: "session-cleared",
}));
import { openLocationPreview, takeLocationPreview } from "@/utils/im/imLocationPreview";
import { ImLocationCard } from "@/utils/im/imLocationCard";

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

// Exercise the ArkTS host against a controllable SDK. ArkUI layout and tile
// authentication require a Harmony build and are not covered here.
function nativeHost() {
  const path = new URL("../../uni_modules/nuwax-amap/utssdk/app-harmony/LocationMap.ets", import.meta.url);
  const src = readFileSync(path, "utf8").split("\n@Builder")[0]
    .replace(/^import .*$/gm, "").replace(/^export /gm, "");
  const manager = { registerMapViewCreatedCallback: vi.fn(), unregisterMapViewCreatedCallback: vi.fn() };
  const init = { updatePrivacyShow: vi.fn(), updatePrivacyAgree: vi.fn(), setApiKey: vi.fn() };
  const map = {
    addMarker: vi.fn(() => ({ setIcon: vi.fn(), setPosition: vi.fn(), remove: vi.fn() })),
    moveCamera: vi.fn(), setOnMapLoadedListener: vi.fn(),
  };
  const context = {
    MapViewManager: { getInstance: () => manager }, MapsInitializer: init,
    AMapPrivacyShowStatus: {}, AMapPrivacyInfoStatus: {}, AMapPrivacyAgreeStatus: {},
    LatLng: class { constructor(public lat: number, public lng: number) {} },
    MarkerOptions: class { setPosition() { return this; } setIcon() { return this; } },
    CameraUpdateFactory: { newLatLngZoom: vi.fn() },
    BitmapDescriptorFactory: { defaultMarker: vi.fn(), fromPixelMapSync: () => ({}) },
  };
  const Host = vm.runInNewContext(stripTypeScriptTypes(src) + "\nLocationMap", context);
  const notify = vi.fn();
  const host = new Host(9, 30.5, 104.1, notify);
  host.start({}, "test");
  const created = manager.registerMapViewCreatedCallback.mock.calls[0][0];
  const view = { onCreate: vi.fn(), getMapAsync: vi.fn(), onPause: vi.fn(), onResume: vi.fn(), onDestroy: vi.fn() };
  return { host, created, view, map, notify, manager };
}

it("rejects foreign and late map callbacks and releases a pending native view exactly once", () => {
  const { host, created, view, map, notify, manager } = nativeHost();
  created(view, "other");
  expect(view.onCreate).not.toHaveBeenCalled();
  created(view, host.name);
  host.dispose();
  host.dispose();
  view.getMapAsync.mock.calls[0][0](map);
  created(view, host.name);
  expect(view.onCreate).toHaveBeenCalledTimes(1);
  expect(view.onDestroy).toHaveBeenCalledTimes(1);
  expect(manager.unregisterMapViewCreatedCallback).toHaveBeenCalledWith(created);
  expect(map.addMarker).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it("updates two moving markers without rebuilding the map, pauses when hidden and rejects stale loads", () => {
  const { host, created, view, map, notify } = nativeHost();
  created(view, host.name);
  view.getMapAsync.mock.calls[0][0](map);
  const loaded = map.setOnMapLoadedListener.mock.calls[0][0];
  loaded(map);
  expect(notify).toHaveBeenCalledWith(true);
  for (let tick = 0; tick <= 600; tick++) host.demoStep(tick);
  expect(map.moveCamera).toHaveBeenCalledTimes(1);
  expect(map.addMarker).toHaveBeenCalledTimes(3);
  const moving = map.addMarker.mock.results[1].value;
  host.setVisible(false);
  host.demoStep(601);
  expect(moving.setPosition).toHaveBeenCalledTimes(600);
  host.setVisible(true);
  host.demoStep(-1);
  expect(moving.remove).toHaveBeenCalledOnce();
  host.dispose();
  loaded(map);
  expect(notify).toHaveBeenCalledOnce();
});

function detailPage(hasKey: boolean) {
  const source = readFileSync(new URL("../../subpackages/pages/im-location/im-location.uvue", import.meta.url), "utf8");
  const script = source.split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^import .*$/gm, "");
  const hooks: Record<string, (...args: any[]) => void> = {};
  const attach = vi.fn(() => 42);
  const release = vi.fn();
  const step = vi.fn();
  const point = new ImLocationCard();
  const context = {
    onLoad: (cb: () => void) => { hooks.load = cb; },
    onShow: (cb: () => void) => { hooks.show = cb; },
    onHide: (cb: () => void) => { hooks.hide = cb; },
    onUnload: (cb: () => void) => { hooks.unload = cb; },
    ref: (value: unknown) => ({ value }), ImLocationCard,
    setTimeout, clearTimeout, setInterval, clearInterval,
    eventBus: { on: vi.fn(), off: vi.fn() }, IM_SESSION_CLEARED: "logout",
    takeLocationPreview: () => ({ point, stamp: "current", demo: true }),
    getImSessionStamp: () => "current", hasNativeMapKey: () => hasKey,
    attachLocationMap: attach, releaseLocationMap: release,
    stepLocationMapDemo: step, setLocationMapVisible: vi.fn(),
  };
  const page = vm.runInNewContext(stripTypeScriptTypes(script) +
    "\n;({phase,loadMap,initMap,toggleDemo})", context);
  hooks.load({ id: "1" });
  hooks.show();
  return { page, hooks, attach, release, step };
}

it("does not initialize the SDK before consent or without a key; ignores a late callback after timeout", () => {
  vi.useFakeTimers();
  const missing = detailPage(false);
  const event = { detail: { element: {} } };
  missing.page.loadMap();
  missing.page.initMap(event);
  expect(missing.attach).not.toHaveBeenCalled();

  const { page, attach, release, hooks, step } = detailPage(true);
  page.initMap(event);
  expect(attach).not.toHaveBeenCalled();
  page.loadMap();
  page.initMap(event);
  vi.advanceTimersByTime(12001);
  expect(release).toHaveBeenCalledWith(42);
  expect(page.phase.value).toBe("error");
  page.loadMap();
  page.initMap(event);
  const callbacks = attach.mock.calls as unknown as Array<[unknown, number, number, (loaded: boolean) => void]>;
  callbacks[0][3](true);
  vi.advanceTimersByTime(1);
  expect(page.phase.value).toBe("loading");
  callbacks[1][3](true);
  vi.advanceTimersByTime(1);
  page.toggleDemo();
  vi.advanceTimersByTime(3000);
  expect(step).toHaveBeenLastCalledWith(42, 1);
  hooks.hide();
  vi.advanceTimersByTime(3000);
  expect(step).toHaveBeenCalledTimes(2);
  hooks.show();
  vi.advanceTimersByTime(3000);
  expect(step).toHaveBeenLastCalledWith(42, 2);
  hooks.unload();
  expect(vi.getTimerCount()).toBe(0);
});
