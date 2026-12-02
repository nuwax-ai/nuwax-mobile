import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

// 去掉 import / export / UTS 插件函数上的 @UTSJS.keepAlive 标注（装饰器不能直接进 new Function）
const stripUts = (path: string) => readFileSync(path, "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "")
  .replace(/@UTSJS\.keepAlive\b/g, "")
  .replace(/^export /gm, "");

/**
 * deps：被测文件依赖的 uts 插件源码（vapor 后原生下沉到 nuwax-* 插件，单测把插件与包装拼在一起加载）。
 * 插件里在加载期求值的类型（如 ViewPager2.OnPageChangeCallback）由调用方经 scope 提供空壳。
 */
export function loadUtsClass(path: string, className: string, scope: Record<string, unknown>, deps: string[] = []) {
  const source = [...deps.map(stripUts), stripUts(path)].join("\n");
  const code = transformSync(source, { loader: "ts" }).code;
  return new Function(...Object.keys(scope), `${code}; return ${className};`)(...Object.values(scope));
}
