import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";

const page = readFileSync("subpackages/pages/im-group-info/im-group-info.uvue", "utf8");
const script = page.split('<script setup lang="uts">')[1].split("</script>")[0];

function createGrid(canAdd: boolean, members: string[], memberCount = 0) {
  const constSource = script.slice(script.indexOf("  const GRID_COLS"), script.indexOf("  // ===== 页面态"));
  const computedSource = script.slice(script.indexOf("  /** 单行成员展示上限"), script.indexOf("  /** 顶栏标题"));
  const code = transformSync(constSource + "\n" + computedSource, { loader: "ts" }).code;
  const asRef = (value: unknown) => ({ value });
  const result = new Function(
    "computed",
    "canAdd",
    "members",
    "memberCount",
    `${code}; return { gridMembers, skeletonCells, GRID_COLS };`,
  )(
    (fn: () => unknown) => ({ get value() { return fn(); } }),
    asRef(canAdd),
    asRef(members),
    asRef(memberCount),
  );
  return result;
}

describe("group member grid", () => {
  it("shows a single row of 5 columns, reserving the last slot for add when allowed", () => {
    const members = Array.from({ length: 37 }, (_, i) => `u${i}`);
    const admin = createGrid(true, members, 37);
    expect(admin.GRID_COLS).toBe(5);
    expect(admin.gridMembers.value).toEqual(members.slice(0, 4));

    const member = createGrid(false, members, 37);
    expect(member.gridMembers.value).toEqual(members.slice(0, 5));
  });

  it("does not reserve an add slot for ordinary members", () => {
    const members = Array.from({ length: 8 }, (_, i) => `u${i}`);
    expect(createGrid(false, members, 8).gridMembers.value).toHaveLength(5);
    expect(createGrid(true, members, 8).gridMembers.value).toHaveLength(4);
    expect(createGrid(false, members.slice(0, 2), 2).gridMembers.value).toHaveLength(2);
    expect(createGrid(true, [], 0).gridMembers.value).toEqual([]);
  });

  it("keeps a full single-row skeleton while loading unknown member count", () => {
    expect(createGrid(false, [], 0).skeletonCells.value).toHaveLength(5);
    expect(createGrid(true, [], 3).skeletonCells.value).toHaveLength(3);
    expect(createGrid(false, [], 99).skeletonCells.value).toHaveLength(5);
  });
});
