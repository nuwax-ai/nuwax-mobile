import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { readVendorCallSettingsReview, setVendorCallSettingReviewed, vendorCallPermissionSteps } from "@/utils/push/vendorCallPermissionPolicy.uts";
import { VOIP_VENDOR_CALL_REVIEW_KEY, restoreInstallScopedStorage, snapshotInstallScopedStorage } from "@/utils/installScopedStorage.uts";

describe("Android vendor call settings", () => {
  it.each([
    ["Xiaomi", ""], ["", "Redmi"], ["HUAWEI", ""], ["HONOR", ""],
    ["OPPO", ""], ["", "realme"], ["vivo", ""], ["", "iQOO"],
  ])("requires both manual checks for %s %s", (manufacturer, brand) => {
    const steps = vendorCallPermissionSteps(manufacturer, brand, false, false);
    expect(steps.map((step) => [step.id, step.ready, step.manual])).toEqual([
      ["vendorPopup", false, true], ["vendorLockScreen", false, true],
    ]);
  });

  it("keeps each user confirmation independent", () => {
    const steps = vendorCallPermissionSteps("Xiaomi", "", true, false);
    expect(steps.map((step) => step.ready)).toEqual([true, false]);
    expect(steps[0].description).toBe("Mobile.Voip.setupVendorPopupXiaomi");
    expect(vendorCallPermissionSteps("HUAWEI", "", true, true).map((step) => step.ready)).toEqual([true, true]);
  });

  it("does not invent vendor switches on unrelated Android devices", () => {
    expect(vendorCallPermissionSteps("Google", "Pixel", false, false)).toEqual([]);
    expect(vendorCallPermissionSteps("", "", false, false)).toEqual([]);
  });
});

it("includes vendor checks in the overall Android call alert list", () => {
  const module = { exports: {} as Record<string, any> };
  const source = readFileSync("features/voip/permissionSettings.uts", "utf8");
  const code = transformSync(source, { loader: "ts", format: "cjs" }).code;
  runInNewContext(code, {
    module, exports: module.exports, UTSJSONObject, uni,
    require: (name: string) => {
      if (name === "@/uni_modules/nuwax-voip") return { getVoipPresentationStatus: () => "{}" };
      if (name === "@/utils/push/pushBackgroundStatus") return { readBackgroundRestricted: () => ({ supported: true, restricted: false }) };
      if (name === "@/utils/push/vendorCallPermissionPolicy") return { readVendorCallSettingsReview, vendorCallPermissionSteps };
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  uni.removeStorageSync(VOIP_VENDOR_CALL_REVIEW_KEY);
  const status = { manufacturer: "Xiaomi", sdk: 36, notificationsAllowed: true, overlayAllowed: true, channelImportance: 4, channelEnabled: true, channelSoundEnabled: true } as unknown as UTSJSONObject;
  const steps = module.exports.androidCallAlertSteps(status);
  expect(steps.filter((step: { manual?: boolean }) => step.manual).map((step: { id: string; ready: boolean }) => [step.id, step.ready])).toEqual([
    ["vendorPopup", false], ["vendorLockScreen", false],
  ]);
  setVendorCallSettingReviewed(status, "vendorPopup", true);
  expect(module.exports.androidCallAlertSteps(status).find((step: { id: string }) => step.id === "vendorPopup").ready).toBe(true);
  expect(module.exports.androidCallAlertSteps(status).find((step: { id: string }) => step.id === "vendorLockScreen").ready).toBe(false);

  // A fresh system reading takes precedence over a previous manual confirmation.
  status["vendorPopup"] = false;
  status["vendorLockScreen"] = true;
  const detected = module.exports.androidCallAlertSteps(status);
  expect(detected.find((step: { id: string }) => step.id === "vendorPopup")).toMatchObject({ ready: false, manual: false });
  expect(detected.find((step: { id: string }) => step.id === "vendorLockScreen")).toMatchObject({ ready: true, manual: false });

  status["vendorPopup"] = true;
  expect(module.exports.androidCallAlertSteps(status).find((step: { id: string }) => step.id === "vendorPopup")).toMatchObject({ ready: true, manual: false });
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
