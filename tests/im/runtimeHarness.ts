import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

export function loadUtsClass(path: string, className: string, scope: Record<string, unknown>, platform?: string) {
  let source = readFileSync(path, "utf8")
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "")
    .replace(/^export /gm, "");
  if (platform) {
    const flags = new Set([platform, ...(platform.startsWith("APP-") ? ["APP"] : []), ...(platform === "H5" ? ["WEB"] : [])]);
    const active = [true];
    source = source.split("\n").filter((line) => {
      const directive = line.match(/^\s*\/\/\s*#(ifdef|ifndef|endif)\s*(.*)$/);
      if (!directive) return active.at(-1);
      const [, kind, condition] = directive;
      if (kind === "endif") active.pop();
      else {
        const match = condition.split("||").some((flag) => flags.has(flag.trim()));
        active.push(Boolean(active.at(-1)) && (kind === "ifdef" ? match : !match));
      }
      return false;
    }).join("\n");
  }
  const code = transformSync(source, { loader: "ts" }).code;
  return new Function(...Object.keys(scope), `${code}; return ${className};`)(...Object.values(scope));
}
