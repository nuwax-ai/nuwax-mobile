import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { classifyOemPushVendor } from "@/utils/push/pushBackgroundPolicy.uts";
import { isVendorCallManaged, readVendorCallSettingsReview, setVendorCallSettingReviewed, vendorCallMergedDescription } from "@/utils/push/vendorCallPermissionPolicy.uts";
import { VOIP_VENDOR_CALL_REVIEW_KEY, restoreInstallScopedStorage, snapshotInstallScopedStorage } from "@/utils/installScopedStorage.uts";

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
      // vapor（V10）后 Build.BRAND 与系统页跳转经 nuwax-android-permissions 插件完成
      if (name === "@/uni_modules/nuwax-android-permissions") return { getBuildBrand: () => reading.brand, openMiuiAutoStartSettings: () => true };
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
  it.each([
    ["Xiaomi", ""], ["", "Redmi"], ["", "POCO"],
    ["vivo", ""], ["", "iQOO"],
    ["HUAWEI", ""], ["HONOR", ""], ["OPPO", ""], ["", "OnePlus"], ["", "realme"],
  ])("needs the manual vendor check for %s %s", (manufacturer, brand) => {
    expect(isVendorCallManaged(manufacturer, brand)).toBe(true);
  });

  it.each([
    ["Google", "Pixel"], ["Samsung", "Galaxy"], ["", ""],
  ])("omits OEM-specific checks for %s %s", (manufacturer, brand) => {
    expect(isVendorCallManaged(manufacturer, brand)).toBe(false);
  });

  it.each([
    ["Xiaomi", "", "Xiaomi"], ["", "Redmi", "Xiaomi"], ["", "POCO", "Xiaomi"],
    ["vivo", "", "Vivo"], ["", "iQOO", "Vivo"],
    ["HUAWEI", "", "Other"], ["HONOR", "", "Other"], ["OPPO", "", "Other"],
    ["", "OnePlus", "Other"], ["", "realme", "Other"],
  ])("describes the merged vendor check for %s %s with the %s guide", (manufacturer, brand, guide) => {
    expect(vendorCallMergedDescription(manufacturer, brand)).toBe(`Mobile.Voip.setupVendorMerged${guide}`);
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

  it("identifies the vendor from the Android brand when the bridge omits the manufacturer", () => {
    expect(manualSteps(settings, settings.readAndroidCallPresentation())).toEqual([
      ["vendor", "Mobile.Voip.setupVendorMergedVivo", false],
    ]);
  });

  it("adds no vendor check to a brand without manual switches", () => {
    const unmanaged = loadPermissionSettings({ brand: "Galaxy", batteryIgnored: false });
    expect(manualSteps(unmanaged, unmanaged.readAndroidCallPresentation())).toEqual([]);
  });

  // The Android bridge reports both Xiaomi switches (vendorPopup / vendorLockScreen) through AppOps.
  // That reading decides the merged check: it wins over a manual confirmation, and none is asked for.
  it("lets a Xiaomi system reading of the vendor switches decide the merged check without a manual confirmation", () => {
    const reading = (vendorPopup: boolean, vendorLockScreen: boolean) => ({
      manufacturer: "Xiaomi", brand: "Redmi", sdk: 36, vendorPopup, vendorLockScreen,
    }) as unknown as UTSJSONObject;
    setVendorCallSettingReviewed(xiaomi, "vendorPopup", true);
    setVendorCallSettingReviewed(xiaomi, "vendorLockScreen", true);
    expect(step(settings, reading(false, true), "vendor")).toMatchObject({ ready: false, manual: false });
    expect(step(settings, reading(true, true), "vendor")).toMatchObject({ ready: true, manual: false });
  });

  it("marks the Xiaomi vendor switches ready from the system reading alone, before any confirmation", () => {
    const bothOn = {
      manufacturer: "Xiaomi", brand: "Redmi", sdk: 36, vendorPopup: true, vendorLockScreen: true,
    } as unknown as UTSJSONObject;
    expect(readVendorCallSettingsReview(bothOn)["vendorPopup"]).not.toBe(true);
    expect(step(settings, bothOn, "vendor")).toMatchObject({ ready: true, manual: false });
  });

  it("keeps the reading of one Xiaomi switch above its confirmation when the other cannot be read", () => {
    const reading = {
      manufacturer: "Xiaomi", brand: "Redmi", sdk: 36, vendorPopup: false,
    } as unknown as UTSJSONObject;
    setVendorCallSettingReviewed(xiaomi, "vendorPopup", true);
    setVendorCallSettingReviewed(xiaomi, "vendorLockScreen", true);
    // 后台弹出界面 reads off, so the item is not ready even though both were confirmed;
    // 锁屏显示 has no reading, so its confirmation stays available.
    expect(step(settings, reading, "vendor")).toMatchObject({ ready: false, manual: true });
  });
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

  it("preserves the reviewed state when install-scoped storage is restored", () => {
    setVendorCallSettingReviewed(redmi, "vendorPopup", true);
    const saved = snapshotInstallScopedStorage();
    uni.removeStorageSync(VOIP_VENDOR_CALL_REVIEW_KEY);
    restoreInstallScopedStorage(saved);
    expect(readVendorCallSettingsReview(redmi)["vendorPopup"]).toBe(true);
  });
});
