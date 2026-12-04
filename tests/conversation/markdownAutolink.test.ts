import { describe, expect, it, vi } from "vitest";

vi.mock("@/uni_modules/uni-ai-x/sdk/proxy-web.uts", () => ({
  default: { callMethod: vi.fn(), isReady: () => true },
}));
vi.mock("@/uni_modules/uni-ai-x/sdk/parseCode.uts", () => ({
  parseLineCode: vi.fn(),
}));

import { parseAppMarkdownFallback } from "@/subpackages/components/ai-msg/appMarkdownFallback.uts";
import { normalizeCjkAutolinks } from "@/subpackages/components/ai-msg/markdownAutolink.uts";
import { findCjkAutolinkBoundary } from "@/utils/markdownAutolink.uts";

const amapUrl =
  "https://uri.amap.com/navigation?from=104.053020,30.546800,天府三街&to=104.066228,30.569925,环球中心&mode=car&coordinate=gaode&callnative=1";

function fallbackLinks(source: string): Array<{ text: string; href: string }> {
  const items = parseAppMarkdownFallback(source, () => {});
  const links: Array<{ text: string; href: string }> = [];
  for (const item of items) {
    for (const row of item.datasList) {
      for (const token of row) {
        if (token.type == "link") {
          links.push({ text: `${token.text ?? ""}`, href: `${token.href ?? ""}` });
        }
      }
    }
  }
  return links;
}

describe("消息裸链接边界", () => {
  it("保留坐标逗号后的中文地点名及后续查询参数", () => {
    expect(findCjkAutolinkBoundary(amapUrl)).toBe(-1);
    expect(fallbackLinks(amapUrl)).toEqual([{ text: amapUrl, href: amapUrl }]);

    const cmarkItems = [{ datasList: [[{ type: "link", text: amapUrl, href: amapUrl }]] }];
    normalizeCjkAutolinks(cmarkItems as any);
    expect(cmarkItems[0].datasList[0]).toEqual([
      { type: "link", text: amapUrl, href: amapUrl },
    ]);
  });

  it("普通链接后紧跟中文时仍不吞掉正文", () => {
    const source = "https://example.com/path这是正文";
    expect(findCjkAutolinkBoundary(source)).toBe("https://example.com/path".length);
    expect(fallbackLinks(source)).toEqual([
      { text: "https://example.com/path", href: "https://example.com/path" },
    ]);

    const cmarkItems = [{ datasList: [[{ type: "link", text: source, href: source }]] }];
    normalizeCjkAutolinks(cmarkItems as any);
    expect(cmarkItems[0].datasList[0]).toEqual([
      { type: "link", text: "https://example.com/path", href: "https://example.com/path" },
      expect.objectContaining({ type: "text", text: "这是正文", href: "" }),
    ]);
  });

  it("中文标点仍作为裸链接边界", () => {
    const source = "https://example.com/path，后续说明";
    expect(findCjkAutolinkBoundary(source)).toBe("https://example.com/path".length);
    expect(fallbackLinks(source)).toEqual([
      { text: "https://example.com/path", href: "https://example.com/path" },
    ]);
  });
});
