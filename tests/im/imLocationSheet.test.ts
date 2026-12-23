import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";

it("只响应把手上的有效上下滑动，并忽略取消及多指操作", () => {
  const source = readFileSync("subpackages/pages/im-location/location-sheet-handle.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0];
  const code = transformSync(source, { loader: "ts" }).code;
  const emit = vi.fn();
  const handle = new Function("defineEmits", code + "\nreturn { start, move, end, cancel };")(() => emit);
  const point = (x: number, y: number) => ({ clientX: x, clientY: y });
  const start = (x: number, y: number) => handle.start({ touches: [point(x, y)] });
  const end = (x: number, y: number) => handle.end({ touches: [], changedTouches: [point(x, y)] });

  start(100, 200); handle.move({ touches: [point(102, 170)] }); end(102, 140);
  start(100, 140); handle.move({ touches: [point(102, 170)] }); end(102, 200);
  expect(emit.mock.calls).toEqual([
    ["begin"], ["drag", -30], ["expand"], ["finish"],
    ["begin"], ["drag", 30], ["collapse"], ["finish"],
  ]);
  emit.mockClear();
  start(100, 200); end(105, 180);
  start(100, 200); end(170, 155);
  start(100, 200); handle.cancel({}); end(100, 140);
  handle.start({ touches: [point(100, 200), point(110, 200)] }); end(100, 140);
  expect(emit.mock.calls.filter(([event]) => event == "expand" || event == "collapse" || event == "drag")).toEqual([]);
});

it("详情面板按实际高度跟随拖动，并忽略过期的测量结果", () => {
  const source = readFileSync("subpackages/pages/im-location/im-location.uvue", "utf8");
  const code = transformSync(source.slice(source.indexOf("const sheetExpanded ="), source.indexOf("const demo =")), { loader: "ts" }).code;
  const callbacks: Array<(result: unknown[]) => void> = [];
  const query = { in: () => query, select: () => query, boundingClientRect: () => query, exec: (cb: typeof callbacks[number]) => callbacks.push(cb) };
  const sheet = new Function("ref", "getCurrentInstance", "uni", code + "\nreturn { sheetExpanded, sheetDragHeight, beginSheetDrag, dragSheet, finishSheetDrag };")(
    (value: unknown) => ({ value }), () => ({ proxy: {} }), { createSelectorQuery: () => query, getWindowInfo: () => ({ windowHeight: 800 }) },
  );
  sheet.beginSheetDrag(); callbacks.shift()!([{ height: 240 }]);
  sheet.dragSheet(-80);
  expect(sheet.sheetDragHeight.value).toBe("320px");
  sheet.finishSheetDrag(); sheet.sheetExpanded.value = true;
  sheet.beginSheetDrag(); callbacks.shift()!([{ height: 360 }]);
  sheet.dragSheet(80);
  expect(sheet.sheetDragHeight.value).toBe("280px");
  sheet.dragSheet(300);
  expect(sheet.sheetDragHeight.value).toBe("240px");
  sheet.finishSheetDrag();
  sheet.beginSheetDrag(); const stale = callbacks.shift()!;
  sheet.finishSheetDrag(); sheet.beginSheetDrag();
  stale([{ height: 500 }]);
  sheet.dragSheet(20);
  expect(sheet.sheetDragHeight.value).toBe("");
});
