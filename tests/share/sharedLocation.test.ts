import { afterEach, expect, it, vi } from "vitest";
import { parseSharedLocation, isSharedMapUrl } from "@/utils/share/sharedLocation.uts";
import { resolveSharedLocation } from "@/servers/sharedLocation.uts";

afterEach(() => vi.unstubAllGlobals());

it("reads Amap and Tencent map shares with captions, labels and encoded coordinates", () => {
  expect(parseSharedLocation("位置 https://uri.amap.com/marker?position=104.1,30.5&name=天府广场&address=成都。"))
    .toMatchObject({ latitude: 30.5, longitude: 104.1, name: "天府广场", address: "成都" });
  expect(parseSharedLocation("https://apis.map.qq.com/uri/v1/marker?marker=coord%3A30.5%2C104.1%3Btitle%3A广场%3Baddr%3A成都"))
    .toMatchObject({ latitude: 30.5, longitude: 104.1, name: "广场", address: "成都" });
  expect(parseSharedLocation("qqmap://map/marker?marker=coord:30.5,104.1;title:广场;addr:成都"))
    .toMatchObject({ latitude: 30.5, longitude: 104.1 });
});

it("normalizes Baidu and geo coordinates to GCJ-02 and retains place labels", () => {
  const baidu = parseSharedLocation("https://api.map.baidu.com/marker?location=30.5056925697851,104.10660812132016&title=广场");
  expect(baidu?.latitude).toBeCloseTo(30.5, 4);
  expect(baidu?.longitude).toBeCloseTo(104.1, 4);
  expect(parseSharedLocation("https://api.map.baidu.com/marker?location=30.5,104.1&coord_type=gcj02"))
    .toMatchObject({ latitude: 30.5, longitude: 104.1 });
  const geo = parseSharedLocation("geo:0,0?q=30.5,104.1(广场)");
  expect(geo?.name).toBe("广场");
  expect(geo?.longitude).toBeGreaterThan(104.1);
});

it("rejects invalid, ambiguous, non-map and unsupported coordinate inputs", async () => {
  for (const text of ["geo:91,180", "geo:,", "https://uri.amap.com/marker?position=NaN,30",
    "https://api.map.baidu.com/marker?location=30,104&coord_type=bd09mc",
    "https://example.test/marker?position=104,30", "https://map.qq.com/marker?coord=30,104,100",
    "https://uri.amap.com/marker?position=104,30 https://example.test/article"]) {
    expect(parseSharedLocation(text)).toBeNull();
  }
  expect(isSharedMapUrl("https://map.qq.com.attacker.test/a")).toBe(false);
  const request = vi.fn();
  vi.stubGlobal("uni", { request });
  expect(await resolveSharedLocation("https://example.test/article")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("resolves a map short link through a redirect and embedded marker without forwarding credentials", async () => {
  const request = vi.fn((options) => {
    if (options.url.includes("surl")) options.success({ statusCode: 302, header: {
      Location: "https://uri.amap.com/page" }, data: "" });
    else options.success({ statusCode: 200, header: {}, data:
      '<a href="https://uri.amap.com/marker?position=104.1,30.5&amp;name=广场">打开地图</a>' });
  });
  vi.stubGlobal("uni", { request });
  expect(await resolveSharedLocation("在这里 https://surl.amap.com/example"))
    .toMatchObject({ latitude: 30.5, longitude: 104.1, name: "广场" });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.every(([options]) => options.header == null)).toBe(true);
});

it("ends redirect loops and failed map resolution with a link fallback", async () => {
  const request = vi.fn((options) => options.success({ statusCode: 200, header: {},
    data: '<a href="https://surl.amap.com/loop">map</a>' }));
  vi.stubGlobal("uni", { request });
  expect(await resolveSharedLocation("https://surl.amap.com/loop")).toBeNull();
  expect(request).toHaveBeenCalledOnce();
  request.mockImplementationOnce(options => options.fail({}));
  expect(await resolveSharedLocation("https://j.map.baidu.com/test")).toBeNull();
});
