import { describe, expect, it } from "vitest";
import { imLocationMarkerUrl, parseImAmapLinks, parseImLocationCard } from "@/utils/im/imLocationCard";

describe("位置消息卡片", () => {
  it("只接收合法的数字坐标，保留坐标系并编码高德跳转参数", () => {
    const location = parseImLocationCard({ latitude: 30.537333, longitude: 104.098958, name: " 陆肖&地铁 ", address: " 成都 " });
    expect(location).toMatchObject({ latitude: 30.537333, longitude: 104.098958, name: "陆肖&地铁", address: "成都" });
    expect(imLocationMarkerUrl(location!)).toContain("position=104.098958,30.537333&name=%E9%99%86%E8%82%96%26%E5%9C%B0%E9%93%81");
    for (const bad of [null, {}, { latitude: "1", longitude: 2 }, { latitude: 91, longitude: 2 }, { latitude: 1, longitude: Infinity }]) {
      expect(parseImLocationCard(bad)).toBeNull();
    }
  });
  it("与 PC 一致处理无名称的位置和多个坐标参数", () => {
    const unnamed = parseImLocationCard({ latitude: 30.5, longitude: 104.1 })!;
    expect(new URL(imLocationMarkerUrl(unnamed)).searchParams.get("name")).toBe("位置");
    expect(parseImAmapLinks("https://uri.amap.com/marker?lat=bad&latitude=30.12345678&lon=no&lng=104.12345678"))
      .toMatchObject([{ latitude: 30.123457, longitude: 104.123457 }]);
    expect(parseImAmapLinks("https://uri.amap.com/marker?lat=bad&position=%20104.1%20%2C%2030.5%20"))
      .toMatchObject([{ latitude: 30.5, longitude: 104.1 }]);
    expect(parseImAmapLinks("https://uri.amap.com/marker?lat=1e2&lng=104")).toEqual([]);
    expect(parseImAmapLinks("https://uri.amap.com/marker?lat=90.0000004&lng=104")).toEqual([]);
  });
  it("只将独占正文的有效高德链接转换为卡片", () => {
    expect(parseImAmapLinks("https://uri.amap.com/marker?position=104.1%2C30.5&name=%E9%99%86%E8%82%96")).toMatchObject([
      { latitude: 30.5, longitude: 104.1, name: "陆肖" },
    ]);
    expect(parseImAmapLinks("https://ditu.amap.com/ssr/regeo?lon=104.1&lat=30.5")).toHaveLength(1);
    expect(parseImAmapLinks("https://ditu.amap.com/ssr/regeo?longitude=104.1&latitude=30.5&addr=Chengdu")).toMatchObject([
      { latitude: 30.5, longitude: 104.1, address: "Chengdu" },
    ]);
    expect(parseImAmapLinks("https://uri.amap.com/marker?location=104.1%2C30.5")).toMatchObject([
      { latitude: 30.5, longitude: 104.1 },
    ]);
    expect(parseImAmapLinks("https://ditu.amap.com/ssr/regeo?lon=104.1&lat=30.5。" )).toHaveLength(1);
    for (const text of ["请看 https://uri.amap.com/marker?position=104,30", "https://amap.com.evil.test/x?lat=30&lon=104", "https://uri.amap.com/x?position=500,30"]) {
      expect(parseImAmapLinks(text)).toEqual([]);
    }
  });
});

it("群聊和私聊共享的消息解码器保留位置消息坐标", async () => {
  const { loadUtsClass } = await import("./runtimeHarness");
  const { ImMsgRow } = await import("@/pages/message/components/chat-view-model/message-types.uts");
  const decode = loadUtsClass("pages/message/components/chat-view-model/message-record.uts", "decodeMessageRecord", {
    ImMsgRow, parseImLocationCard, applyChatRichText: () => {}, parseAgentStatusDetail: () => [],
    aggregateAgentStatus: () => ({ has: false }),
  });
  for (const convType of [1, 2]) {
    const row = decode({ convType, msgType: "location", body: { latitude: 30.5, longitude: 104.1 }, digest: "[位置]" }, [], () => "");
    expect(row.locationValid).toBe(true);
    expect(row.location).toMatchObject({ latitude: 30.5, longitude: 104.1 });
  }
  const bad = decode({ msgType: "location", body: { latitude: 999, longitude: 104 }, digest: "[位置]" }, [], () => "");
  expect(bad.locationValid).toBe(false);
  expect(bad.digest).toBe("[位置]");
});

it("地图瓦片使用高德坐标居中且跨日期变更线时经度安全回绕", async () => {
  const { imLocationTiles } = await import("@/utils/im/imLocationCard");
  const location = parseImLocationCard({ latitude: 30.537333, longitude: 104.098958 })!;
  const tiles = imLocationTiles(location);
  expect(tiles.length).toBeGreaterThan(0);
  expect(tiles.length).toBeLessThanOrEqual(4);
  const offsets = tiles.map(tile => tile.style.match(/-?[\d.]+/g)!.map(Number));
  for (const x of [0, 124, 249]) for (const y of [0, 47, 95]) {
    expect(offsets.some(([left, top]) => x >= left && x < left + 256 && y >= top && y < top + 256)).toBe(true);
  }
  expect(tiles.every((tile) => /^https:\/\/webrd0[1-4]\.is\.autonavi\.com\/appmaptile\?/.test(tile.url))).toBe(true);
  expect(tiles.every((tile) => /left:-?\d/.test(tile.style) && /top:-?\d/.test(tile.style))).toBe(true);
  const edge = imLocationTiles(parseImLocationCard({ latitude: 0, longitude: 180 })!);
  expect(edge.some((tile) => tile.url.includes("&x=0&"))).toBe(true);
  expect(edge.some((tile) => tile.url.includes("&x=65535&"))).toBe(true);
});

it("限流滑动保留同一位置的地图，复用卡片时不显示上一条的位置", async () => {
  const { ImLocationTilePreview } = await import("@/utils/im/imLocationCard");
  const preview = new ImLocationTilePreview();
  const first = parseImLocationCard({ latitude: 30.537333, longitude: 104.098958 })!;
  const next = parseImLocationCard({ latitude: 30.65, longitude: 104.08 })!;
  expect(preview.resolve(first, false)).toEqual([]);
  const loaded = preview.resolve(first, true);
  expect(loaded.length).toBeGreaterThan(0);
  for (let i = 0; i < 4; i++) {
    expect(preview.resolve(first, false)).toBe(loaded);
    expect(preview.resolve(first, true)).toBe(loaded);
  }
  expect(preview.resolve(next, false)).toEqual([]);
  expect(preview.resolve(next, true)).not.toEqual(loaded);
});
