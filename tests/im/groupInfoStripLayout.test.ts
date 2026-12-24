import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";

const page = readFileSync("subpackages/pages/im-group-info/im-group-info.uvue", "utf8");
const script = page.split('<script setup lang="uts">')[1].split("</script>")[0];

function createStrip(width: number) {
  const source = script.slice(script.indexOf("  const STRIP_CELL_PX"), script.indexOf("  // ===== 页面态"));
  const code = transformSync(source, { loader: "ts" }).code;
  const windowInfo = { windowWidth: width };
  const result = new Function("ref", "uni", `${code}; return { stripSlots, estimateStripSlots };`)(
    (value: number) => ({ value }),
    { getWindowInfo: () => windowInfo },
  );
  return { ...result, windowInfo };
}

describe("group member strip", () => {
  it("fits the last avatar at width thresholds and adjusts on resize", () => {
    const strip = createStrip(345);
    for (const [width, expected] of [[283, 4], [284, 5], [329, 5], [330, 6], [390, 7], [768, 15]]) {
      strip.windowInfo.windowWidth = width;
      strip.estimateStripSlots();
      expect(strip.stripSlots.value).toBe(expected);
      expect(expected * 38 + (expected - 1) * 8).toBeLessThanOrEqual(width - 62);
    }
  });

  it("keeps the last valid count when the window size is unavailable", () => {
    const strip = createStrip(390);
    strip.estimateStripSlots();
    strip.windowInfo.windowWidth = 0;
    strip.estimateStripSlots();
    expect(strip.stripSlots.value).toBe(7);
  });

  it("resolves newly visible avatars after the window grows", () => {
    const source = script.slice(script.indexOf("  function handleWindowResize"), script.indexOf("  onResize(handleWindowResize)"));
    const code = transformSync(source, { loader: "ts" }).code;
    const order: string[] = [];
    const resize = new Function("estimateStripSlots", "resolveMemberAvatars", `${code}; return handleWindowResize;`)(
      vi.fn(() => order.push("slots")),
      vi.fn(() => order.push("avatars")),
    );
    resize({});
    expect(order).toEqual(["slots", "avatars"]);
  });
});
