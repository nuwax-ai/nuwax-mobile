/**
 * 行内代码 chip 的行间留白契约：会话正文（mp-html `.md-code`）与文档类说明
 * （uni-ai-text-md `.code` 的 Web / 小程序分支）。
 *
 * chip 的背景高度 = 行高（或字体内容区）+ 纵向内边距，纵向内边距会整段计入行距：
 * chip 追平或高过正文行距时，相邻两行的背景正好相接（实测 chip 25.84px、行距 25.84px、
 * 间隙 0.28px）。约束：纵向留白交给正文行距，chip 比行距矮出至少 4px。
 * 这里按 CSS 盒模型用样式源码里的声明算高度，不依赖浏览器。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const markdownScss = readFileSync(
  "subpackages/uni_modules/mp-html/components/mp-html/styles/markdown.scss",
  "utf8",
);
const textMdScss = readFileSync(
  "uni_modules/uni-ai-x/components/uni-ai-text-md/uni-ai-text-md.scss",
  "utf8",
);
const uniScss = readFileSync("uni.scss", "utf8");

/** 未显式声明行高时，chip 继承正文的行高比例（rich-text / .md-p 均为 1.5）。 */
const INHERITED_LINE_HEIGHT_RATIO = 1.5;
/** 行与行之间至少要能看出来的留白。 */
const MIN_ROW_GAP_PX = 4;

function scssVariable(source: string, name: string): string {
  const match = source.match(new RegExp(`\\$${name}:\\s*([^;]+);`));
  if (match == null) throw new Error(`uni.scss 未定义 $${name}`);
  return match[1].trim();
}

function parseDeclarations(body: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  for (const [, prop, value] of body.matchAll(/([-a-z]+)\s*:\s*([^;]+);/g)) {
    declarations[prop] = value.trim();
  }
  return declarations;
}

function rule(source: string, selectorPattern: RegExp): Record<string, string> {
  const match = source.match(selectorPattern);
  if (match == null) throw new Error(`未找到样式规则 ${selectorPattern}`);
  return parseDeclarations(match[1].replace(/\/\*[\s\S]*?\*\//g, ""));
}

/** 规则里某个条件编译段（`/* #ifndef APP *\/ … /* #endif *\/`）内的声明。 */
function conditionalRule(
  source: string,
  selectorPattern: RegExp,
  condition: string,
): Record<string, string> {
  const match = source.match(selectorPattern);
  if (match == null) throw new Error(`未找到样式规则 ${selectorPattern}`);
  const branch = match[1].match(
    new RegExp(`/\\* #${condition} \\*/([\\s\\S]*?)/\\* #endif \\*/`),
  );
  if (branch == null) throw new Error(`规则内没有 #${condition} 分支`);
  return parseDeclarations(branch[1]);
}

function lengthPx(value: string, fontSize: number): number {
  const length = parseFloat(value);
  if (length === 0) return 0;
  if (value.endsWith("em")) return length * fontSize;
  if (value.endsWith("px")) return length;
  throw new Error(`不支持的长度单位：${value}`);
}

function verticalPaddingPx(padding: string, fontSize: number): number {
  const [top, , bottom = top] = padding.split(/\s+/).map((part) => lengthPx(part, fontSize));
  return top + bottom;
}

describe("mp-html 行内代码 chip 的行间留白", () => {
  const bodyFontSize = lengthPx(scssVariable(uniScss, "chat-body-font-size"), 0);
  const bodyLineHeight = lengthPx(scssVariable(uniScss, "chat-body-line-height"), 0);

  /** chip 边框盒高度 = 行高 + 上下内边距。 */
  function inlineCodeHeight(): number {
    const code = rule(markdownScss, /:deep\(\.md-code\),\s*:deep\(\.md-code code\)\s*\{([^{}]*)\}/);
    expect(code.display).toContain("inline-block");

    const fontSize = (parseFloat(code["font-size"]) / 100) * bodyFontSize;
    const lineHeightRatio =
      code["line-height"] != null ? parseFloat(code["line-height"]) : INHERITED_LINE_HEIGHT_RATIO;
    return verticalPaddingPx(code.padding, fontSize) + lineHeightRatio * fontSize;
  }

  it("chip 比正文行距矮出至少 4px，上下两行的 chip 不再相接", () => {
    const rowGap = bodyLineHeight - inlineCodeHeight();
    expect(rowGap).toBeGreaterThanOrEqual(MIN_ROW_GAP_PX);
  });

  it("块级代码兜底规则不沿用 chip 的紧凑行高", () => {
    const block = rule(markdownScss, /:deep\(\.md-pre \.md-code\)\s*\{([^{}]*)\}/);
    expect(block["line-height"]).toBe("inherit");
  });
});

describe("uni-ai-text-md 行内代码 chip 的行间留白（Web / 小程序分支）", () => {
  it("不带纵向内边距，背景高度不超过文字自身的内容区", () => {
    const code = conditionalRule(textMdScss, /\n\.code\s*\{([^{}]*)\}/, "ifndef APP");
    const fontSize = (parseFloat(code["font-size"]) / 100) * 16;
    expect(verticalPaddingPx(code.padding, fontSize)).toBe(0);
  });
});
