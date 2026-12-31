import { loadUtsClass } from "./runtimeHarness";
import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import { activeContactLetter, buildContactDirectory, ContactPaneWindow, PARTNER_ENTRY_HEIGHT, REQUEST_ROW_HEIGHT, REQUEST_TITLE_HEIGHT } from "@/pages/message/components/contact-directory-window.uts";
import { fixedImRowWindow, ImRowOffsets, ImRowSlots, IM_CONTACT_ROW_HEIGHT } from "@/utils/im/rowWindow.uts";
import { ImContactRow } from "@/pages/message/components/im-row-models.uts";

function spacerHeight(style: string): number {
  return Number(style.match(/height: (\d+(?:\.\d+)?)px/)?.[1]);
}

// 密集滚动循环用原生断言，保留每个偏移量的校验和失败位置。
describe("IM row windows", () => {
  it("reuses the same text slots while paging and scrolling both ways through 1,000 messages", () => {
    const slots = new ImRowSlots();
    const ids = Array.from({ length: 1000 }, (_, index) => String(index));
    const totalSlots = new Set<number>();
    let previous = new Map<string, number>();

    for (const start of [...Array.from({ length: 196 }, (_, index) => 975 - index * 5), 650, 975]) {
      const visibleText = ids.slice(start, start + 25).filter((id) => Number(id) % 5 !== 0);
      const active = slots.assign(visibleText);
      assert.deepEqual(new Set(active.keys()), new Set(visibleText), `start=${start}`);
      assert.equal(new Set(active.values()).size, active.size, `start=${start}`);
      for (const [id, slot] of active) {
        totalSlots.add(slot);
        if (previous.has(id)) assert.equal(slot, previous.get(id), `start=${start}, id=${id}`);
      }
      previous = new Map(active);
    }

    expect(totalSlots.size).toBe(20);
    expect(slots.assign([]).size).toBe(0);
    expect([...slots.assign(["1001"]).values()].every((slot) => totalSlots.has(slot))).toBe(true);
  });

  it("keeps A-Z anchors and spacers correct when windowing 500 grouped contacts", () => {
    const contacts = Array.from({ length: 500 }, (_, index) => {
      const row = new ImContactRow();
      row.userId = String(index);
      row.displayName = ["Anna", "Ben", "张", "9"][index % 4] + String(index).padStart(3, "0");
      return row;
    });
    const directory = buildContactDirectory(contacts, "");
    expect(directory.letters).toEqual(["A", "B", "Z", "#"]);
    expect(directory.entries.filter((entry) => !entry.letter)).toHaveLength(500);
    expect(directory.offsets.at(directory.entries.length)).toBe(500 * IM_CONTACT_ROW_HEIGHT + 4 * 24);
    for (const letter of directory.letters) {
      const index = directory.anchors.get(letter)!;
      const window = directory.offsets.range(directory.offsets.at(index), 700);
      expect(directory.entries[index].letter).toBe(letter);
      expect(window.start).toBeLessThanOrEqual(index);
      expect(window.end).toBeGreaterThan(index);
      // 字母锚点窗口同样受 3 个视口的高度约束（行高混合 24/50）。
      expect(directory.offsets.at(window.end) - directory.offsets.at(window.start)).toBeLessThanOrEqual(3 * 700);
    }
    const end = directory.offsets.range(100_000, 700);
    expect(end.end).toBe(directory.entries.length);
    expect(directory.entries[end.end - 1].showDivider).toBe(true);
  });

  it("pins the self contact above letter groups and keeps API contacts sorted", () => {
    const self = Object.assign(new ImContactRow(), { userId: "me", displayName: "蒲静" });
    const feng = Object.assign(new ImContactRow(), { userId: "f", displayName: "冯飞" });
    const lao = Object.assign(new ImContactRow(), { userId: "l", displayName: "老铁" });
    const directory = buildContactDirectory([lao, self, feng], "me");
    expect(directory.entries[0].letter).toBe("");
    expect(directory.entries[0].contact.userId).toBe("me");
    expect(directory.entries[0].showDivider).toBe(false);
    expect(directory.letters).toEqual(["F", "L"]);
    expect(directory.entries.filter((entry) => entry.contact.userId == "me")).toHaveLength(1);
    expect(directory.entries[1].letter).toBe("F");
    expect(directory.entries[2].contact.userId).toBe("f");
    expect(directory.offsets.at(directory.entries.length)).toBe(3 * IM_CONTACT_ROW_HEIGHT + 2 * 24);
    const contactsTop = 180;
    expect(activeContactLetter(directory, contactsTop + IM_CONTACT_ROW_HEIGHT - 3, contactsTop)).toBe("");
    expect(activeContactLetter(directory, contactsTop + IM_CONTACT_ROW_HEIGHT - 1, contactsTop)).toBe("F");
  });

  it("highlights the letter whose anchor the contact list has scrolled past", () => {
    const contacts = Array.from({ length: 8 }, (_, index) => {
      const row = new ImContactRow();
      row.userId = String(index);
      row.displayName = ["Anna", "Ben", "张", "9"][index % 4] + index;
      return row;
    });
    const directory = buildContactDirectory(contacts, "");
    const contactsTop = 180;
    const topOf = (letter: string): number =>
      contactsTop + directory.offsets.at(directory.anchors.get(letter)!);
    expect(activeContactLetter(directory, 0, contactsTop)).toBe("");
    expect(activeContactLetter(directory, contactsTop - 1, -1)).toBe("");
    expect(activeContactLetter(directory, topOf("A") - 3, contactsTop)).toBe("");
    expect(activeContactLetter(directory, topOf("A") - 1, contactsTop)).toBe("A");
    expect(activeContactLetter(directory, topOf("B") - 3, contactsTop)).toBe("A");
    expect(activeContactLetter(directory, topOf("B"), contactsTop)).toBe("B");
    expect(activeContactLetter(directory, topOf("Z") + 10, contactsTop)).toBe("Z");
    expect(activeContactLetter(directory, topOf("#") + 10, contactsTop)).toBe("#");
    expect(activeContactLetter(directory, 100_000, contactsTop)).toBe("#");
  });

  it("keeps directory row coverage and extent stable across 1,000 records", () => {
    const count = 1000;
    const rowHeight = IM_CONTACT_ROW_HEIGHT;
    const viewport = 711;
    for (let offset = 0; offset <= count * rowHeight - viewport; offset += 33) {
      const window = fixedImRowWindow(count, rowHeight, viewport, offset);
      const top = window.start * rowHeight;
      const bottom = window.end * rowHeight;
      assert(top <= offset, `top=${top}, offset=${offset}`);
      assert(top <= Math.max(0, offset - 0.7 * viewport));
      assert(bottom >= Math.min(count * rowHeight, offset + 1.7 * viewport));
      assert(bottom >= offset + viewport, `bottom=${bottom}, offset=${offset}`);
      // 挂载窗口（可见行 + 步进 + 两侧缓冲）始终不超过 3 个视口的高度。
      const height = bottom - top;
      assert(height <= 3 * viewport, `height=${height}, offset=${offset}`);
      assert.equal(spacerHeight(window.beforeStyle) + height + spacerHeight(window.afterStyle),
        count * rowHeight, `offset=${offset}`);
    }
  });

  it("keeps the same conversation slots at both edges under memory pressure", () => {
    const ids = Array.from({ length: 100 }, (_, index) => String(index));
    const slots = new ImRowSlots();
    const viewport = 800, rowHeight = 68, total = ids.length * rowHeight;
    const initial = fixedImRowWindow(ids.length, rowHeight, viewport, 0, true);
    const capacity = initial.end - initial.start;
    const offsets = Array.from({ length: 90 }, (_, i) => Math.min(i * rowHeight + 17, total - viewport));
    for (const offset of [0, ...offsets, ...offsets.reverse(), 0]) {
      const window = fixedImRowWindow(ids.length, rowHeight, viewport, offset, true);
      const active = slots.assign(ids.slice(window.start, window.end));
      expect(active.size).toBe(capacity);
      expect(Math.max(...active.values())).toBeLessThan(capacity);
      expect(window.start * rowHeight).toBeLessThanOrEqual(offset);
      expect(window.end * rowHeight).toBeGreaterThanOrEqual(offset + viewport);
      expect(spacerHeight(window.beforeStyle) + active.size * rowHeight + spacerHeight(window.afterStyle)).toBe(total);
    }
    const short = fixedImRowWindow(3, rowHeight, viewport, total, true);
    expect([short.start, short.end]).toEqual([0, 3]);
  });

  it("includes the last screen after the directory shrinks during a refresh", () => {
    const window = fixedImRowWindow(3, IM_CONTACT_ROW_HEIGHT, 700, 30_000);
    expect(window.start).toBe(0);
    expect(window.end).toBe(3);
  });

  it("keeps the extra conversation buffer bounded across a reversal and drops it under pressure", () => {
    const count = 500, row = 68, viewport = 800;
    const extra = Math.ceil(viewport / row * 0.5);
    for (const first of [0, 50, 210, 199, 173, 495]) {
      const offset = Math.min(first * row, count * row - viewport);
      const w = fixedImRowWindow(count, row, viewport, offset, false, extra);
      expect(w.start * row).toBeLessThanOrEqual(Math.max(0, offset - viewport));
      expect(w.end * row).toBeGreaterThanOrEqual(Math.min(count * row, offset + 2 * viewport));
      expect(w.end - w.start).toBeLessThanOrEqual(46);
      expect(fixedImRowWindow(count, row, viewport, offset, true, extra))
        .toEqual(fixedImRowWindow(count, row, viewport, offset, true));
    }
  });

  it("supports a smaller step without enlarging the window or churning more than 2 rows per step", () => {
    const count = 200, row = 68, viewport = 800, total = count * row;
    const compactCapacity = fixedImRowWindow(count, row, viewport, 0, true, 0, 2);
    const defaultCompact = fixedImRowWindow(count, row, viewport, 0, true);
    expect(compactCapacity.end - compactCapacity.start).toBeLessThanOrEqual(defaultCompact.end - defaultCompact.start);

    let prev = fixedImRowWindow(count, row, viewport, 0, false, 0, 2);
    for (let first = 0; first <= count - 12; first += 2) {
      const offset = Math.min(first * row + 17, total - viewport);
      const w = fixedImRowWindow(count, row, viewport, offset, false, 0, 2);
      const d = fixedImRowWindow(count, row, viewport, offset, false);
      expect(w.start * row).toBeLessThanOrEqual(offset);
      expect(w.end * row).toBeGreaterThanOrEqual(offset + viewport);
      expect(w.end - w.start).toBeLessThanOrEqual(d.end - d.start);
      expect(spacerHeight(w.beforeStyle) + (w.end - w.start) * row + spacerHeight(w.afterStyle)).toBe(total);
      expect(Math.abs(w.start - prev.start)).toBeLessThanOrEqual(2);
      expect(Math.abs(w.end - prev.end)).toBeLessThanOrEqual(2);
      prev = w;

      const c = fixedImRowWindow(count, row, viewport, offset, true, 0, 2);
      const dc = fixedImRowWindow(count, row, viewport, offset, true);
      expect(c.end - c.start).toBe(compactCapacity.end - compactCapacity.start);
      expect(c.end - c.start).toBeLessThanOrEqual(dc.end - dc.start);
      expect(c.start * row).toBeLessThanOrEqual(offset);
      expect(c.end * row).toBeGreaterThanOrEqual(offset + viewport);
      expect(spacerHeight(c.beforeStyle) + (c.end - c.start) * row + spacerHeight(c.afterStyle)).toBe(total);
    }
  });

  it("iPhone 小幅折返复用整窗，长距离跳转双侧有余量，触边不反复卸载行槽", () => {
    const iosConversationWindow = loadUtsClass("utils/im/rowWindow.uts", "iosConversationWindow", {}, "APP-IOS");
    const row = 68, viewport = 800, count = 500;
    const initial = iosConversationWindow(count, row, viewport, 200 * row, null);
    let w = initial;
    for (const first of [204, 195, 206, 200]) {
      w = iosConversationWindow(count, row, viewport, first * row, w);
      expect(w).toBe(initial);
    }
    for (const first of [0, 20, 199, 210, 173, 495, 0]) {
      const offset = Math.min(first * row, count * row - viewport);
      w = iosConversationWindow(count, row, viewport, offset, w);
      expect(w.start * row).toBeLessThanOrEqual(Math.max(0, offset - viewport));
      expect(w.end * row).toBeGreaterThanOrEqual(Math.min(count * row, offset + 2 * viewport));
      expect(w.end - w.start).toBe(initial.end - initial.start);
      expect(w.end - w.start).toBeLessThanOrEqual(60);
      expect(spacerHeight(w.beforeStyle) + (w.end - w.start) * row + spacerHeight(w.afterStyle)).toBe(count * row);
    }
    expect(iosConversationWindow(3, row, viewport, 901, w)).toMatchObject({ start: 0, end: 3 });
  });

  it("keeps both sides of fast chat scrolls ready for a one-screen reversal", () => {
    const rows = new ImRowOffsets();
    rows.replace(Array.from({length: 200}, (_, n) => [66, 230, 92, 75][n % 4]));
    const viewport = 700;
    for (const direction of [-1, 1]) {
      for (const top of [0, 3600, 4200, 4950, 3700, rows.at(200) - viewport]) {
        const win = rows.range(top, viewport, false, direction, null, true);
        expect(rows.at(win.start)).toBeLessThanOrEqual(Math.max(0, top - viewport));
        expect(rows.at(win.end)).toBeGreaterThanOrEqual(Math.min(rows.at(200), top + 2 * viewport));
        expect(rows.at(win.end) - rows.at(win.start)).toBeLessThanOrEqual(4.5 * viewport + 460);
        expect(rows.range(top, viewport, true, direction, null, true)).toEqual(rows.range(top, viewport, true, direction));
      }
    }
  });

  it("covers a viewport and distant anchors for 1,000 mixed-height messages", () => {
    const count = 1000;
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

  it("covers each scroll position with the reduced message and directory overscan", () => {
    const rows = new ImRowOffsets();
    rows.replace(Array.from({ length: 1000 }, (_, index) => [24, 67, 100, 250][index % 4]));
    const viewport = 680;
    const total = rows.at(1000);
    for (let offset = 0; offset <= total; offset += 37) {
      const window = rows.range(offset, viewport);
      const top = rows.at(window.start);
      const bottom = rows.at(window.end);
      assert(top <= offset, `top=${top}, offset=${offset}`);
      assert(bottom >= Math.min(offset + viewport, total), `bottom=${bottom}, offset=${offset}`);
      // The two boundary rows can extend past the requested pixel interval.
      assert(bottom - top <= 2.75 * viewport + 2 * 250, `height=${bottom - top}, offset=${offset}`);
    }
  });

  it("keeps the next screen mounted in the fling direction and releases it at rest", () => {
    const rows = new ImRowOffsets();
    rows.replace(Array.from({ length: 1000 }, (_, i) => [60, 240, 70, 320][i % 4]));
    const view = 700;
    for (const sign of [-1, 1]) {
      for (let y = 2000; y < 30000; y += 293) {
        const moving = rows.range(y, view, false, sign);
        const rest = rows.range(y, view, true, sign);
        expect(rows.coversViewport(moving, y + sign * view, view)).toBe(true);
        const ahead = sign < 0 ? y - rows.at(moving.start) : rows.at(moving.end) - y - view;
        expect(ahead).toBeGreaterThanOrEqual(view * 1.5);
        expect(rows.at(moving.end) - rows.at(moving.start)).toBeLessThanOrEqual(3.5 * view + 640);
        expect(rest.end - rest.start).toBeLessThan(moving.end - moving.start);
      }
    }
  });

  it("连续滑动分批补行，大幅跳动和折返仍覆盖向前一屏", () => {
    const rows = new ImRowOffsets();
    rows.replace(Array.from({ length: 500 }, () => 80));
    const viewport = 800;
    const previous = rows.range(8000, viewport, false, -1);
    const older = rows.range(7560, viewport, false, -1, previous);
    expect(previous.start - older.start).toBe(1);
    expect(rows.coversViewport(older, 7560, viewport, -1)).toBe(true);
    let window = older;
    let last = 7560;
    for (const y of [7200, 6100, 7500, 8200, 28000, 28800, 28700, 39000, 0]) {
      const sign = Math.sign(y - last);
      window = rows.range(y, viewport, false, sign, window);
      expect(rows.coversViewport(window, y, viewport, sign)).toBe(true);
      expect(rows.at(window.start)).toBeLessThanOrEqual(Math.max(0, y - (sign < 0 ? viewport : viewport / 2)));
      expect(rows.at(window.end)).toBeGreaterThanOrEqual(Math.min(rows.at(500), y + (sign > 0 ? 2 : 1.5) * viewport));
      last = y;
    }
  });

  it("retains a mounted window only while it still covers the viewport and scroll margin", () => {
    const rows = new ImRowOffsets();
    rows.replace(Array.from({ length: 100 }, () => 100));
    const window = rows.range(1000, 400);
    expect(rows.coversViewport(window, 1000, 400)).toBe(true);
    expect(rows.coversViewport(window, 1200, 400)).toBe(true);
    expect(rows.coversViewport(window, 1650, 400)).toBe(false);
    expect(rows.coversViewport(window, 750, 400)).toBe(false);
  });

  it("updates offsets after measuring out-of-order rows without replacing the history", () => {
    const rows = new ImRowOffsets();
    rows.replace([70, 80, 90, 100]);
    rows.setHeight(3, 140);
    rows.setHeight(1, 120);
    expect(rows.indexAt(190)).toBe(2);
    expect([0, 1, 2, 3, 4].map((index) => rows.at(index))).toEqual([0, 70, 190, 280, 420]);

    rows.setHeight(2, 200);
    rows.replace([60, 70, 120, 90, 140]);
    expect(rows.at(5)).toBe(480);
    expect(rows.indexAt(130)).toBe(2);
  });
});

it("bounds pending request rows throughout two 1,000-request sections, including the transition into contacts", () => {
  const count = 1000;
  const height = REQUEST_ROW_HEIGHT;
  const viewport = 700;
  const incomingTop = PARTNER_ENTRY_HEIGHT + REQUEST_TITLE_HEIGHT;
  const outgoingTop = incomingTop + count * height + REQUEST_TITLE_HEIGHT;
  const end = outgoingTop + count * height;
    const directory = buildContactDirectory([Object.assign(new ImContactRow(), { userId: "a", displayName: "Alice" })], "");
  for (let scroll = 0; scroll <= end + viewport; scroll += 449) {
    let mounted = 0;
    const windows = new ContactPaneWindow(directory, count, count, end + 50, scroll, viewport);
    if (scroll + viewport <= end) expect(windows.contacts.end).toBe(0);
    for (const [top, w] of [[incomingTop, windows.incoming], [outgoingTop, windows.outgoing]] as const) {
      const before = spacerHeight(w.beforeStyle), after = spacerHeight(w.afterStyle);
      const n = w.end - w.start;
      expect(before + n * height + after).toBe(count * height);
      if (scroll >= top + count * height || scroll + viewport <= top) {
        expect(n).toBe(0);
      } else {
        expect(top + before).toBeLessThanOrEqual(Math.max(top, scroll));
        expect(top + w.end * height).toBeGreaterThanOrEqual(Math.min(top + count * height, scroll + viewport));
      }
      mounted += n;
    }
    // 56px 行 / 700 视口：单段窗口最多 24 行，两段合计不超过 48 行。
    expect(mounted).toBeLessThanOrEqual(48);
  }
});
