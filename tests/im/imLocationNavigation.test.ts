import { expect, it } from "vitest";
import { ImLocationCard } from "@/utils/im/imLocationCard";
import { locationNavigationUrl } from "@/utils/im/imLocationNavigation";

it("向所选地图传递正确的 GCJ-02 目的地并编码名称", () => {
  const point = Object.assign(new ImLocationCard(), { latitude: 30.537333, longitude: 104.098958 });
  const name = "地点 & 一号";
  const amap = new URL(locationNavigationUrl("amap", point, name, false));
  expect(amap.protocol).toBe("amapuri:");
  expect(amap.searchParams.get("dlat")).toBe("30.537333");
  expect(amap.searchParams.get("dlon")).toBe("104.098958");
  expect(amap.searchParams.get("dname")).toBe(name);
  expect(amap.searchParams.get("dev")).toBe("0");
  expect(new URL(locationNavigationUrl("amap", point, name, true)).protocol).toBe("iosamap:");
  const baidu = new URL(locationNavigationUrl("baidu", point, name, true));
  expect(baidu.searchParams.get("destination")).toBe("30.537333,104.098958");
  expect(baidu.searchParams.get("coord_type")).toBe("gcj02");
  expect(baidu.searchParams.get("origin")).toBe("我的位置");
  expect(baidu.searchParams.get("src")).toBe("ios.nuwax.mobile");
  const tencent = new URL(locationNavigationUrl("tencent", point, name, false));
  expect(tencent.searchParams.get("tocoord")).toBe("30.537333,104.098958");
  expect(tencent.searchParams.get("to")).toBe(name);
  expect(tencent.searchParams.get("fromcoord")).toBe("CurrentLocation");
  expect(locationNavigationUrl("unknown", point, name, false)).toBe("");
});
