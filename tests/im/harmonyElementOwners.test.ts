import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { patchElementOwners, prepareElementOwners } from "../../scripts/harmony-element-owners.mjs";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const roles = ["Root", "Part"];
const original = roles.map(role =>
  `var ${role}ElementInstanceMap = /* @__PURE__ */ new WeakMap();
api.${role} = {
  set(el, instance) { ${role}ElementInstanceMap.set(el, instance); },
  get(el) { return ${role}ElementInstanceMap.get(el) || null; }
};`).join("\n");
const expected = roles.map(role =>
  `api.${role} = {
  set(el, instance) { setNodeExtraData(el, "nw${role}Owner", instance); },
  get(el) { return getNodeExtraData(el, "nw${role}Owner") || null; }
};`).join("\n");

describe("鸿蒙样式的组件归属", () => {
  it("去掉全局保活后仍支持同一元素两种归属、独立更新和不同元素隔离", () => {
    const patched = patchElementOwners(original, digest(original), digest(expected));
    const { Root, Part } = runInNewContext(patched + "\napi", {
      api: {}, WeakMap: undefined,
      setNodeExtraData: (el: any, key: string, value: unknown) => el.ext.set(key, value),
      getNodeExtraData: (el: any, key: string) => el.ext.get(key),
    });
    const el = { ext: new Map() };
    const root = { subTree: { el } };
    const part = { subTree: { el } };
    Root.set(el, root);
    Part.set(el, part);
    expect(Root.get(el)).toBe(root);
    expect(Part.get(el)).toBe(part);
    expect(Root.get({ ext: new Map() })).toBeNull();
    Root.set(el, null);
    expect(Root.get(el)).toBeNull();
    expect(Part.get(el)).toBe(part);
  });

  it("可重复构建，输入或产物有变化时停止", () => {
    expect(patchElementOwners(expected, digest(original), digest(expected))).toBe(expected);
    expect(() => patchElementOwners(original)).toThrow(/源码已变化/);
    expect(() => patchElementOwners(original, digest(original))).toThrow(/结果校验失败/);
  });

  it("拒绝经 oh_modules 软链修改共享运行时", async () => {
    const project = mkdtempSync(join(tmpdir(), "element-owners-"));
    try {
      const libs = join(project, "shared/@dcloudio/uni-app-x-runtime/src/main/ets/runtime/libs");
      mkdirSync(libs, { recursive: true });
      writeFileSync(join(libs, "uni-app-x-framework-dev.js"), original);
      symlinkSync(join(project, "shared"), join(project, "oh_modules"), "dir");
      await expect(prepareElementOwners(project)).rejects.toThrow(/本工程/);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
