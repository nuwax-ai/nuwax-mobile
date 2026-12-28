import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";

const page = readFileSync("subpackages/pages/im-group-info/im-group-info.uvue", "utf8");
const script = page.split('<script setup lang="uts">')[1].split("</script>")[0];

function createGrid(canAdd: boolean, members: string[], expanded = false, memberCount = 0) {
  const constSource = script.slice(script.indexOf("  const GRID_COLS"), script.indexOf("  // ===== 页面态"));
  const computedSource = script.slice(script.indexOf("  /** 收起态显示上限"), script.indexOf("  /** 顶栏标题"));
  const code = transformSync(constSource + "\n" + computedSource, { loader: "ts" }).code;
  const asRef = (value: unknown) => ({ value });
  const result = new Function(
    "computed",
    "canAdd",
    "members",
    "membersExpanded",
    "memberCount",
    `${code}; return { gridMembers, hasMoreMembers, skeletonCells, GRID_COLS, GRID_ROWS };`,
  )(
    (fn: () => unknown) => ({ get value() { return fn(); } }),
    asRef(canAdd),
    asRef(members),
    asRef(expanded),
    asRef(memberCount),
  );
  return result;
}

describe("group member grid", () => {
  it("uses 19 members as the admin threshold (add tile shares the last slot)", () => {
    const members = Array.from({ length: 37 }, (_, i) => `u${i}`);
    const atLimit = createGrid(true, members.slice(0, 19), false, 19);
    expect(atLimit.GRID_COLS).toBe(5);
    expect(atLimit.GRID_ROWS).toBe(4);
    expect(atLimit.gridMembers.value).toHaveLength(19);
    expect(atLimit.hasMoreMembers.value).toBe(false);

    const overLimit = createGrid(true, members, false, 37);
    expect(overLimit.gridMembers.value).toHaveLength(19);
    expect(overLimit.hasMoreMembers.value).toBe(true);
  });

  it("uses 15 members as the ordinary member threshold (no add tile)", () => {
    const members = Array.from({ length: 37 }, (_, i) => `u${i}`);
    const atLimit = createGrid(false, members.slice(0, 15), false, 15);
    expect(atLimit.gridMembers.value).toHaveLength(15);
    expect(atLimit.hasMoreMembers.value).toBe(false);

    const overLimit = createGrid(false, members.slice(0, 16), false, 16);
    expect(overLimit.gridMembers.value).toHaveLength(15);
    expect(overLimit.hasMoreMembers.value).toBe(true);
  });

  it("shows all members after expanding and can collapse back to the threshold", () => {
    const members = Array.from({ length: 37 }, (_, i) => `u${i}`);
    const expanded = createGrid(false, members, true, 37);
    expect(expanded.gridMembers.value).toHaveLength(37);
    const collapsed = createGrid(false, members, false, 37);
    expect(collapsed.gridMembers.value).toHaveLength(15);
  });

  it("keeps an empty grid when there are no members", () => {
    expect(createGrid(true, []).gridMembers.value).toEqual([]);
    expect(createGrid(false, []).gridMembers.value).toEqual([]);
  });

  it("renders two rows of skeleton cells while member avatars are loading", () => {
    expect(createGrid(false, []).skeletonCells.value).toHaveLength(10);
  });
});
