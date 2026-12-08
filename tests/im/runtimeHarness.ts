import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

// 去掉 import / export / UTS 插件函数上的 @UTSJS.keepAlive 标注（装饰器不能直接进 new Function）
const stripUts = (path: string) => readFileSync(path, "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "")
  .replace(/@UTSJS\.keepAlive\b/g, "")
  .replace(/^export /gm, "");

export function utsForPlatform(source: string, platform: string): string {
  const flags = new Set([platform]);
  if (platform.startsWith("APP-")) flags.add("APP");
  if (platform === "H5") flags.add("WEB");
  const active = [true];
  return source.split("\n").filter((line) => {
    const directive = line.match(/^\s*\/\/\s*#(ifdef|ifndef|endif)\s*(.*)$/);
    if (!directive) return active.at(-1);
    const [, kind, condition] = directive;
    if (kind === "endif") {
      active.pop();
    } else {
      const matches = condition.split("||").some((flag) => flags.has(flag.trim()));
      active.push(Boolean(active.at(-1)) && (kind === "ifdef" ? matches : !matches));
    }
    return false;
  }).join("\n");
}

/**
 * platform：按条件编译标记裁剪源码（如 "APP-ANDROID"）。
 * deps：被测文件依赖的 uts 插件源码（vapor 后原生下沉到 nuwax-* 插件，单测把插件与包装拼在一起加载）。
 * 插件里在加载期求值的类型（如 ViewPager2.OnPageChangeCallback）由调用方经 scope 提供空壳。
 */
export function loadUtsClass(path: string, className: string, scope: Record<string, unknown>, platform?: string, deps: string[] = []) {
  const source = [...deps.map(stripUts), stripUts(path)].join("\n");
  const code = transformSync(platform ? utsForPlatform(source, platform) : source, { loader: "ts" }).code;
  return new Function(...Object.keys(scope), `${code}; return ${className};`)(...Object.values(scope));
}

export const chatTimelineImports = {
  ...loadUtsClass("utils/im/rowWindow.uts", "({ ImRowOffsets, ImRowSlots, ImRowWindow })", {}),
  computed: (read: () => unknown) => ({ get value() { return read(); } }),
  ref: (value: unknown) => ({ value }),
  uni: { getWindowInfo: () => ({ windowHeight: 800 }) },
  ChatPerformance: class {},
  createImWorkSampler: () => () => {},
};
