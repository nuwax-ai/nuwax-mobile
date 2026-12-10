/**
 * 行内代码 chip 的行间留白契约：会话正文（mp-html `.md-code`）与文档类说明
 * （uni-ai-text-md `.code` 的 Web / 小程序分支）。
 *
 * chip 的背景高度 = 行高（或字体内容区）+ 纵向内边距，inline-block 的纵向内边距会整段计入行距：
 * chip 高过正文行距时，相邻两行的背景正好相接（实测 chip 25.84px，行距被撑到 26.12px，
 * 间隙 0.28px）。约束：
 * - 纵向留白交给正文行距，单行 chip 比行距矮出至少 4px；
 * - 折成多行的 chip 顶边贴着行顶，上方只靠上外边距留白，至少 3px。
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
/** 单行 chip 与正文行距之间至少要能看出来的留白。 */
const MIN_ROW_GAP_PX = 4;
/** 折行 chip 上外边距的下限：它上方的字体余量最坏接近 0，这一项是唯一的保证。 */
const MIN_WRAPPED_TOP_MARGIN_PX = 3;

const bodyFontSize = lengthPx(scssVariable(uniScss, "chat-body-font-size"), 0);
const bodyLineHeight = lengthPx(scssVariable(uniScss, "chat-body-line-height"), 0);

function scssVariable(source: string, name: string): string {
  const match = source.match(new RegExp(`\\$${name}:\\s*([^;]+);`));
  if (match == null) throw new Error(`uni.scss 未定义 $${name}`);
  return match[1].trim();
}

function stripComments(body: string): string {
  return body.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseDeclarations(body: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  for (const [, prop, value] of stripComments(body).matchAll(/([-a-z]+)\s*:\s*([^;]+);/g)) {
    declarations[prop] = value.trim();
  }
  return declarations;
}

function rule(source: string, selectorPattern: RegExp): Record<string, string> {
  const match = source.match(selectorPattern);
  if (match == null) throw new Error(`未找到样式规则 ${selectorPattern}`);
  return parseDeclarations(match[1]);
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
  function inlineCode() {
    const code = rule(markdownScss, /:deep\(\.md-code\),\s*:deep\(\.md-code code\)\s*\{([^{}]*)\}/);
    expect(code.display).toContain("inline-block");
    return { code, fontSize: (parseFloat(code["font-size"]) / 100) * bodyFontSize };
  }

  /** chip 边框盒高度 = 行高 + 上下内边距。 */
  function inlineCodeHeight(): number {
    const { code, fontSize } = inlineCode();
    const lineHeightRatio =
      code["line-height"] != null ? parseFloat(code["line-height"]) : INHERITED_LINE_HEIGHT_RATIO;
    return verticalPaddingPx(code.padding, fontSize) + lineHeightRatio * fontSize;
  }

  /** chip 所在行的行距：`.md-p` 的行高比例与页面容器的行高，取较小的那个。 */
  function rowPitch(): number {
    const paragraph = rule(markdownScss, /:deep\(\.md-p\)\s*\{([^{}]*)/);
    return Math.min(bodyLineHeight, parseFloat(paragraph["line-height"]) * bodyFontSize);
  }

  it("单行 chip 比正文行距矮出至少 4px，上下两行的 chip 不再相接", () => {
    expect(rowPitch() - inlineCodeHeight()).toBeGreaterThanOrEqual(MIN_ROW_GAP_PX);
  });

  it("折成多行的 chip 靠上外边距留出至少 3px", () => {
    const { code, fontSize } = inlineCode();
    expect(code["margin-top"]).toBeDefined();
    expect(lengthPx(code["margin-top"], fontSize)).toBeGreaterThanOrEqual(MIN_WRAPPED_TOP_MARGIN_PX);
  });

  it("块级代码兜底规则不沿用 chip 的紧凑行高和上外边距", () => {
    const block = rule(markdownScss, /:deep\(\.md-pre \.md-code\)\s*\{([^{}]*)\}/);
    expect(block["line-height"]).toBe("inherit");
    expect(block["margin-top"]).toBeDefined();
    expect(lengthPx(block["margin-top"], 1)).toBe(0);
  });
});

describe("uni-ai-text-md 行内代码 chip 的行间留白（Web / 小程序分支）", () => {
  it("不带纵向内边距，背景高度不超过文字自身的内容区", () => {
    const code = conditionalRule(textMdScss, /\n\.code\s*\{([^{}]*)\}/, "ifndef APP");
    expect(verticalPaddingPx(code.padding, bodyFontSize)).toBe(0);
  });
});
