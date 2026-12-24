import { beforeEach, expect, it } from "vitest";
import { isTenantFeatureEnabled } from "@/utils/tenantFeatures.uts";

beforeEach(() => uni.removeStorageSync("TENANT_CONFIG_INFO"));

it("只关闭租户明确禁用的功能，旧缓存、损坏缓存及缺字段保持原有行为", () => {
  const keys = ["videoEnabled", "meetingEnabled", "paEnabled"];
  for (const key of keys) expect(isTenantFeatureEnabled(key)).toBe(true);
  uni.setStorageSync("TENANT_CONFIG_INFO", "invalid-json");
  for (const key of keys) expect(isTenantFeatureEnabled(key)).toBe(true);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ videoEnabled: false, meetingEnabled: true }));
  expect(isTenantFeatureEnabled("videoEnabled")).toBe(false);
  expect(isTenantFeatureEnabled("meetingEnabled")).toBe(true);
  expect(isTenantFeatureEnabled("paEnabled")).toBe(true);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ meetingEnabled: false, paEnabled: false }));
  expect(isTenantFeatureEnabled("videoEnabled")).toBe(true);
  expect(isTenantFeatureEnabled("meetingEnabled")).toBe(false);
  expect(isTenantFeatureEnabled("paEnabled")).toBe(false);
});
