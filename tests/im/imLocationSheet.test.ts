import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";

it("只响应把手上的有效上下滑动，并忽略取消及多指操作", () => {
  const source = readFileSync("subpackages/pages/im-location/location-sheet-handle.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0];
  const code = transformSync(source, { loader: "ts" }).code;
  const emit = vi.fn();
  const handle = new Function("defineEmits", code + "\nreturn { start, end, cancel };")(() => emit);
  const point = (x: number, y: number) => ({ clientX: x, clientY: y });
  const start = (x: number, y: number) => handle.start({ touches: [point(x, y)] });
  const end = (x: number, y: number) => handle.end({ touches: [], changedTouches: [point(x, y)] });

  start(100, 200); end(102, 140);
  start(100, 140); end(102, 200);
  expect(emit.mock.calls).toEqual([["expand"], ["collapse"]]);
  start(100, 200); end(105, 180);
  start(100, 200); end(170, 155);
  start(100, 200); handle.cancel({}); end(100, 140);
  handle.start({ touches: [point(100, 200), point(110, 200)] }); end(100, 140);
  expect(emit).toHaveBeenCalledTimes(2);
});
