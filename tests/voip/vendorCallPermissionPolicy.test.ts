import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { classifyOemPushVendor } from "@/utils/push/pushBackgroundPolicy.uts";
import { isVendorCallManaged, readVendorCallSettingsReview, setVendorCallSettingReviewed, vendorCallMergedDescription } from "@/utils/push/vendorCallPermissionPolicy.uts";
import { VOIP_VENDOR_CALL_REVIEW_KEY } from "@/utils/installScopedStorage.uts";

type Step = { id: string, description: string, ready: boolean | null, manual?: boolean, group?: string };
type CallSettings = { androidCallAlertSteps: (status: UTSJSONObject | null) => Step[], readAndroidCallPresentation: () => UTSJSONObject | null };

/**
 * permissionSettings.uts is APP-ANDROID only, so vitest cannot import it: transpile it and run it
 * against the given Android readings. Pure policy modules stay real; only native APIs are stubbed.
 */
function loadPermissionSettings(reading: { brand: string, batteryIgnored: boolean }): CallSettings {
  const module = { exports: {} as Record<string, any> };
  const source = readFileSync("features/voip/permissionSettings.uts", "utf8");
  const code = transformSync(source, { loader: "ts", format: "cjs" }).code;
  runInNewContext(code, {
    module, exports: module.exports, UTSJSONObject, uni,
    require: (name: string) => {
      if (name === "android.os.Build") return { BRAND: reading.brand };
      if (name === "android.content.Intent") return { FLAG_ACTIVITY_NEW_TASK: 0x10000000 };
      if (name === "@/uni_modules/nuwax-voip") return { getVoipPresentationStatus: () => '{"supported":true}' };
      if (name === "@/utils/push/pushBackgroundStatus") return {
        readBackgroundRestricted: () => ({ supported: true, restricted: false }),
        readBatteryOptimization: () => ({ supported: true, ignored: reading.batteryIgnored }),
      };
      if (name === "@/utils/push/pushBackgroundPolicy") return { classifyOemPushVendor };
      if (name === "@/utils/push/vendorCallPermissionPolicy") return { isVendorCallManaged, readVendorCallSettingsReview, vendorCallMergedDescription };
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return module.exports as CallSettings;
}

const step = (settings: CallSettings, status: UTSJSONObject | null, id: string): Step | undefined =>
  settings.androidCallAlertSteps(status).find((step) => step.id === id);
const manualSteps = (settings: CallSettings, status: UTSJSONObject | null) =>
  settings.androidCallAlertSteps(status).filter((step) => step.manual).map((step) => [step.id, step.description, step.ready]);

beforeEach(() => uni.removeStorageSync(VOIP_VENDOR_CALL_REVIEW_KEY));

describe("Android vendor call settings", () => {
  it.each([["Xiaomi", ""], ["", "Redmi"], ["vivo", ""], ["", "iQOO"], ["HUAWEI", ""], ["HONOR", ""], ["OPPO", ""]])("needs the manual vendor check for %s %s", (manufacturer, brand) => {
    expect(isVendorCallManaged(manufacturer, brand)).toBe(true);
  });

  it.each([
    ["Google", "Pixel"], ["Samsung", "Galaxy"], ["", ""],
  ])("omits OEM-specific checks for %s %s", (manufacturer, brand) => {
    expect(isVendorCallManaged(manufacturer, brand)).toBe(false);
  });

});

describe("vendor checks in the Android call alert list", () => {
  const settings = loadPermissionSettings({ brand: "iQOO", batteryIgnored: false });
  const xiaomi = {
    manufacturer: "Xiaomi", sdk: 36, notificationsAllowed: true, overlayAllowed: true,
    channelImportance: 4, channelEnabled: true, channelSoundEnabled: true,
  } as unknown as UTSJSONObject;

  it("merges the two vendor switches into one manual check that needs both confirmations", () => {
    expect(manualSteps(settings, xiaomi)).toEqual([
      ["vendor", "Mobile.Voip.setupVendorMergedXiaomi", false],
      ["startup", "Mobile.Voip.setupStartup", false],
    ]);
    setVendorCallSettingReviewed(xiaomi, "vendorPopup", true);
    expect(step(settings, xiaomi, "vendor")?.ready).toBe(false);
    setVendorCallSettingReviewed(xiaomi, "vendorLockScreen", true);
    expect(step(settings, xiaomi, "vendor")).toMatchObject({ ready: true, manual: true, group: "enhanced" });
    // 自启动 has no public reading and keeps its own confirmation.
    expect(step(settings, xiaomi, "startup")?.ready).toBe(false);
    setVendorCallSettingReviewed(xiaomi, "vendorStartup", true);
    expect(step(settings, xiaomi, "startup")).toMatchObject({ ready: true, manual: true });
  });

  it("reads the Xiaomi battery optimization instead of asking the user", () => {
    expect(step(settings, xiaomi, "battery")).toMatchObject({ ready: false });
    expect(step(settings, xiaomi, "battery")).not.toHaveProperty("manual");
    const ignoring = loadPermissionSettings({ brand: "iQOO", batteryIgnored: true });
    expect(step(ignoring, xiaomi, "battery")).toMatchObject({ ready: true });
  });

  // The Android bridge reports both Xiaomi switches (vendorPopup / vendorLockScreen) through AppOps.
  // That reading decides the merged check: it wins over a manual confirmation, and none is asked for.
});

describe("manual vendor setting confirmations", () => {
  const redmi = { manufacturer: "Xiaomi", sdk: 36 } as unknown as UTSJSONObject;
  beforeEach(() => uni.removeStorageSync(VOIP_VENDOR_CALL_REVIEW_KEY));

  it("persists only the specific user-reviewed setting and resets it on rechecking", () => {
    expect(readVendorCallSettingsReview(redmi)["vendorPopup"]).not.toBe(true);
    setVendorCallSettingReviewed(redmi, "vendorPopup", true);
    expect(readVendorCallSettingsReview(redmi)["vendorPopup"]).toBe(true);
    expect(readVendorCallSettingsReview(redmi)["vendorLockScreen"]).not.toBe(true);
    setVendorCallSettingReviewed(redmi, "vendorLockScreen", true);
    setVendorCallSettingReviewed(redmi, "vendorPopup", false);
    expect(readVendorCallSettingsReview(redmi)["vendorPopup"]).toBe(false);
    expect(readVendorCallSettingsReview(redmi)["vendorLockScreen"]).toBe(true);
  });

  it("does not carry confirmation across manufacturer or Android version changes", () => {
    setVendorCallSettingReviewed(redmi, "vendorPopup", true);
    expect(readVendorCallSettingsReview({ manufacturer: "Xiaomi", sdk: 37 } as unknown as UTSJSONObject)["vendorPopup"]).not.toBe(true);
    expect(readVendorCallSettingsReview({ manufacturer: "HUAWEI", sdk: 36 } as unknown as UTSJSONObject)["vendorPopup"]).not.toBe(true);
  });

});
