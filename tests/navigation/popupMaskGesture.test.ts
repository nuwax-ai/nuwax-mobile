import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPopupBackEdgeStart } from "../../utils/popupMaskGesture.uts";

const source = readFileSync("components/uni-modal-popup/uni-modal-popup.uvue", "utf8");

function forPlatform(script: string, platform: string): string {
  const active = [true];
  return script.split("\n").filter((line) => {
    const directive = line.match(/^\s*\/\/\s*#(ifdef|ifndef|endif)\s*(.*)$/);
    if (directive == null) return active.at(-1);
    if (directive[1] === "endif") active.pop();
    else {
      const match = directive[2].split("||").some((flag) => ["APP", platform].includes(flag.trim()));
      active.push(Boolean(active.at(-1)) && (directive[1] === "ifdef" ? match : !match));
    }
    return false;
  }).join("\n");
}

function mount(platform: string) {
  const script = forPlatform(source.split('<script setup lang="uts">')[1].split("</script>")[0], platform)
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];/gm, "");
  const handlers = "open, close, visible, onHostTouchStart, onClickOverlay, onMaskTouchEnd"
    + (platform === "APP-ANDROID" ? ", onMaskTouchStart, onMaskTouchCancel" : "");
  const context: Record<string, unknown> = {
    defineProps: () => ({}),
    withDefaults: (_: unknown, defaults: object) => ({ ...defaults, position: "bottom" }),
    ref: (value: unknown) => ({ value }),
    inject: (_: string, fallback: unknown) => fallback,
    computed: (get: () => unknown) => ({ get value() { return get(); } }),
    defineEmits: () => vi.fn(),
    defineExpose: vi.fn(),
    watch: vi.fn(),
    onUnmounted: vi.fn(),
    ReliableTap: class { reset() {} },
    registerBackInterceptionGlobals: vi.fn(),
    translateText: (key: string) => key,
    isPopupBackEdgeStart,
    uni: { getWindowInfo: () => ({ windowWidth: 360 }) },
    console: { log: vi.fn() },
  };
  const code = transformSync(script, { loader: "ts" }).code;
  const api = new Function(...Object.keys(context), `${code}\nreturn { ${handlers} };`)(...Object.values(context));
  api.open();
  vi.advanceTimersByTime(500);
  return api;
}

const touch = (clientX: number) => ({ touches: [{ clientX, clientY: 300 }], changedTouches: [{ clientX, clientY: 300 }] });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("弹窗蒙层关闭", () => {
  it.each([5, 355])("Android 从边缘 %i 起手的返回手势不提前关闭，留给 page-container 拦截", (x) => {
    const popup = mount("APP-ANDROID");
    popup.onMaskTouchStart(touch(x));
    popup.onMaskTouchCancel();
    expect(popup.visible.value).toBe(true);
    // 手势中途放弃后，下一次正常点蒙层仍能关闭
    popup.onMaskTouchStart(touch(180));
    popup.onMaskTouchEnd();
    expect(popup.visible.value).toBe(false);
  });

  it("Android 正常点按蒙层（含边缘）和非边缘的触摸取消仍关闭弹窗", () => {
    for (const x of [5, 180, 355]) {
      const popup = mount("APP-ANDROID");
      popup.onMaskTouchStart(touch(x));
      popup.onMaskTouchEnd();
      expect(popup.visible.value).toBe(false);
    }
    const cancelled = mount("APP-ANDROID");
    cancelled.onMaskTouchStart(touch(180));
    cancelled.onMaskTouchCancel();
    expect(cancelled.visible.value).toBe(false);

    const unknown = mount("APP-ANDROID");
    unknown.onMaskTouchStart({ touches: [], changedTouches: [] });
    unknown.onMaskTouchCancel();
    expect(unknown.visible.value).toBe(false);
  });

  it.each(["APP-IOS", "APP-HARMONY"])("%s 点蒙层仍关闭弹窗", (platform) => {
    const popup = mount(platform);
    popup.onHostTouchStart();
    popup.onClickOverlay();
    expect(popup.visible.value).toBe(false);
  });
});
