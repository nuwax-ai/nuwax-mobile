import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// 执行 Android UTS 模块的真实守卫，原生视图树/绘制观察器仅作行为模拟。
const source = readFileSync("utils/androidChatVideoLayout.uts", "utf8")
  .replace(/^import .+;$/gm, "").replace(/\bexport /g, "").replace(/\.toInt\(\)/g, "");
const code = transformSync(source, { loader: "ts" }).code;

function harness() {
  const listeners = new Set<any>();
  const observer = {
    isAlive: () => true,
    addOnPreDrawListener: (guard: unknown) => listeners.add(guard),
    removeOnPreDrawListener: vi.fn((guard: unknown) => listeners.delete(guard)),
  };
  class View {
    width = 662; height = 497; attached = true; layoutRequested = false;
    parent: View | null = null;
    getWidth() { return this.width; }
    getHeight() { return this.height; }
    getParent() { return this.parent; }
    isAttachedToWindow() { return this.attached; }
    isLayoutRequested() { return this.layoutRequested; }
    getViewTreeObserver() { return observer; }
    invalidate = vi.fn();
    requestLayout = vi.fn(() => { this.layoutRequested = true; });
  }
  class ViewGroup extends View {
    children: View[] = [];
    getChildCount() { return this.children.length; }
    getChildAt(i: number) { return this.children[i]; }
    add(view: View) { this.children.push(view); view.parent = this; }
  }
  class TextureView extends View {}
  const inline = new ViewGroup();
  const root = new ViewGroup();
  const inner = new ViewGroup();
  const texture = new TextureView();
  inline.add(root); root.add(inner); inner.add(texture);
  const fullscreenHost = new ViewGroup();
  const setProperty = vi.fn();
  const element = {
    parentElement: { getAndroidView: () => inline, getBoundingClientRect: () => ({ width: inline.width / 3.31, height: inline.height / 3.31 }) },
    getAndroidView: () => texture, // 真实 video API 返回纹理，非被全屏搬动的 root。
    style: { setProperty },
  };
  const api = new Function("View", "ViewGroup", "TextureView", "ref", `${code};return {prepareAndroidChatVideoInlineLayout,cancelAndroidChatVideoInlineLayout,confirmAndroidChatVideoControls,androidChatVideoControlsPlayerId,androidChatVideoHiddenBarPlayerId};`)(View, ViewGroup, TextureView, (value: unknown) => ({ value }));
  return {
    inline, root, texture, element, setProperty, observer, listeners,
    confirm: (fullscreen: boolean) => api.confirmAndroidChatVideoControls("chatVideoPlayer-42", fullscreen),
    controls: api.androidChatVideoControlsPlayerId, hiddenBar: api.androidChatVideoHiddenBarPlayerId,
    arm: (id = "chatVideoPlayer-42") => api.prepareAndroidChatVideoInlineLayout(id, element),
    cancel: (id = "") => api.cancelAndroidChatVideoInlineLayout(id),
    draw: () => [...listeners].map(guard => guard.onPreDraw()),
    enter: () => { root.parent = fullscreenHost; root.width = texture.width = 1200; root.height = texture.height = 2640; },
    exit: () => {
      root.parent = inline; root.height = texture.height = 497;
      // 返回首拍先关闭系统条并拒绝绘制，下一拍再评估布局。
      expect([...listeners].map(guard => guard.onPreDraw())).toEqual([false]);
      expect(api.androidChatVideoControlsPlayerId.value).toBe("");
    },
    layout: () => { root.width = texture.width = inline.width; root.height = texture.height = inline.height; root.layoutRequested = false; },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("allows normal inline and fullscreen draws without changing dimensions", () => {
  const h = harness(); h.arm();
  expect(h.draw()).toEqual([true]);
  h.enter();
  expect(h.draw()).toEqual([true]);
  vi.advanceTimersByTime(1500);
  expect(h.listeners.size).toBe(1); // 不因入口看门狗打断真正的全屏。
  expect(h.setProperty).not.toHaveBeenCalled();
});

it("fails open if the platform rejects a style write", () => {
  const h = harness(); h.arm(); h.enter(); h.draw(); h.exit();
  h.setProperty.mockImplementation(() => { throw new Error("disposed"); });
  expect(h.draw()).toEqual([true]);
  expect(h.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
