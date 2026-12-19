/**
 * 项目列表接口响应 → 分组视图映射 单元测试。
 * 覆盖项目映射、分页去重和扁平化列表的主要行为。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { mapProjectTabResponse, mapProjectChildren, ProjectChildView, ProjectGroupView, computeProjectHasMore, needsProjectChase, flattenProjectRows, PROJECT_FLAT_KIND_GROUP, PROJECT_FLAT_KIND_CHILD } from "@/utils/projectGroupProjection.uts";

/** 恒等 formatter：仅验证 modified 被传入，时间文案内容不在本测试范围 */
const identityFormat = (s: string): string => `[${s}]`;

beforeEach(() => {
  // projectGroupProjection 不依赖 uni，但保持与其他用例一致的隔离习惯
  (globalThis as Record<string, unknown>).uni = {};
});

function makeResponse(records: unknown[]): unknown {
  return { records, total: records.length, current: 1, size: 100 };
}

describe("mapProjectTabResponse", () => {
  it.each([{ workspacePath: "/work/project", agentWorkspacePath: "/agent/project", fileWorkspacePath: "/files/project", expected: "/files/project" }, { workspacePath: "/old", agentWorkspacePath: "/agent/default", fileWorkspacePath: "", expected: "" }, { agentWorkspacePath: null, fileWorkspacePath: null, expected: "" }])("保留项目电脑类型与工作目录：$expected", ({ expected, ...paths }) => {
    const groups = mapProjectTabResponse(makeResponse([
      { projectId: 509, projectType: "NormalProject", sandboxId: 417, sandboxType: "Personal", ...paths },
    ]), identityFormat);
    expect(groups[0].sandboxId).toBe(417);
    expect(groups[0].sandboxType).toBe("Personal");
    expect(groups[0].workspacePath).toBe(expected);
  });

  it("映射项目行：projectId 主键、projectType、name、服务端标记字段", () => {
    const groups = mapProjectTabResponse(
      makeResponse([
        {
          projectId: 1,
          projectType: "UserApp",
          name: "全栈项目A",
          modified: "2026-09-01 10:00:00",
          pinned: true,
          collected: true,
        },
        {
          projectId: 2,
          projectType: "NormalProject",
          name: "常规项目B",
          archived: true,
        },
      ]),
      identityFormat,
    );
    expect(groups.length).toBe(2);
    expect(groups[0].id).toBe(1);
    expect(groups[0].projectType).toBe("UserApp");
    expect(groups[0].key).toBe("UserApp:1");
    expect(groups[0].name).toBe("全栈项目A");
    expect(groups[0].expanded).toBe(false);
    // 标记字段回读打标（2026-09-13 服务端化）：有值读值、缺省 false
    expect(groups[0].pinned).toBe(true);
    expect(groups[0].collected).toBe(true);
    expect(groups[0].archived).toBe(false);
    expect(groups[1].archived).toBe(true);
    expect(groups[1].key).toBe("NormalProject:2");
    expect(groups[1].pinned).toBe(false);
  });

});

describe("mapProjectChildren（列表行 conversations 映射）", () => {
  it("数组直入：id/agentId/topic/taskStatus/时间走 formatter", () => {
    const children = mapProjectChildren(
      [
        {
          id: 11,
          agentId: 5,
          topic: "会话渲染 V2 重构",
          taskStatus: "EXECUTING",
          modified: "2026-09-08 15:40:00",
        },
      ],
      identityFormat,
    );
    expect(children.length).toBe(1);
    expect(children[0].id).toBe(11);
    expect(children[0].agentId).toBe(5);
    expect(children[0].name).toBe("会话渲染 V2 重构");
    expect(children[0].taskStatus).toBe("EXECUTING");
    expect(children[0].timeLabel).toBe("[2026-09-08 15:40:00]");
  });

  it("非数组对象与空入参返回空；modified 缺失 timeLabel 为空", () => {
    expect(mapProjectChildren({ unexpected: 1 }, identityFormat).length).toBe(0);
    expect(mapProjectChildren(null, identityFormat).length).toBe(0);
    const children = mapProjectChildren([{ id: 9, topic: "x" }], identityFormat);
    expect(children[0].timeLabel).toBe("");
  });
});

describe("项目列表分页（对齐 PC projectHistoryRows 口径）", () => {
  it("computeProjectHasMore：pages 回读优先，未回读退满页判定", () => {
    // 回读 3 页拉完 2 页 → 还有
    expect(computeProjectHasMore(2, 3, 20, 20)).toBe(true);
    // 回读 3 页拉完 3 页 → 没有
    expect(computeProjectHasMore(3, 3, 20, 20)).toBe(false);
    // 未回读（pages=0）：满页视为还有
    expect(computeProjectHasMore(1, 0, 20, 20)).toBe(true);
    // 未回读：不满页 → 没有
    expect(computeProjectHasMore(2, 0, 7, 20)).toBe(false);
  });

  it("needsProjectChase：可见行够量即停，不足且还有更多才追拉", () => {
    // 可见 12 ≥ 10 → 不追
    expect(needsProjectChase(12, 10, 1, 3, 20, 20)).toBe(false);
    // 可见 4 < 10 且还有 → 追
    expect(needsProjectChase(4, 10, 1, 3, 20, 20)).toBe(true);
    // 可见不足但已到最后一页 → 不追
    expect(needsProjectChase(4, 10, 3, 3, 20, 20)).toBe(false);
    // 可见不足、未回读 pages 但上页不满 → 不追
    expect(needsProjectChase(4, 10, 1, 0, 8, 20)).toBe(false);
  });

});

describe("flattenProjectRows（Android list-view 扁平化）", () => {
  function makeGroup(id: number, expanded: boolean): ProjectGroupView {
    const group = new ProjectGroupView();
    group.id = id;
    group.projectType = "NormalProject";
    group.expanded = expanded;
    return group;
  }

  function makeChild(id: number, name: string): ProjectChildView {
    const child = new ProjectChildView();
    child.id = id;
    child.name = name;
    return child;
  }

  it("展开项目 → 项目行 + 子会话行序，末子行 groupEnd；保持输入顺序", () => {
    const a = makeGroup(1, true);
    a.children = [makeChild(11, "A1"), makeChild(12, "A2")];
    const b = makeGroup(2, false);
    const rows = flattenProjectRows([a, b]);
    expect(rows.map((r) => r.kind)).toEqual([
      PROJECT_FLAT_KIND_GROUP,
      PROJECT_FLAT_KIND_CHILD,
      PROJECT_FLAT_KIND_CHILD,
      PROJECT_FLAT_KIND_GROUP,
    ]);
    expect(rows.map((r) => r.key)).toEqual(["p-NormalProject:1", "c-NormalProject:1-11", "c-NormalProject:1-12", "p-NormalProject:2"]);
    expect(rows[2].groupEnd).toBe(true);
    expect(rows[3].groupEnd).toBe(true);
    expect(rows[1].groupId).toBe(1);
    expect(rows[1].childId).toBe(11);
    expect(rows[1].child.name).toBe("A1");
  });

  it("子会话 id 与其他项目 id 撞车时复合键仍唯一", () => {
    const a = makeGroup(7, false);
    const b = makeGroup(8, true);
    b.children = [makeChild(7, "与项目 7 同号")];
    const rows = flattenProjectRows([a, b]);
    expect(rows.map((r) => r.key)).toEqual(["p-NormalProject:7", "p-NormalProject:8", "c-NormalProject:8-7"]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

});
