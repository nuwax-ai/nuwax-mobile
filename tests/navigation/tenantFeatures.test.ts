import { beforeEach, expect, it } from "vitest";
import { isTenantFeatureEnabled, isTenantFeatureExplicitlyEnabled } from "@/utils/tenantFeatures.uts";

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


it("记忆入口按 paEnabled 严格开启：仅显式 true 显示，其余隐藏", () => {
  expect(isTenantFeatureExplicitlyEnabled("paEnabled")).toBe(false);
  uni.setStorageSync("TENANT_CONFIG_INFO", "invalid-json");
  expect(isTenantFeatureExplicitlyEnabled("paEnabled")).toBe(false);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({}));
  expect(isTenantFeatureExplicitlyEnabled("paEnabled")).toBe(false);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ paEnabled: false }));
  expect(isTenantFeatureExplicitlyEnabled("paEnabled")).toBe(false);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ paEnabled: "false" }));
  expect(isTenantFeatureExplicitlyEnabled("paEnabled")).toBe(false);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ paEnabled: true }));
  expect(isTenantFeatureExplicitlyEnabled("paEnabled")).toBe(true);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ paEnabled: "true" }));
  expect(isTenantFeatureExplicitlyEnabled("paEnabled")).toBe(true);
});
