import { describe, expect, it } from "vitest";
import {
  parseHomeBrandingCache,
  serializeHomeBrandingCache,
} from "@/utils/homeBrandingCache.uts";

describe("homeBrandingCache", () => {
  it("round-trips site name and slogan for first-frame branding", () => {
    const raw = serializeHomeBrandingCache("女娲伙伴", "<b>蒲静</b>，今天做点什么？");
    expect(parseHomeBrandingCache(raw)).toEqual({
      siteName: "女娲伙伴",
      homeSlogan: "<b>蒲静</b>，今天做点什么？",
    });
  });

  it("returns null for missing, malformed or blank branding cache", () => {
    expect(parseHomeBrandingCache(null)).toBeNull();
    expect(parseHomeBrandingCache("")).toBeNull();
    expect(parseHomeBrandingCache("{bad json")).toBeNull();
    expect(parseHomeBrandingCache(JSON.stringify({ siteName: " ", homeSlogan: "" }))).toBeNull();
  });
});
