import { describe, expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const source = "utils/im/rowWindow.uts";
const fixedImRowWindow = loadUtsClass(source, "fixedImRowWindow", {});
const ImRowOffsets = loadUtsClass(source, "ImRowOffsets", {});

function spacerHeight(style: string): number {
  return Number(style.match(/height: (\d+(?:\.\d+)?)px/)?.[1]);
}

describe("IM row windows", () => {
  it.each([500, 1000])("keeps directory row coverage and extent stable for %i records", (count) => {
    const rowHeight = 67;
    const viewport = 711;
    for (let offset = 0; offset <= count * rowHeight - viewport; offset += 33) {
      const window = fixedImRowWindow(count, rowHeight, viewport, offset);
      expect(window.start * rowHeight).toBeLessThanOrEqual(offset);
      expect(window.end * rowHeight).toBeGreaterThanOrEqual(offset + viewport);
      expect(window.end - window.start).toBeLessThanOrEqual(27);
      expect(
        spacerHeight(window.beforeStyle) +
        (window.end - window.start) * rowHeight +
        spacerHeight(window.afterStyle),
      ).toBe(count * rowHeight);
    }
  });

  it("includes the last screen after the directory shrinks during a refresh", () => {
    const window = fixedImRowWindow(3, 67, 700, 30_000);
    expect(window.start).toBe(0);
    expect(window.end).toBe(3);
  });

  it.each([500, 1000])("covers a viewport and distant anchors for %i mixed-height messages", (count) => {
    const heights = Array.from({ length: count }, (_, i) => [44, 68, 178, 310, 80, 92][i % 6]);
    const rows = new ImRowOffsets();
    rows.replace(heights);
    const total = heights.reduce((sum, height) => sum + height, 0);
    expect(rows.at(count)).toBe(total);
    for (const anchor of [0, 1, 19, 239, count - 3, count - 1]) {
      const offset = rows.at(anchor);
      const window = rows.range(offset, 640);
      expect(window.start).toBeLessThanOrEqual(anchor);
      expect(window.end).toBeGreaterThan(anchor);
      expect(window.end - window.start).toBeLessThan(32);
      expect(rows.at(window.end)).toBeGreaterThanOrEqual(Math.min(offset + 640, total));
    }
  });

  it("updates the prefix for a history prepend and keeps an anchor addressable", () => {
    const rows = new ImRowOffsets();
    rows.replace([70, 140, 270, 50]);
    const before = rows.at(2);
    rows.replace([240, 90, 70, 140, 270, 50]);
    expect(rows.at(4) - before).toBe(330);
    const window = rows.range(rows.at(4), 260);
    expect(window.start).toBeLessThanOrEqual(4);
    expect(window.end).toBeGreaterThan(4);
  });
});
