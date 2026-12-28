import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformWithOxc } from "vite";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync("features/voip/components/return-to-call.uvue", "utf8")
  .split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^\s*import .*;$/gm, "");
const { code } = await transformWithOxc(source, "return-to-call.ts", { lang: "ts" });

function mount() {
  const win = { windowWidth: 360, windowHeight: 720, safeAreaInsets: { left: 0, right: 0, bottom: 20 } };
  const restore = vi.fn();
  let resize = () => {};
  const api = runInNewContext(code + '\n({ button, topOffset, rightOffset, startDrag, moveDrag, endDrag, cancelDrag, restoreCall })', {
    ref: (value: unknown) => ({ value }),
    computed: (get: () => unknown) => ({ get value() { return get(); } }),
    watch: (source: { value: boolean }, callback: (value: boolean) => void) => callback(source.value),
    onResize: (callback: () => void) => { resize = callback; },
    uni: { getWindowInfo: () => win },
    getStatusBarHeight: () => 22,
    getVoipSnapshot: () => ({ state: "active" }),
    voipRevision: { value: 1 },
    voipSystemRingingOnly: { value: false },
    restoreVoipCall: restore,
  });
  api.button.value = { getBoundingClientRect: () => ({ width: 104, height: 44 }) };
  const touch = (screenX: number, screenY: number) => ({ screenX, screenY });
  return {
    win, restore, resize,
    position: () => [api.rightOffset.value, api.topOffset.value],
    start: (x: number, y: number) => api.startDrag({ touches: [touch(x, y)] }),
    move: (x: number, y: number) => api.moveDrag({ touches: [touch(x, y)] }),
    end: (x: number, y: number) => api.endDrag({ touches: [], changedTouches: [touch(x, y)] }),
    cancel: api.cancelDrag, click: api.restoreCall,
  };
}

describe("返回通话浮窗", () => {
  it("从按下位置跟手移动，松手停留并吞掉补发点击，紧接着轻点仍能返回", () => {
    const f = mount();
    expect(f.position()).toEqual([16, 126]);
    f.start(290, 150);
    f.move(180, 360);
    expect(f.position()).toEqual([126, 336]);
    f.end(170, 370);
    f.click();
    expect(f.position()).toEqual([136, 346]);
    expect(f.restore).not.toHaveBeenCalled();
    f.start(170, 370);
    f.move(173, 368);
    f.end(173, 370);
    f.click();
    expect(f.position()).toEqual([136, 346]);
    expect(f.restore).toHaveBeenCalledOnce();
  });

  it("按实测宽度限制四边，窗口缩小时仍能触及", () => {
    const f = mount();
    f.win.safeAreaInsets.left = 12;
    f.win.safeAreaInsets.right = 10;
    f.start(290, 150);
    f.move(360, 0);
    expect(f.position()).toEqual([18, 30]);
    f.end(0, 720);
    expect(f.position()).toEqual([236, 648]);
    f.win.windowHeight = 400;
    f.win.windowWidth = 300;
    f.resize();
    expect(f.position()).toEqual([176, 328]);
  });

  it("漏掉移动事件时仍按抬手坐标移动，往返拖动也不会触发返回", () => {
    const f = mount();
    f.start(290, 150);
    f.end(190, 150);
    f.click();
    expect(f.position()).toEqual([116, 126]);
    f.start(190, 150);
    f.move(190, 240);
    f.end(190, 150);
    f.click();
    expect(f.position()).toEqual([116, 126]);
    expect(f.restore).not.toHaveBeenCalled();
  });

  it("系统取消手势后忽略残余移动、抬手和点击", () => {
    const f = mount();
    f.start(290, 150);
    f.cancel();
    f.move(100, 300);
    f.end(100, 300);
    f.click();
    expect(f.position()).toEqual([16, 126]);
    expect(f.restore).not.toHaveBeenCalled();
  });
});
